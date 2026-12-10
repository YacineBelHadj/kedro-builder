"""Resolve a saved edit using only nodes and data bindings in the project registry."""

import hashlib
import json
from graphlib import CycleError, TopologicalSorter

from pydantic import BaseModel, ConfigDict, Field


class AddedNode(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^added_[a-z0-9_]{1,60}$")
    pipeline: str
    node: str


class GraphEdits(BaseModel):
    model_config = ConfigDict(extra="forbid")
    additions: list[AddedNode] = Field(default_factory=list, max_length=100)
    # Node instance -> original input dataset -> selected source dataset.
    connections: dict[str, dict[str, str]] = Field(default_factory=dict, max_length=1000)


def graph_index(presets, library=()):
    graphs = {graph["name"]: graph for graph in library}
    graphs.update((graph["name"], graph) for preset in presets for graph in preset["stages"].values())
    return graphs


def flatten(graph):
    return {node["name"]: node for layer in graph["layers"] for node in layer}


def parameter(dataset):
    return dataset == "parameters" or dataset.startswith("params:")


def resolve_graph(graphs, base, edits):
    original = flatten(graphs[base])
    nodes = {key: dict(value) for key, value in original.items()}
    original_outputs = {output for node in nodes.values() for output in node["outputs"]}
    external = {source for node in nodes.values() for source in node["inputs"]} - original_outputs
    sources = {key: (base, key) for key in nodes}
    for addition in edits.additions:
        source = flatten(graphs.get(addition.pipeline, {"layers": []})).get(addition.node)
        if source is None or addition.id in nodes:
            raise ValueError("Choose a registered function and a unique instance name.")
        if not source["outputs"]:
            raise ValueError("Choose a function that produces a dataset.")
        sources[addition.id] = (addition.pipeline, addition.node)
        nodes[addition.id] = dict(source, name=addition.id, outputs=[
            f"builder_{addition.id}_{index}" for index in range(len(source["outputs"]))
        ])

    producers = {}
    for key, node in nodes.items():
        for output in node["outputs"]:
            if output in producers or output in external:
                raise ValueError(f"Dataset name collision: {output}")
            producers[output] = key
    if edits.connections.keys() - nodes.keys():
        raise ValueError("A connection refers to an unknown node.")
    for key, node in nodes.items():
        wires = edits.connections.get(key, {})
        if wires.keys() - set(node["inputs"]):
            raise ValueError(f"{key} has no such input.")
        if any(parameter(source) or parameter(destination) for source, destination in wires.items()):
            raise ValueError("Parameter bindings come from the registered function.")
        inputs = [wires.get(name, name) for name in node["inputs"]]
        for name in inputs:
            if not parameter(name) and name not in producers and name not in external:
                raise ValueError(f"Choose an available dataset for {key}: {name}")
        node["inputs"] = inputs
        node["parents"] = sorted({producers[name] for name in inputs if name in producers})
    sorter = TopologicalSorter({key: node["parents"] for key, node in nodes.items()})
    try:
        sorter.prepare()
    except CycleError as exc:
        raise ValueError("These connections form a cycle. Choose an earlier output.") from exc
    layers = []
    while sorter.is_active():
        ready = sorted(sorter.get_ready())
        layers.append([nodes[key] for key in ready])
        sorter.done(*ready)
    # Detect port/graph changes between the exported snapshot and the runner checkout.
    refs = {name: graphs[name] for name in sorted({p for p, _ in sources.values()})}
    signature = hashlib.sha256(json.dumps(refs, sort_keys=True).encode()).hexdigest()
    return {"name": base, "layers": layers}, sources, signature
