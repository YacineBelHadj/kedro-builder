"""Same-origin API for a private Kedro template manifest and a Prefect 3 deployment."""

from contextlib import asynccontextmanager
from datetime import datetime
import hashlib
import json
import logging
import os
from pathlib import Path
import re
from typing import Literal
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from prefect.client.orchestration import get_client
from prefect.exceptions import ObjectNotFound

log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app):
    manifest = json.loads(Path(os.environ["BUILDER_MANIFEST"]).read_text())
    if manifest.get("version") != 1 or not manifest["presets"]:
        raise ValueError("Expected a version 1 Builder manifest with at least one preset")
    app.state.presets = {p["task"]: p for p in manifest["presets"]}
    app.state.env = manifest["env"]
    app.state.deployment = os.environ["BUILDER_DEPLOYMENT"]
    app.state.ui_url = os.environ["BUILDER_PREFECT_UI_URL"].rstrip("/")
    if not os.environ.get("PREFECT_API_URL"):
        raise ValueError("Set PREFECT_API_URL to the existing Prefect server")
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task: str
    stage: Literal["training", "inference", "adaptation"]
    request_id: UUID
    target: str | None = Field(default=None, max_length=200)
    locations: list[str] | Literal["all"] | None = Field(default=None)
    start_timestamp: datetime
    end_timestamp: datetime
    model_uris: dict[str, str] = Field(default_factory=dict)


def run_parameters(preset, run, env):
    if run.stage not in preset["stages"]:
        raise ValueError("This stage is unavailable for the selected preset.")
    dates = (run.start_timestamp, run.end_timestamp)
    if any(date.utcoffset() is None for date in dates) or dates[0] >= dates[1]:
        raise ValueError("Supply a start before the end, both with time zones.")
    params = {"start_timestamp": dates[0].isoformat(), "end_timestamp": dates[1].isoformat()}
    if run.locations is not None:
        if isinstance(run.locations, list) and (
            not 1 <= len(run.locations) <= 1000 or
            any(not value.strip() or len(value) > 200 for value in run.locations)
        ):
            raise ValueError("Enter one or more location names.")
        params["locations"] = run.locations
    if run.target is not None:
        if not preset["editable_target"] or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", run.target):
            raise ValueError("Select an editable preset and enter a valid signal name.")
        params[f"{run.task}_target"] = run.target

    channels = set(preset["targets"])
    selected = set(run.model_uris)
    if selected - channels or (run.stage == "training" and selected):
        raise ValueError("Model channels do not match this stage.")
    if run.stage == "adaptation" and selected != channels:
        raise ValueError("Adaptation needs a registered model version or alias for each channel.")
    for uri in run.model_uris.values():
        if not re.fullmatch(r"models:/[\w.-]+(?:/[1-9]\d*|@[\w-]+)", uri):
            raise ValueError("Use a registered MLflow model such as models:/forecast/1 or models:/forecast@champion.")
    return {
        "model_task": run.task, "stage": run.stage, "params": params,
        "env": env, "model_uris": run.model_uris,
    }


@app.get("/templates")
def templates(request: Request):
    return {"presets": list(request.app.state.presets.values())}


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

    payload_hash = hashlib.sha256(json.dumps(parameters, sort_keys=True).encode()).hexdigest()
    try:
        async with get_client() as client:
            deployment = await client.read_deployment_by_name(state.deployment)
            flow_run = await client.create_flow_run_from_deployment(
                deployment.id, parameters=parameters,
                idempotency_key=f"builder-{deployment.id}-{run.request_id}-{payload_hash}",
            )
    except ObjectNotFound as exc:
        raise HTTPException(503, "The configured Prefect deployment was not found.") from exc
    except Exception as exc:
        log.exception("Prefect submission failed")
        raise HTTPException(502, "Could not confirm submission with Prefect. Retry to check the same request.") from exc
    return {"id": str(flow_run.id), "url": f"{state.ui_url}/runs/flow-run/{flow_run.id}"}
