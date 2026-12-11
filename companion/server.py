"""Local, single-user source inspection and workflow execution service.

Run python -m companion.server. No uploaded module is imported during inspection.
Only explicit prepare/run/serve actions execute submitted projects. A virtualenv
separates dependencies; it is not a security sandbox for untrusted Python.
"""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import tomllib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from uuid import uuid4

from .inspect_project import inspect_project, safe_path

MAX_BODY = 4_000_000


class Workspace:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.jobs = {}
        self.lock = threading.Lock()

    def submit(self, files):
        if not isinstance(files, dict) or not files or len(files) > 2000:
            raise ValueError('Provide a generated project with at most 2000 files')
        for path, content in files.items():
            safe_path(path)
            if not isinstance(content, str): raise ValueError('Project files must contain text')
        metadata = tomllib.loads(files.get('pyproject.toml', ''))
        package = metadata.get('tool', {}).get('kedro', {}).get('package_name', '')
        if not package.isidentifier(): raise ValueError('A valid Kedro package is required')
        if f'src/{package}/deployment.py' not in files: raise ValueError('Missing generated Prefect entry point')
        identifier = uuid4().hex
        project = self.root / identifier
        project.mkdir()
        for name, content in files.items():
            path = project / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding='utf-8')
        return {'id': identifier, 'path': str(project), 'package': package}

    def project(self, identifier):
        if not isinstance(identifier, str) or len(identifier) != 32 or any(ch not in '0123456789abcdef' for ch in identifier):
            raise ValueError('Invalid project identifier')
        project = self.root / identifier
        if not project.is_dir(): raise ValueError('Project not found; submit it again')
        return project

    def start(self, identifier, action, stage='', params=None, env='local', model_uri=None):
        project = self.project(identifier)
        if action not in {'prepare', 'run', 'serve'}: raise ValueError('Unknown action')
        if not isinstance(params or {}, dict): raise ValueError('params must be a JSON object')
        if not isinstance(stage, str) or not isinstance(env, str): raise ValueError('stage and env must be strings')
        metadata = tomllib.loads((project / 'pyproject.toml').read_text())
        package = metadata['tool']['kedro']['package_name']
        python = project / '.venv' / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
        if action != 'prepare' and not python.is_file(): raise ValueError('Prepare the environment before running or serving')
        with self.lock:
            if any(job['project_id'] == identifier and job['status'] == 'running' for job in self.jobs.values()):
                raise ValueError('This project already has an active job; stop it first')
            job_id = uuid4().hex
            job = dict(id=job_id, project_id=identifier, action=action, status='running', exit_code=None, log='', process=None)
            self.jobs[job_id] = job
        if action == 'prepare':
            commands = [[sys.executable, '-m', 'venv', str(project / '.venv')], [str(python), '-m', 'pip', 'install', '-e', '.']]
        else:
            command = [str(python), '-m', f'{package}.deployment']
            if action == 'serve': command.append('--serve')
            else:
                command += ['--stage', stage, '--params', json.dumps(params or {}), '--env', env]
                if model_uri is not None: command += ['--model-uri', str(model_uri)]
            commands = [command]
        threading.Thread(target=self._execute, args=(job, project, commands), daemon=True).start()
        return self.snapshot(job_id)

    def _execute(self, job, project, commands):
        code = 1
        try:
            for command in commands:
                with self.lock:
                    if job['status'] != 'running': return
                    process = subprocess.Popen(command, cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                               text=True, start_new_session=True, env={**os.environ, 'PYTHONUNBUFFERED': '1'})
                    job['process'] = process
                for line in process.stdout:
                    with self.lock: job['log'] = (job['log'] + line)[-32000:]
                process.stdout.close()
                code = process.wait()
                if code: break
            with self.lock:
                job['exit_code'] = code
                if job['status'] == 'running': job['status'] = 'completed' if code == 0 else 'failed'
        except Exception as error:
            with self.lock:
                job['log'] += str(error)
                if job['status'] == 'running': job['status'] = 'failed'
        finally:
            with self.lock: job['process'] = None

    def start_registered(self, project_path, python_path, package_name, pipeline_name, action, params=None, env='local', api_url=''):
        if action not in {'run', 'serve'}: raise ValueError('Choose run or serve')
        if not isinstance(project_path, str) or not Path(project_path).is_absolute(): raise ValueError('Enter the absolute local project folder on the companion machine')
        root = Path(project_path).resolve()
        if not (root / 'pyproject.toml').is_file(): raise ValueError('The selected folder has no pyproject.toml')
        metadata = tomllib.loads((root / 'pyproject.toml').read_text())
        if metadata.get('tool', {}).get('kedro', {}).get('package_name') != package_name:
            raise ValueError('This local folder does not match the imported Kedro package')
        if not isinstance(pipeline_name, str) or not pipeline_name: raise ValueError('Select a registered pipeline')
        if params is not None and not isinstance(params, dict): raise ValueError('Runtime parameters must be a JSON object')
        if not isinstance(env, str) or not isinstance(api_url, str): raise ValueError('Invalid environment or Prefect API URL')
        if api_url:
            parsed = urlparse(api_url)
            if parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError('Enter an HTTP(S) Prefect API URL without embedded credentials')
        if python_path and (not isinstance(python_path, str) or not Path(python_path).is_absolute()): raise ValueError('The Python interpreter must be an absolute executable path')
        python = Path(python_path) if python_path else root / '.venv' / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
        if not python.is_file(): raise ValueError('Choose the Python interpreter from the existing project environment, with Kedro and Prefect installed')
        key = 'registered:' + str(root)
        with self.lock:
            if any(job['project_id'] == key and job['status'] == 'running' for job in self.jobs.values()):
                raise ValueError('This project already has an active job; stop it first')
            job_id = uuid4().hex
            job = dict(id=job_id, project_id=key, action=action, pipeline_name=pipeline_name, status='running', exit_code=None, log='', process=None)
            self.jobs[job_id] = job
        command = [str(python), str(Path(__file__).with_name('run_registry.py')), '--project', str(root),
                   '--pipeline', pipeline_name, '--params', json.dumps(params or {}), '--env', env]
        if action == 'serve': command.append('--serve')
        if api_url: command += ['--api-url', api_url]
        threading.Thread(target=self._execute, args=(job, root, [command]), daemon=True).start()
        return self.snapshot(job_id)

    def snapshot(self, job_id):
        with self.lock:
            if job_id not in self.jobs: raise ValueError('Job not found')
            return {key: value for key, value in self.jobs[job_id].items() if key != 'process'}

    def stop(self, job_id):
        with self.lock:
            if job_id not in self.jobs: raise ValueError('Job not found')
            job = self.jobs[job_id]
            process = job['process']
            if job['status'] == 'running': job['status'] = 'stopped'
        if process and process.poll() is None:
            if os.name == 'posix': os.killpg(process.pid, signal.SIGTERM)
            else: process.terminate()
            try: process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                if os.name == 'posix': os.killpg(process.pid, signal.SIGKILL)
                else: process.kill()
                process.wait(timeout=3)
        return self.snapshot(job_id)


def handler(workspace, static_root):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(static_root), **kwargs)

        def respond(self, value, status=200):
            encoded = json.dumps(value).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(encoded)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(encoded)

        def trusted_request(self):
            host = urlparse('http://' + self.headers.get('Host', '')).hostname
            origin = self.headers.get('Origin')
            if host not in {'localhost', '127.0.0.1', '::1'}: raise ValueError('Only localhost requests are accepted')
            if origin and urlparse(origin).hostname not in {'localhost', '127.0.0.1', '::1'}:
                raise ValueError('Only local browser origins are accepted')

        def do_GET(self):
            if not self.path.startswith('/api/'):
                return super().do_GET()
            try:
                self.trusted_request()
                if self.path == '/api/health': self.respond({'status': 'ok'})
                elif self.path.startswith('/api/jobs/'): self.respond(workspace.snapshot(self.path.removeprefix('/api/jobs/')))
                else: self.respond({'error': 'Not found'}, 404)
            except ValueError as error: self.respond({'error': str(error)}, 400)

        def do_POST(self):
            try:
                self.trusted_request()
                if self.headers.get_content_type() != 'application/json': raise ValueError('Use application/json')
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= MAX_BODY: raise ValueError('Request exceeds the 4 MB limit or has no body')
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict): raise ValueError('Expected a JSON object')
                if self.path == '/api/inspect': result = inspect_project(data.get('files'), data.get('source_root', 'src'))
                elif self.path == '/api/registry':
                    from .registry import resolve_registry, HINT
                    try: result = resolve_registry(data.get('files'))
                    except (ValueError, TypeError, KeyError, SyntaxError, RecursionError) as error:
                        raise ValueError(f'{error} {HINT}') from error
                elif self.path == '/api/projects': result = workspace.submit(data.get('files'))
                elif self.path == '/api/jobs':
                    result = workspace.start(data.get('project_id'), data.get('action'), data.get('stage', ''), data.get('params'), data.get('env', 'local'), data.get('model_uri'))
                elif self.path == '/api/registered-jobs':
                    result = workspace.start_registered(data.get('project_path'), data.get('python_path'), data.get('package_name'),
                                                        data.get('pipeline_name'), data.get('action'), data.get('params'),
                                                        data.get('env', 'local'), data.get('api_url', ''))
                else: return self.respond({'error': 'Not found'}, 404)
                self.respond(result)
            except (ValueError, TypeError, KeyError) as error: self.respond({'error': str(error)}, 400)

        def do_DELETE(self):
            try:
                self.trusted_request()
                if self.path.startswith('/api/jobs/'): self.respond(workspace.stop(self.path.removeprefix('/api/jobs/')))
                else: self.respond({'error': 'Not found'}, 404)
            except ValueError as error: self.respond({'error': str(error)}, 400)
    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8001)
    parser.add_argument('--workspace', default='.builder-projects')
    args = parser.parse_args()
    workspace = Workspace(args.workspace)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), handler(workspace, Path(__file__).resolve().parents[1] / 'dist'))
    print(f'Kedro Builder companion: http://127.0.0.1:{args.port}', flush=True)
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally:
        for identifier in list(workspace.jobs): workspace.stop(identifier)
        server.server_close()


if __name__ == '__main__': main()
