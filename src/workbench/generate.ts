import { stringify } from 'yaml';
import { ManifestSchema, BundleSchema, validateManifest, type Manifest, type SourceBundle } from './model';

/** Emit Python literals, never interpolate user text as executable expressions. */
function py(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'string') return JSON.stringify(value).replace(/\\u([0-9a-f]{4})/gi, '\\u$1');
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(py).join(', ')}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${py(key)}: ${py(item)}`).join(', ')}}`;
}

export function generateProject(raw: Manifest, source: SourceBundle): Record<string, string> {
  const manifest = ManifestSchema.parse(raw);
  const bundle = BundleSchema.parse(source);
  const errors = validateManifest(manifest, bundle);
  if (errors.length) throw new Error(errors.join('\n'));
  const pkg = manifest.project.package_name;
  const base = `src/${pkg}`;
  const stages = Object.keys(manifest.workflows);
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(bundle.files)) {
    if (!path.endsWith('.py') || path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '..' || part.startsWith('.'))) throw new Error(`Invalid source path: ${path}`);
    files[`src/${path}`] = content;
  }
  files[`${base}/__init__.py`] = '"""Kedro integration generated from explicit function mappings."""\n';
  files[`${base}/__main__.py`] = 'from kedro.framework.cli.utils import find_run_command\n\ndef main():\n    find_run_command(__package__)()\n\nif __name__ == "__main__":\n    main()\n';
  files[`${base}/settings.py`] = `from kedro.config import OmegaConfigLoader\nCONFIG_LOADER_CLASS = OmegaConfigLoader\nCONFIG_LOADER_ARGS = {"base_env": "base", "default_run_env": "local"}\n${manifest.tracking ? 'from .hooks import TrackingHooks\nHOOKS = (TrackingHooks(),)\n' : ''}`;
  files[`${base}/pipelines/__init__.py`] = '';
  for (const [stage, workflow] of Object.entries(manifest.workflows)) {
    const wrappers: string[] = [];
    const definitions: string[] = [];
    workflow.nodes.forEach((node, index) => {
      const component = bundle.components.find(item => item.reference === node.function)!;
      const [module, qualified] = node.function.split(':');
      const args = Object.keys(node.inputs);
      const positional = component.arguments.filter(argument => argument.kind === 'positional_only' && args.includes(argument.name)).map(argument => argument.name);
      const keywords = args.filter(argument => !positional.includes(argument)).map(argument => `${argument}=${argument}`);
      wrappers.push(`def step_${index}(${args.join(', ')}):\n    target = import_module(${py(module)})\n    for attribute in ${py(qualified.split('.'))}:\n        target = getattr(target, attribute)\n    return target(${[...positional, ...keywords].join(', ')})`);
      definitions.push(`        node(step_${index}, inputs=${py(args.length ? node.inputs : null)}, outputs=${py(node.outputs)}, name=${py(`${stage}.${node.name}`)}, tags=${py([...new Set([stage, ...workflow.tags, ...node.tags])])}),`);
    });
    files[`${base}/pipelines/${stage}/__init__.py`] = 'from .pipeline import create_pipeline\n';
    files[`${base}/pipelines/${stage}/nodes.py`] = `"""Thin adapters; imported source remains unchanged."""\nfrom importlib import import_module\n\n${wrappers.join('\n\n')}\n`;
    files[`${base}/pipelines/${stage}/pipeline.py`] = `from kedro.pipeline import Pipeline, node\nfrom .nodes import ${workflow.nodes.map((_, index) => `step_${index}`).join(', ')}\n\ndef create_pipeline(**kwargs):\n    return Pipeline([\n${definitions.join('\n')}\n    ])\n`;
  }
  files[`${base}/pipeline_registry.py`] = `${stages.map((stage, index) => `from .pipelines.${stage} import create_pipeline as build_${index}`).join('\n')}\n\ndef register_pipelines():\n    pipelines = {${stages.map((stage, index) => `${py(stage)}: build_${index}()`).join(', ')}}\n    pipelines["__default__"] = pipelines[${py(manifest.default_workflow)}]\n    return pipelines\n`;
  files['conf/base/catalog.yml'] = stringify(manifest.catalog);
  files['conf/base/parameters.yml'] = stringify(manifest.parameters);
  files['conf/local/README.md'] = 'Put environment-specific configuration here. Keep credentials outside the exported project.\n';
  files['builder.yml'] = stringify(manifest);
  const deps = [...new Set(['kedro~=1.9.0', 'kedro-datasets>=9,<10', 'prefect>=3,<4', ...(manifest.tracking ? ['mlflow>=3,<4'] : []), ...manifest.dependencies])];
  const modules = Object.keys(bundle.files).filter(path => !path.includes('/') && path !== '__init__.py').map(path => path.slice(0, -3));
  files['pyproject.toml'] = `[build-system]\nrequires = ["setuptools>=68"]\nbuild-backend = "setuptools.build_meta"\n\n[project]\nname = ${JSON.stringify(pkg)}\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = ${JSON.stringify(deps, null, 2)}\n\n[tool.kedro]\npackage_name = ${JSON.stringify(pkg)}\nproject_name = ${JSON.stringify(manifest.project.name)}\nkedro_init_version = "1.9.0"\nsource_dir = "src"\n\n[tool.setuptools]\npackage-dir = {"" = "src"}\npy-modules = ${JSON.stringify(modules)}\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\nnamespaces = true\n`;
  files[`${base}/deployment.py`] = deployment(pkg, manifest);
  if (manifest.tracking) files[`${base}/hooks.py`] = tracking(manifest);
  files['README.md'] = `# ${manifest.project.name}\n\nGenerated by Kedro Builder. Original Python modules are preserved under src/.\n\n## Install and run\n\nUse Python 3.11 or newer and install this project in a virtual environment:\n\n\`\`\`sh\npython -m pip install -e .\nkedro run --pipelines=${manifest.default_workflow}\npython -m ${pkg}.deployment --stage ${manifest.default_workflow}\n\`\`\`\n\nInstall any dataset extras or original project dependencies listed in builder.yml. External input files and package resources are not bundled; provide their catalog paths.\n\n## Prefect\n\nSet PREFECT_API_URL to your Prefect server API, then run:\n\n\`\`\`sh\npython -m ${pkg}.deployment --serve\n\`\`\`\n\nThe deployment exposes a stage selector (${stages.join(', ')}), params, model_uri, and env. Each Kedro node is a named Prefect task. Execution is sequential with a shared Kedro catalog and hooks. Keep the serving process running on the machine that should execute the workflows. Prefect's server may be on another machine.\n\nWorkflow stages are independent. Inference and adaptation must explicitly load their model through a persistent catalog entry. Training does not automatically promote a model or invent adaptation logic.\n\n${manifest.tracking ? 'MLflow tracking is enabled. Set MLFLOW_TRACKING_URI. Only explicitly named metric outputs and artifact paths are logged; model serialization is configured in the catalog.\n' : ''}`;
  return files;
}

function deployment(pkg: string, manifest: Manifest): string {
  return `"""Run the same registered Kedro pipelines from Prefect 3."""
import argparse
import json
from collections import Counter
from pathlib import Path
from typing import Literal
from kedro.framework.session import KedroSession
from kedro.framework.startup import bootstrap_project
from kedro.runner import SequentialRunner, Task
from prefect import flow, task, serve
from prefect.cache_policies import NO_CACHE
from prefect.utilities.annotations import quote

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
                wait_for=[states[parent] for parent in pipeline.node_dependencies[node]],
                return_state=True,
            )
            state.result()
            states[node] = state
            self._release_datasets(node, catalog, remaining, pipeline)

@flow(name=${py(pkg + '-workflow')}, persist_result=False)
def run_pipeline(stage: Literal[${Object.keys(manifest.workflows).map(py).join(', ')}] = ${py(manifest.default_workflow)}, params: dict | None = None, model_uri: str | None = None, env: str = "local"):
    if stage not in ${py(Object.keys(manifest.workflows))}:
        raise ValueError(f"Unknown workflow: {stage}")
    overrides = dict(params or {})
    if model_uri is not None:
        overrides["model_uri"] = model_uri
    project = Path(__file__).resolve().parents[2]
    bootstrap_project(project)
    with KedroSession.create(project_path=project, env=env, runtime_params=overrides) as session:
        session.run(pipeline_names=[stage], runner=PrefectRunner())
    return {"stage": stage}

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--serve", action="store_true")
    parser.add_argument("--stage", choices=${py(Object.keys(manifest.workflows))}, default=${py(manifest.default_workflow)})
    parser.add_argument("--params", default="{}")
    parser.add_argument("--env", default="local")
    parser.add_argument("--model-uri")
    args = parser.parse_args()
    if args.serve:
        serve(run_pipeline.to_deployment(name=${py(pkg)}, concurrency_limit=1))
    else:
        run_pipeline(stage=args.stage, params=json.loads(args.params), model_uri=args.model_uri, env=args.env)
`;
}

function tracking(manifest: Manifest): string {
  return `"""Explicit MLflow tracking configured by builder.yml."""
import os
from pathlib import Path
from numbers import Real
import mlflow
from kedro.framework.hooks import hook_impl

class TrackingHooks:
    @hook_impl
    def before_pipeline_run(self, run_params, catalog):
        if not os.environ.get("MLFLOW_TRACKING_URI"):
            raise ValueError("Set MLFLOW_TRACKING_URI before running a tracked workflow")
        mlflow.set_tracking_uri(os.environ["MLFLOW_TRACKING_URI"])
        mlflow.set_experiment(${py(manifest.tracking!.experiment)})
        mlflow.start_run(tags={"kedro_run_id": run_params["run_id"]}, nested=mlflow.active_run() is not None)
        try:
            mlflow.log_dict(catalog.load("parameters"), "parameters.json")
        except Exception:
            mlflow.end_run(status="FAILED")
            raise

    @hook_impl
    def after_node_run(self, outputs):
        for name in ${py(manifest.tracking!.metrics)}:
            if name not in outputs:
                continue
            value = outputs[name]
            values = value if isinstance(value, dict) else {name: value}
            for key, metric in values.items():
                if isinstance(metric, Real) and not isinstance(metric, bool):
                    mlflow.log_metric(str(key), float(metric))

    @hook_impl
    def after_pipeline_run(self, run_params):
        try:
            root = Path(run_params["project_path"]).resolve()
            for value in ${py(manifest.tracking!.artifacts)}:
                path = (root / value).resolve()
                if not path.is_relative_to(root):
                    raise ValueError("Tracked artifacts must be inside the project")
                if path.is_dir():
                    mlflow.log_artifacts(str(path), artifact_path=path.name)
                else:
                    mlflow.log_artifact(str(path))
        except Exception:
            mlflow.end_run(status="FAILED")
            raise
        mlflow.end_run()

    @hook_impl
    def on_pipeline_error(self, run_params):
        active = mlflow.active_run()
        if active and active.data.tags.get("kedro_run_id") == run_params["run_id"]:
            mlflow.end_run(status="FAILED")
`;
}
