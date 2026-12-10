import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from kedro.pipeline import Pipeline, node

from export_templates import describe_pipeline, export_project
from graph_edits import GraphEdits, graph_index, resolve_graph
from serve_graphs import assemble_graph, run_builder_pipeline


def example_pipeline():
    return Pipeline([
        node(lambda: 2, None, "raw", name="load"),
        node(lambda *, value: {"result": value * 2}, {"value": "raw"}, {"result": "scaled"}, name="double"),
        node(lambda value: value, "scaled", "result", name="finish"),
    ])


def connected_edits():
    return GraphEdits.model_validate({
        "additions": [{"id": "added_1", "pipeline": "train_forecast", "node": "double"}],
        "connections": {"added_1": {"raw": "scaled"}, "finish": {"scaled": "builder_added_1_0"}},
    })


class GraphTests(unittest.TestCase):
    def setUp(self):
        self.base = "train_forecast"
        self.pipe = example_pipeline()
        self.graphs = {self.base: describe_pipeline(self.base, self.pipe)}

    def test_graph_and_kedro_bindings(self):
        edits = connected_edits()
        graph, sources, _ = resolve_graph(self.graphs, self.base, edits)
        edited = assemble_graph({self.base: self.pipe}, graph, sources, edits)
        self.assertEqual(graph, describe_pipeline(self.base, edited))
        copy = next(n for n in edited.nodes if n.name == "added_1")
        self.assertEqual(copy.run({"scaled": 4}), {"builder_added_1_0": 8})
        self.assertEqual(self.graphs[self.base]["layers"][-1][0]["inputs"], ["scaled"])

    def test_invalid_connections(self):
        for wires in [{"finish": {"scaled": "unknown"}}, {"double": {"raw": "result"}},
                      {"finish": {"scaled": "params:unexpected"}}, {"missing": {"a": "b"}}]:
            with self.subTest(wires=wires), self.assertRaises(ValueError):
                resolve_graph(self.graphs, self.base, GraphEdits(connections=wires))


def sample_project(root):
    package = root / "src/builder_test_project"
    package.mkdir(parents=True)
    (package / "__init__.py").touch()
    (package / "settings.py").touch()
    (package / "deployment.py").write_text("from kedro.runner import SequentialRunner as PrefectRunner\n")
    (root / "pyproject.toml").write_text('[tool.kedro]\npackage_name="builder_test_project"\n'
        'project_name="Builder Test Project"\nkedro_init_version="1.9.0"\nsource_dir="src"\n')
    (root / "conf/base").mkdir(parents=True)
    (root / "conf/local").mkdir()
    (root / "conf/base/catalog.yml").write_text("{}\n")
    (root / "conf/base/parameters.yml").write_text(
        "ml_tasks:\n  forecast:\n    targets: {signal: temperature}\n    train_locations: [A]\n"
        "    predict_locations: all\nobservation_query:\n  start_timestamp: '2024-01-01T00:00:00Z'\n"
        "  end_timestamp: '2025-01-01T00:00:00Z'\n")
    (package / "pipeline_registry.py").write_text(
        "from pathlib import Path\nfrom kedro.pipeline import Pipeline, node\n"
        "def finish(value):\n    Path('observed.txt').write_text(str(value))\n"
        "def register_pipelines():\n    return {'train_forecast': Pipeline(["
        "node(lambda: 2, None, 'raw', name='load'),"
        "node(lambda value: value * 2, 'raw', 'scaled', name='double'),"
        "node(finish, 'scaled', None, name='finish')])}\n")


class WorkerTests(unittest.TestCase):
    def test_session_runs_saved_connections_and_restores_registry(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, BUILDER_PROJECT_PATH=folder):
            root = Path(folder)
            sample_project(root)
            manifest = export_project(root, "local")
            edits = connected_edits()
            _, _, signature = resolve_graph(graph_index(manifest["presets"]), "train_forecast", edits)
            variant = dict(id=str(uuid4()), name="Double twice", version=1, edits=edits.model_dump(), signature=signature)
            dates = {"start_timestamp": "2024-01-01T00:00:00Z", "end_timestamp": "2025-01-01T00:00:00Z"}
            run_builder_pipeline.fn("forecast", "training", variant, dates)
            self.assertEqual((root / "observed.txt").read_text(), "8")
            from kedro.framework.project import pipelines
            self.assertEqual(len(pipelines["train_forecast"].nodes), 3)
            with self.assertRaisesRegex(ValueError, "registered graph changed"):
                run_builder_pipeline.fn("forecast", "training", variant | {"signature": "old"}, dates)
