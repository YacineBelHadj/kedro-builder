"""Serve saved graph versions from the private project's own Python environment."""

from contextlib import chdir, contextmanager
from importlib import import_module
import os
from pathlib import Path

from kedro.framework.project import pipelines
from kedro.framework.session import KedroSession
from kedro.pipeline import Pipeline
from prefect import flow, serve

from export_templates import export_project, STAGES
from graph_edits import flatten, GraphEdits, graph_index, resolve_graph
from run_settings import RunRequest, run_parameters


def remap(binding, changes):
    if isinstance(binding, dict):
        return {key: changes.get(dataset, dataset) for key, dataset in binding.items()}
    if isinstance(binding, list):
        return [changes.get(dataset, dataset) for dataset in binding]
    return changes.get(binding, binding)


def assemble_graph(registry, graph, sources, edits):
    indexes = {key: {node.name: node for node in registry[key].nodes} for key in {ref[0] for ref in sources.values()}}
    nodes = []
    for key, spec in flatten(graph).items():
        pipeline_name, source_name = sources[key]
        source = indexes[pipeline_name][source_name]
        wires = edits.connections.get(key, {})
        if key == source.name and not wires and spec["outputs"] == source.outputs:
            nodes.append(source)
            continue
        outputs = dict(zip(source.outputs, spec["outputs"], strict=True))
        # Kedro's public inputs/outputs flatten keyword bindings. Keep the original
        # str/list/dict shape and the bound callable, including partial functions.
        overrides = dict(inputs=remap(source._inputs, wires), outputs=remap(source._outputs, outputs))
        if key != source.name or pipeline_name != graph["name"]:
            overrides.update(name=key, namespace=None, confirms=remap(source.confirms, outputs))
        nodes.append(source._copy(**overrides))
    return Pipeline(nodes)


@contextmanager
def registered_variant(name, variant):
    # The dedicated serve deployment runs each flow in its own subprocess.
    # Load Kedro's requested-name cache before swapping the run-local entry.
    if hasattr(pipelines, "set_requested"):
        pipelines.set_requested([name])
    original = pipelines[name]
    pipelines[name] = variant
    try:
        yield
    finally:
        pipelines[name] = original


@flow(name="run-builder-pipeline", persist_result=False)
def run_builder_pipeline(model_task: str, stage: str, variant: dict, params: dict,
                         model_uris: dict[str, str] | None = None, env: str = "local"):
    from kedro.framework.startup import bootstrap_project

    root = Path(os.environ["BUILDER_PROJECT_PATH"]).resolve(strict=True)
    if env != os.environ.get("BUILDER_KEDRO_ENV", "local"):
        raise ValueError("This runner is configured for a different Kedro environment.")
    with chdir(root):
        metadata = bootstrap_project(root)
        manifest = export_project(root, env)
        preset = next((p for p in manifest["presets"] if p["task"] == model_task), None)
        if not preset or stage not in STAGES or stage not in preset["stages"]:
            raise ValueError("Unknown model task or stage.")
        name = preset["stages"][stage]["name"]
        edits = GraphEdits.model_validate(variant["edits"])
        graph, sources, signature = resolve_graph(graph_index(manifest["presets"], manifest["library"]), name, edits)
        if variant["signature"] != signature:
            raise ValueError("The registered graph changed. Refresh the snapshot and save a new version.")

        target_key = f"{model_task}_target"
        if set(params) - {"locations", "start_timestamp", "end_timestamp", target_key}:
            raise ValueError("Unsupported runtime parameter.")
        validated = RunRequest(task=model_task, stage=stage, request_id=variant["id"],
            locations=params.get("locations"), target=params.get(target_key), model_uris=model_uris or {},
            start_timestamp=params["start_timestamp"], end_timestamp=params["end_timestamp"])
        overrides = run_parameters(preset, validated, env)["params"]
        for channel, uri in validated.model_uris.items():
            overrides[f"{model_task}_{channel}_model_uri"] = uri

        runner = import_module(f"{metadata.package_name}.deployment").PrefectRunner()
        edited_pipeline = assemble_graph(pipelines, graph, sources, edits)
        with KedroSession.create(project_path=root, env=env, runtime_params=overrides) as session:
            with registered_variant(name, edited_pipeline):
                session.run(pipeline_names=[name], runner=runner)


if __name__ == "__main__":
    serve(run_builder_pipeline.to_deployment(name="run-builder-pipeline", concurrency_limit=1))
