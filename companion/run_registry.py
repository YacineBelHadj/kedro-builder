"""Run an existing local Kedro project through Prefect, preserving its runtime."""
import argparse
import json
import os
from pathlib import Path
from typing import Literal


def build_flow(project_root, selected_pipeline):
    from collections import Counter
    from kedro.framework.project import pipelines
    from kedro.framework.session import KedroSession
    from kedro.framework.startup import bootstrap_project
    from kedro.runner import SequentialRunner, Task
    from prefect import flow, task
    from prefect.cache_policies import NO_CACHE
    from prefect.utilities.annotations import quote

    root = Path(project_root).resolve()
    metadata = bootstrap_project(root)
    choices = tuple(pipelines.keys())
    if selected_pipeline not in choices:
        raise ValueError(f'Pipeline {selected_pipeline!r} is not registered in {root}. Available: {choices}')

    @task(cache_policy=NO_CACHE, persist_result=False)
    def run_node(node, catalog, hook_manager, run_id):
        Task(node, catalog, is_async=False, hook_manager=hook_manager, run_id=run_id).execute()

    class PrefectRunner(SequentialRunner):
        def _run(self, pipeline, catalog, hook_manager=None, run_id=None):
            remaining = Counter(dataset for node in pipeline.nodes for dataset in node.inputs)
            states = {}
            for node in pipeline.nodes:
                state = run_node.with_options(name=node.name, task_run_name=node.name, tags=sorted(node.tags))(
                    quote(node), quote(catalog), quote(hook_manager), run_id,
                    wait_for=[states[parent] for parent in pipeline.node_dependencies[node]], return_state=True,
                )
                state.result()
                states[node] = state
                self._release_datasets(node, catalog, remaining, pipeline)

    @flow(name=f'{metadata.package_name}-registered-workflow', persist_result=False)
    def run_pipeline(pipeline_name: Literal[choices] = selected_pipeline, params: dict | None = None, env: str = 'local'):
        if pipeline_name not in choices: raise ValueError(f'Unknown registered pipeline: {pipeline_name}')
        with KedroSession.create(project_path=root, env=env, runtime_params=params or {}) as session:
            session.run(pipeline_names=[pipeline_name], runner=PrefectRunner())
        return {'pipeline': pipeline_name}

    return run_pipeline, metadata.package_name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', required=True)
    parser.add_argument('--pipeline', default='__default__')
    parser.add_argument('--params', default='{}')
    parser.add_argument('--env', default='local')
    parser.add_argument('--api-url')
    parser.add_argument('--serve', action='store_true')
    args = parser.parse_args()
    if args.api_url: os.environ['PREFECT_API_URL'] = args.api_url
    try:
        from prefect import serve
        from prefect.settings import get_current_settings
        if args.serve and not get_current_settings().api.url:
            raise ValueError('Serve requires a persistent Prefect API URL. Enter http://YOUR_SERVER:4200/api or configure a Prefect profile.')
        run, package = build_flow(args.project, args.pipeline)
    except ImportError as error:
        raise RuntimeError('Use the original project environment with its dependencies, Kedro 1.9, and Prefect 3 installed.') from error
    params = json.loads(args.params)
    if not isinstance(params, dict): raise ValueError('Runtime parameters must be a JSON object.')
    if args.serve:
        deployment = run.to_deployment(name=f'{package}-{args.pipeline}', concurrency_limit=1,
                                       parameters={'pipeline_name': args.pipeline, 'params': params, 'env': args.env},
                                       tags=['kedro', args.pipeline])
        serve(deployment)
    else:
        run(pipeline_name=args.pipeline, params=params, env=args.env)


if __name__ == '__main__': main()
