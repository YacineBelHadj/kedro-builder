"""Validate the run settings shared by the API and the graph worker."""

from datetime import datetime
import re
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task: str
    stage: Literal["training", "inference", "adaptation"]
    request_id: UUID
    variant_id: UUID | None = None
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
