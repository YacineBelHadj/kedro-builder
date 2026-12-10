"""Export registered model pipelines using the Kedro project's own environment."""

import argparse
from contextlib import redirect_stdout
import json
from pathlib import Path
import sys

STAGES = {"training": "train", "inference": "predict", "adaptation": "adapt"}


def describe_pipeline(name, pipeline):
    parents = pipeline.node_dependencies
    return {
        "name": name,
        "layers": [
            [
                {
                    "name": node.name,
                    "inputs": node.inputs,
                    "outputs": node.outputs,
                    "parents": sorted(parent.name for parent in parents[node]),
                }
                for node in sorted(layer, key=lambda node: node.name)
            ]
            for layer in pipeline.grouped_nodes
        ],
    }


def export_project(root, env):
    from kedro.framework.startup import bootstrap_project

    bootstrap_project(root)
    from kedro.framework.project import pipelines, settings

    def parameters(overrides):
        loader = settings.CONFIG_LOADER_CLASS(
            conf_source=str(root / settings.CONF_SOURCE),
            env=env,
            runtime_params=overrides,
            **settings.CONFIG_LOADER_ARGS,
        )
        return loader["parameters"]

    params = parameters({})
    tasks = params["ml_tasks"]
    # Show a target as editable only if this runtime override changes it.
    marker = "__builder_target_probe__"
    probe = parameters({f"{task}_target": marker for task in tasks})["ml_tasks"]
    query = params["observation_query"]
    presets = []
    for task, config in sorted(tasks.items()):
        stages = {}
        for stage, prefix in STAGES.items():
            name = f"{prefix}_{task}"
            if name in pipelines:
                stages[stage] = describe_pipeline(name, pipelines[name])
        if not stages:
            continue
        targets = config["targets"]
        editable = [key for key in targets if probe[task]["targets"][key] == marker]
        presets.append({
            "task": task,
            "stages": stages,
            "targets": targets,
            "editable_target": editable[0] if len(editable) == 1 else None,
            "train_locations": config["train_locations"],
            "predict_locations": config["predict_locations"],
            "start_timestamp": str(query["start_timestamp"]),
            "end_timestamp": str(query["end_timestamp"]),
        })
    if not presets:
        raise ValueError("No registered model pipelines match the configured tasks.")
    stage_names = {graph["name"] for preset in presets for graph in preset["stages"].values()}
    library = [describe_pipeline(name, pipelines[name]) for name in sorted(pipelines)
               if name != "__default__" and name not in stage_names]
    return {"version": 1, "env": env, "presets": presets, "library": library}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, default=Path.cwd())
    parser.add_argument("--env", default="local")
    args = parser.parse_args()
    with redirect_stdout(sys.stderr):
        result = export_project(args.project.resolve(), args.env)
    print(json.dumps(result, indent=2))
