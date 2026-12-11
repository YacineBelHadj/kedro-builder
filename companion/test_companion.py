import json
from pathlib import Path
import sys
import tempfile
import time
import unittest

from companion.inspect_project import inspect_project
from companion.server import Workspace


class InspectionTests(unittest.TestCase):
    def test_discovery_does_not_execute_and_preserves_packages(self):
        source = "raise RuntimeError('must never execute')\ndef train(data, /, optional=2, *, config):\n    '''Train a model.'''\n    return data\n"
        result = inspect_project({'src/acme/__init__.py': '', 'src/acme/model.py': source, 'src/tests/test_model.py': 'bad syntax'}, 'src')
        component = result['components'][0]
        self.assertEqual(component['reference'], 'acme.model:train')
        self.assertEqual(component['documentation'], 'Train a model.')
        self.assertEqual([item['required'] for item in component['arguments']], [True, False, True])
        self.assertEqual(component['arguments'][0]['kind'], 'positional_only')
        self.assertEqual(result['files']['acme/model.py'], source)
        self.assertNotIn('tests/test_model.py', result['files'])

    def test_methods_async_and_variadic_require_explicit_adapters(self):
        result = inspect_project({'model.py': '''class Model:
    def fit(self, data): pass
    @staticmethod
    def score(data): return data
async def fetch(data): pass
def flexible(*args): pass
'''}, '')
        supported = {item['reference']: item['supported'] for item in result['components']}
        self.assertEqual(supported, {'model:Model.fit': False, 'model:Model.score': True, 'model:fetch': False, 'model:flexible': False})

    def test_source_root_and_metadata(self):
        result = inspect_project({'pyproject.toml': '[project]\ndependencies=["numpy>=2"]', 'other.py': 'def ignored(): pass', 'lib/math_ops.py': 'def add(x, y): return x+y'}, 'lib')
        self.assertEqual(result['dependencies'], ['numpy>=2'])
        self.assertEqual(list(result['files']), ['math_ops.py'])

    def test_rejects_traversal_and_large_sources(self):
        for path in ['../bad.py', '/tmp/bad.py', 'src/../bad.py', 'src\\bad.py', '.env']:
            with self.subTest(path=path), self.assertRaises(ValueError): inspect_project({path: 'x'}, '')
        with self.assertRaises(ValueError): inspect_project({'x.py': 'x' * 2_000_001}, '')

    def test_syntax_diagnostics(self):
        result = inspect_project({'x.py': 'def ('}, '')
        self.assertIn('x.py:1:', result['diagnostics'][0])


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.workspace = Workspace(self.directory.name)

    def tearDown(self):
        for identifier in list(self.workspace.jobs): self.workspace.stop(identifier)
        self.directory.cleanup()

    def project(self, code='print("ran")'):
        result = self.workspace.submit({'pyproject.toml': '[tool.kedro]\npackage_name="example"', 'src/example/__init__.py': '', 'src/example/deployment.py': code})
        root = Path(result['path'])
        # A tiny executable models an already-prepared environment without installing dependencies.
        python = root / '.venv/bin/python'
        python.parent.mkdir(parents=True)
        python.write_text(f'#!/bin/sh\ncd "{root}/src"\nexec "{sys.executable}" "$@"\n')
        python.chmod(0o755)
        return result

    def test_submission_is_immutable_and_does_not_execute(self):
        result = self.project('raise RuntimeError("run only")')
        self.assertEqual(self.workspace.jobs, {})
        self.assertTrue((Path(result['path']) / 'src/example/deployment.py').exists())
        with self.assertRaises(ValueError): self.workspace.submit({'../escape': 'x'})
        with self.assertRaises(ValueError): self.workspace.project('../escape')

    def test_run_failure_and_logs_are_reported(self):
        result = self.project('raise RuntimeError("expected failure")')
        job = self.workspace.start(result['id'], 'run', stage='training')
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            snapshot = self.workspace.snapshot(job['id'])
            if snapshot['status'] != 'running': break
            time.sleep(.02)
        self.assertEqual(snapshot['status'], 'failed')
        self.assertIn('expected failure', snapshot['log'])
        self.assertNotEqual(snapshot['exit_code'], 0)
        json.dumps(snapshot)

    def test_stops_job_and_rejects_overlapping_runs(self):
        result = self.project('import time\nprint("waiting", flush=True)\ntime.sleep(60)')
        job = self.workspace.start(result['id'], 'serve')
        with self.assertRaises(ValueError): self.workspace.start(result['id'], 'run', stage='training')
        snapshot = self.workspace.stop(job['id'])
        self.assertEqual(snapshot['status'], 'stopped')

    def test_registered_runner_checks_project_identity_and_environment_before_start(self):
        project = self.project()
        with self.assertRaisesRegex(ValueError, 'match'):
            self.workspace.start_registered(project['path'], '', 'different', 'training', 'run')
        with self.assertRaisesRegex(ValueError, 'absolute'):
            self.workspace.start_registered('relative/project', '', 'example', 'training', 'run')
        with self.assertRaisesRegex(ValueError, 'interpreter'):
            self.workspace.start_registered(project['path'], '/missing/python', 'example', 'training', 'run')
        with self.assertRaisesRegex(ValueError, 'credentials'):
            self.workspace.start_registered(project['path'], '', 'example', 'training', 'run', api_url='http://user:password@server/api')
        self.assertEqual(self.workspace.jobs, {})


if __name__ == '__main__': unittest.main()
