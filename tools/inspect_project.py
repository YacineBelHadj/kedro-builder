"""Read a trusted Kedro project registry with its own Python environment."""
import argparse
import contextlib
import functools
import inspect
import json
import os
from pathlib import Path
import sys
import tempfile
import textwrap


def function_source(function, source_dir):
    while isinstance(function, functools.partial):
        function = function.func
    function = inspect.unwrap(function)
    try:
        path = inspect.getsourcefile(function)
        if path and Path(path).resolve().is_relative_to(source_dir):
            return textwrap.dedent(inspect.getsource(function)).rstrip()
    except (OSError, TypeError):
        pass
    return None


def inspect_project(root):
    from kedro.framework.startup import bootstrap_project

    metadata = bootstrap_project(root)
    from kedro.framework.project import pipelines

    source_dir = Path(metadata.source_dir).resolve()
    result = []
    for name, pipeline in sorted(pipelines.items()):
        nodes = []
        for node in pipeline.nodes:
            entry = {"name": node.name, "inputs": node.inputs, "outputs": node.outputs,
                     "tags": sorted(node.tags), "namespace": node.namespace}
            code = function_source(node.func, source_dir)
            if code:
                entry["functionCode"] = code
            nodes.append(entry)
        result.append({"name": name, "nodes": nodes})

    # Read only plain catalog presentation fields. Resolving credentials or
    # constructing datasets would be unnecessary for a graph preview.
    import yaml
    catalog = {}
    base = root / "conf" / "base"
    for path in sorted(base.rglob("*")):
        if path.suffix not in (".yaml", ".yml") or not any(
            part.startswith("catalog") for part in path.relative_to(base).parts
        ):
            continue
        for key, value in (yaml.safe_load(path.read_text()) or {}).items():
            if isinstance(key, str) and isinstance(value, dict):
                catalog[key] = {k: value[k] for k in ("type", "filepath") if isinstance(value.get(k), str)}
    return {"format": "kedro-builder/v1", "resolution": "runtime", "name": metadata.project_name,
            "packageName": metadata.package_name, "catalog": catalog, "pipelines": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, default=Path.cwd())
    parser.add_argument("--output", type=Path, help="Defaults to standard output")
    args = parser.parse_args()
    root = args.project.resolve()
    output = args.output.absolute() if args.output else None
    os.chdir(root)
    with contextlib.redirect_stdout(sys.stderr):
        result = inspect_project(root)
    if output:
        # Keep the old snapshot intact if inspection or serialization fails.
        stream = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False)
        temporary = Path(stream.name)
        try:
            with stream:
                json.dump(result, stream, ensure_ascii=False)
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    else:
        json.dump(result, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
