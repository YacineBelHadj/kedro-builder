"""Integration check invoked with KEDRO_TEST_PYTHON by Vitest."""
import importlib
import json
import os
from pathlib import Path
import sys
import time

root = Path(sys.argv[1]).resolve()
os.chdir(root)
os.environ['MLFLOW_TRACKING_URI'] = f'sqlite:///{root / "mlflow.db"}'
os.environ['PREFECT_SERVER_ANALYTICS_ENABLED'] = 'false'
os.environ['DO_NOT_TRACK'] = '1'
from kedro.framework.startup import bootstrap_project
from kedro.framework.session import KedroSession
bootstrap_project(root)
with KedroSession.create(project_path=root) as session:
    session.run(pipeline_names=['training'])
assert json.loads((root / 'data/candidate_model.json').read_text()) == {'mean': 2.0}
assert json.loads((root / 'data/metrics.json').read_text()) == {'mae': 1.5}

from prefect.testing.utilities import prefect_test_harness
from prefect.client.orchestration import get_client
from mean_workflows.deployment import run_pipeline
with prefect_test_harness():
    run_pipeline(stage='training')
    run_pipeline(stage='inference')
    run_pipeline(stage='adaptation')
    assert json.loads((root / 'data/predictions.json').read_text()) == [2.0, 2.0]
    assert json.loads((root / 'data/adapted_model.json').read_text()) == {'mean': 3.5}
    with get_client(sync_client=True) as client:
        # Prefect persists task events asynchronously after the flow finishes.
        deadline = time.monotonic() + 15
        while True:
            tasks = client.read_task_runs()
            if any(task.name == 'training.fit' and 'training' in task.tags for task in tasks) or time.monotonic() > deadline:
                break
            time.sleep(.2)
        assert any(task.name == 'training.fit' and 'training' in task.tags for task in tasks)
        deployment_id = run_pipeline.to_deployment(name='integration-example').apply()
        deployed = client.read_deployment(deployment_id)
        assert deployed.parameter_openapi_schema['properties']['stage']['enum'] == ['training', 'inference', 'adaptation']
    model = importlib.import_module('model')
    def fail(values): raise ValueError('intentional node failure')
    model.train = fail
    try: run_pipeline(stage='training')
    except ValueError as error: assert 'intentional node failure' in str(error)
    else: raise AssertionError('A failed node must fail the Prefect flow')

import mlflow
experiment = mlflow.get_experiment_by_name('builder-tests')
runs = mlflow.search_runs(experiment_ids=[experiment.experiment_id])
assert 'FAILED' in set(runs.status)
assert 1.5 in runs['metrics.mae'].dropna().tolist()
print('Generated project integration passed')
