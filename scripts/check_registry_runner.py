"""Integration check: execute an unchanged existing project through the companion."""
import asyncio
import json
import os
from pathlib import Path
import sys
import tempfile
import time

os.environ['KEDRO_DISABLE_TELEMETRY'] = '1'

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from companion.server import Workspace
from companion.run_registry import build_flow
from prefect.client.orchestration import get_client
from prefect.settings import get_current_settings
from prefect.testing.utilities import prefect_test_harness

FILES = {
    'pyproject.toml': '[tool.kedro]\npackage_name="registry_integration"\nproject_name="Registry integration"\nkedro_init_version="1.9.0"\nsource_dir="src"\n',
    'src/registry_integration/__init__.py': '',
    'src/registry_integration/settings.py': "from kedro.framework.hooks import hook_impl\nfrom kedro.config import OmegaConfigLoader\nfrom pathlib import Path\nCONFIG_LOADER_CLASS = OmegaConfigLoader\nCONFIG_LOADER_ARGS = {'base_env':'base', 'default_run_env':'local'}\nclass Hooks:\n    @hook_impl\n    def before_pipeline_run(self):\n        Path('hook.txt').write_text('called')\nHOOKS = (Hooks(),)\n",
    'src/registry_integration/pipeline_registry.py': """from kedro.pipeline import Pipeline, node, pipeline
def prepare(values): return sum(values)
def fit(total, factor, fail):
    if fail: raise ValueError('intentional registered failure')
    return {'value': total * factor}
def register_pipelines():
    preparation = Pipeline([node(prepare, 'params:values', 'prepared', name='prepare')])
    ml = Pipeline([node(fit, ['prepared', 'params:factor', 'params:fail'], 'model', name='fit')])
    training = pipeline(preparation + ml, namespace='sensor.training', parameters={'values', 'factor', 'fail'}, tags={'training'})
    return {'prepare': preparation, 'ml': ml, 'training': training, '__default__': training}
""",
    'conf/base/parameters.yml': 'values: [1, 2, 3]\nfactor: 2\nfail: false\n',
    'conf/base/catalog.yml': 'sensor.training.model:\n  type: json.JSONDataset\n  filepath: data/model.json\n',
    'conf/local/.keep': '',
}


def wait(workspace, job):
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        snapshot = workspace.snapshot(job['id'])
        if snapshot['status'] != 'running': return snapshot
        time.sleep(.1)
    workspace.stop(job['id'])
    raise AssertionError('Registered run timed out')


async def check_prefect(flow):
    deployment = await flow.ato_deployment(name='registry-test', parameters={'pipeline_name': 'training'})
    identifier = await deployment.aapply()
    async with get_client() as client:
        loaded = await client.read_deployment(identifier)
        assert loaded.parameters['pipeline_name'] == 'training'
        assert 'training' in loaded.parameter_openapi_schema['properties']['pipeline_name']['enum']
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            tasks = await client.read_task_runs()
            if any(task.name == 'sensor.training.fit' and 'training' in task.tags for task in tasks): return
            await asyncio.sleep(.2)
    raise AssertionError('Named and tagged Prefect tasks were not recorded')


with tempfile.TemporaryDirectory() as directory, prefect_test_harness():
    root = Path(directory) / 'project'
    for path, content in FILES.items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
    workspace = Workspace(Path(directory) / 'jobs')
    url = get_current_settings().api.url
    job = workspace.start_registered(str(root), sys.executable, 'registry_integration', 'training', 'run', params={'factor': 3}, api_url=url)
    result = wait(workspace, job)
    assert result['status'] == 'completed', result['log']
    assert json.loads((root / 'data/model.json').read_text()) == {'value': 18}
    assert (root / 'hook.txt').read_text() == 'called'
    for path, content in FILES.items(): assert (root / path).read_text() == content, f'Changed source/config: {path}'
    flow, _ = build_flow(root, 'training')
    asyncio.run(check_prefect(flow))
    failure = wait(workspace, workspace.start_registered(str(root), sys.executable, 'registry_integration', 'training', 'run', params={'fail': True}, api_url=url))
    assert failure['status'] == 'failed' and 'intentional registered failure' in failure['log']
    print('Registered pipeline run, preserved hooks/config/source, Prefect tasks/deployment, and failure propagation: passed')
