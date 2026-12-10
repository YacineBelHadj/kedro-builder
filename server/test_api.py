import os
import unittest
from tempfile import NamedTemporaryFile, TemporaryDirectory
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient

from api import app

GRAPH = {"name": "train_forecast", "layers": [
    [{"name": "scale", "inputs": ["raw"], "outputs": ["scaled"], "parents": []}],
    [{"name": "report", "inputs": ["scaled"], "outputs": [], "parents": ["scale"]}],
]}
TASK = {"task": "forecast", "stages": {"training": GRAPH, "inference": dict(GRAPH, name="predict_forecast"), "adaptation": dict(GRAPH, name="adapt_forecast")},
        "editable_target": "signal", "targets": {"signal": "temperature"}}


class RunTests(unittest.TestCase):
    def setUp(self):
        import json

        manifest = self.enterContext(NamedTemporaryFile(mode="w"))
        json.dump({"version": 1, "env": "local", "presets": [TASK]}, manifest)
        manifest.flush()
        self.enterContext(patch.dict(os.environ, BUILDER_MANIFEST=manifest.name,
            BUILDER_VARIANTS_DB=os.path.join(self.enterContext(TemporaryDirectory()), "edits.db"),
            BUILDER_DEPLOYMENT="run-pipeline/run-pipeline", PREFECT_API_URL="http://localhost:4200/api",
            BUILDER_PREFECT_UI_URL="https://prefect.example.org"))
        self.client = self.enterContext(TestClient(app))
        manager = self.enterContext(patch("api.get_client", return_value=AsyncMock())).return_value
        self.prefect = manager.__aenter__.return_value
        self.prefect.read_deployment_by_name.return_value.id = uuid4()
        self.prefect.create_flow_run_from_deployment.return_value.id = uuid4()
        self.payload = {
            "task": "forecast", "stage": "training", "request_id": str(uuid4()),
            "start_timestamp": "2024-01-01T00:00:00Z", "end_timestamp": "2025-01-01T00:00:00Z",
        }

    def test_select_and_run(self):
        self.assertEqual(self.client.get("/templates").json(), {"presets": [TASK], "variants": [], "library": []})
        payload = self.payload | {"target": "alt_signal", "locations": ["A", "B"]}
        first = self.client.post("/runs", json=payload)
        self.assertEqual(first.status_code, 201, first.text)
        self.assertTrue(first.json()["url"].endswith(first.json()["id"]))
        args = self.prefect.create_flow_run_from_deployment.await_args.kwargs
        self.assertEqual(args["parameters"]["params"]["forecast_target"], "alt_signal")
        self.assertEqual(args["parameters"]["params"]["locations"], ["A", "B"])
        self.client.post("/runs", json=payload)
        self.assertEqual(args, self.prefect.create_flow_run_from_deployment.await_args.kwargs)

    def test_adapt_and_infer(self):
        for stage, models in [("inference", {}), ("adaptation", {"signal": "models:/station@champion"})]:
            response = self.client.post("/runs", json=self.payload | {"stage": stage, "model_uris": models})
            self.assertEqual(response.status_code, 201, response.text)
            params = self.prefect.create_flow_run_from_deployment.await_args.kwargs["parameters"]
            self.assertEqual(params["model_uris"], models)
            self.assertNotIn("locations", params["params"])

    def test_saved_pipeline_versions(self):
        save = {"id": str(uuid4()), "task": "forecast", "stage": "training", "name": "Alternate",
                "edits": {"connections": {"report": {"scaled": "raw"}}}}
        first = self.client.post("/variants", json=save)
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual(first.json(), self.client.post("/variants", json=save).json())
        second = self.client.post("/variants", json=save | {"id": str(uuid4())})
        self.assertEqual(second.json()["version"], 2)
        versions = self.client.get("/templates").json()["variants"]
        self.assertEqual([v["version"] for v in versions], [2, 1])
        request = self.payload | {"variant_id": save["id"]}
        self.assertEqual(self.client.post("/runs", json=request).status_code, 201)
        self.prefect.read_deployment_by_name.assert_awaited_with("run-builder-pipeline/run-builder-pipeline")
        params = self.prefect.create_flow_run_from_deployment.await_args.kwargs["parameters"]
        self.assertEqual(params["variant"]["version"], 1)
        self.assertEqual(params["variant"]["edits"]["connections"], save["edits"]["connections"])
        self.assertEqual(self.client.post("/runs", json=request | {"stage": "inference"}).status_code, 404)
        self.assertEqual(self.client.post("/variants", json=save | {"edits": {}}).status_code, 422)

    def test_reject_invalid_submissions(self):
        for changes in [{"task": "unknown"}, {"params": {"unknown": 1}}, {"env": "other"},
                        {"stage": "adaptation"}, {"end_timestamp": self.payload["start_timestamp"]},
                        {"stage": "inference", "model_uris": {"signal": "file:///tmp/model"}},
                        {"stage": "inference", "model_uris": {"unknown": "models:/station/1"}},
                        {"model_uris": {"signal": "models:/station/1"}}]:
            with self.subTest(changes=changes):
                self.assertIn(self.client.post("/runs", json=self.payload | changes).status_code, [404, 422])
        self.prefect.create_flow_run_from_deployment.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
