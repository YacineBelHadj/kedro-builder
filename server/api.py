"""Same-origin API for a private Kedro template manifest and a Prefect 3 deployment."""

from contextlib import asynccontextmanager
import hashlib
import json
import logging
import os
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from prefect.client.orchestration import get_client
from prefect.exceptions import ObjectNotFound

from graph_edits import GraphEdits, graph_index, resolve_graph
from run_settings import RunRequest, run_parameters
from variants import get_variant, initialize, list_variants, save_variant

log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app):
    manifest = json.loads(Path(os.environ["BUILDER_MANIFEST"]).read_text())
    if manifest.get("version") != 1 or not manifest["presets"]:
        raise ValueError("Expected a version 1 Builder manifest with at least one preset")
    app.state.presets = {p["task"]: p for p in manifest["presets"]}
    app.state.library = manifest.get("library", [])
    app.state.db = Path(os.environ.get("BUILDER_VARIANTS_DB", Path.home() / ".local/share/kedro-builder/variants.sqlite3"))
    initialize(app.state.db)
    app.state.graph_deployment = os.environ.get("BUILDER_GRAPH_DEPLOYMENT", "run-builder-pipeline/run-builder-pipeline")
    app.state.env = manifest["env"]
    app.state.deployment = os.environ["BUILDER_DEPLOYMENT"]
    app.state.ui_url = os.environ["BUILDER_PREFECT_UI_URL"].rstrip("/")
    if not os.environ.get("PREFECT_API_URL"):
        raise ValueError("Set PREFECT_API_URL to the existing Prefect server")
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/templates")
def templates(request: Request):
    state = request.app.state
    return {"presets": list(state.presets.values()), "variants": list_variants(state.db), "library": state.library}


class SaveVariant(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    task: str
    stage: Literal["training", "inference", "adaptation"]
    name: str = Field(min_length=1, max_length=90)
    edits: GraphEdits


@app.post("/variants", status_code=201)
def store_variant(data: SaveVariant, request: Request):
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "Send application/json.")
    state = request.app.state
    stage = state.presets.get(data.task, {}).get("stages", {}).get(data.stage)
    if stage is None:
        raise HTTPException(404, "Unknown preset or stage.")
    if not data.name.strip():
        raise HTTPException(422, "Give the edited pipeline a name.")
    try:
        graph, _, signature = resolve_graph(graph_index(state.presets.values(), state.library), stage["name"], data.edits)
        return save_variant(state.db, str(data.id), {
            "task": data.task, "stage": data.stage, "name": data.name.strip(), "graph": graph,
            "signature": signature, "edits": data.edits.model_dump(),
        })
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/runs", status_code=201)
async def create_run(run: RunRequest, request: Request):
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "Send application/json.")
    state = request.app.state
    preset = state.presets.get(run.task)
    if preset is None:
        raise HTTPException(404, "Unknown preset.")
    try:
        parameters = run_parameters(preset, run, state.env)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    deployment_name = state.deployment
    if run.variant_id:
        variant = get_variant(state.db, run.variant_id)
        if not variant or (variant["task"], variant["stage"]) != (run.task, run.stage):
            raise HTTPException(404, "Unknown saved pipeline for this preset and stage.")
        parameters["variant"] = {key: variant[key] for key in ("id", "name", "version", "edits", "signature")}
        deployment_name = state.graph_deployment

    payload_hash = hashlib.sha256(json.dumps(parameters, sort_keys=True).encode()).hexdigest()
    try:
        async with get_client() as client:
            deployment = await client.read_deployment_by_name(deployment_name)
            flow_run = await client.create_flow_run_from_deployment(
                deployment.id, parameters=parameters,
                idempotency_key=f"builder-{deployment.id}-{run.request_id}-{payload_hash}",
            )
    except ObjectNotFound as exc:
        raise HTTPException(503, f"Start the Prefect deployment {deployment_name} to run this pipeline.") from exc
    except Exception as exc:
        log.exception("Prefect submission failed")
        raise HTTPException(502, "Could not confirm submission with Prefect. Retry to check the same request.") from exc
    return {"id": str(flow_run.id), "url": f"{state.ui_url}/runs/flow-run/{flow_run.id}"}
