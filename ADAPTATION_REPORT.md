# Kedro Builder adaptation

Upstream baseline: `kedro-org/kedro-builder` at
`de23dbe131833f84fcfd5f1a834e49922cb7fcbb`.

Fork: `YacineBelHadj/kedro-builder` (already existed).
Branch: `codex/project-import-workflows`.
The implementation is based on the fork's existing `152227e` commit and preserves
its local/GitHub project importer, registry snapshot helper, native canvas, and
existing persistence behavior.

## Adaptations

| Area | What changed |
| --- | --- |
| Interface | Added **Import Python project** and a project workbench inside the existing application. |
| Discovery | AST inspector with selectable roots, signatures, docs, line numbers, dependency hints, and wrapper-required diagnostics. No execution during inspection. |
| Components | Library populated from imported public functions/methods, with source inspection and explicit workflow assignment. No wind, DEM, or CatBoost assumptions. |
| Mapping | Versioned YAML schema for functions, arguments, datasets, parameters, dependencies, workflows, default workflow, tags, and optional tracking. |
| Validation | Required/unknown arguments, missing parameters and external inputs, cycles, duplicate outputs, unsupported callables, invalid names, and package collisions. |
| Graph | Workflow selection, function/dataset graph, and editable bindings/output/tags. YAML remains authoritative. |
| Generation | Preserved Python modules plus adapters, independent registered pipelines, catalog/parameters, package metadata, and Prefect entry point. |
| Export | Generated-file preview, project ZIP, mapping download, workspace backup/restore, and browser draft storage. |
| Execution | Local Python companion: immutable submissions, environment preparation, run/serve jobs, bounded logs, cancellation, and per-project concurrency control. |
| Prefect | Stage/runtime settings and one named/tagged task per Kedro node, preserving catalog operations and hooks. |
| MLflow | Optional hooks for parameters, declared metrics/artifacts, and failure status; explicit model serialization through the catalog. |
| Examples | A training/inference/adaptation model and an unrelated text-processing project. |
| Documentation | Setup, mapping, execution, deployment, testing, and supported-scope guide. |

The existing visual editor and project importer remain available. The workbench
uses the existing React/TypeScript, React Flow, and YAML dependencies.
Its companion uses only Python's standard library. Exported projects declare their
own runtime dependencies.

## Verification

- Production TypeScript/Vite build and ESLint checks.
- **388 passing JavaScript/TypeScript tests**, including the optional real-runtime
  test with `KEDRO_TEST_PYTHON` configured.
- **8 passing Python tests**: inspection without execution, package paths,
  unsupported signatures, limits/traversal, submission, failures, concurrency,
  and cancellation.
- Real generated-project checks with **Kedro 1.9.0, kedro-datasets 9.6.0,
  Prefect 3.9.8, MLflow 3.18.1**: saved model mean 2.0, MAE 1.5, inference
  predictions `[2.0, 2.0]`, adapted mean 3.5. Also checked task names/tags,
  deployment stage choices, failed-flow propagation, and failed MLflow runs.
- Browser verification of discovery, library, graph, bindings, stage selection,
  generated Prefect code preview, environment preparation, and a completed sample
  training run through the UI using an isolated local Prefect configuration.
- AST-only scan of `wind-shm-workflow-factor` at `f06576a`: **20 source files,
  48 discovered public functions/methods, 27 directly mappable**, no parse
  diagnostics. Other callables need explicit wrappers. No real wind-SHM
  training or API access was performed.

## Boundaries

This is a local implementation for explicit Python-function/YAML mappings. It does
not promise semantic understanding of arbitrary code. The preserved native importer
can display registered graphs through snapshots. The new execution path does not
automatically convert those snapshots, migrate arbitrary existing hooks/catalog
factories, convert scripts/notebooks, or discover non-Python components natively.
Async, instance/class, and variadic APIs require wrappers.

The workbench graph is a preview with binding edits, not free-form drag-to-connect
editing. Data, secrets, non-Python resources, and arbitrary environment managers
remain outside the source bundle. Users review dependency hints and configure
dataset/model paths. Model promotion/retraining policy is not automatic. The
companion is single-user and local; virtual environments are not security sandboxes.

See [the guide](docs/PROJECT_WORKBENCH.md) for executable examples and connecting a
local serving process to a Prefect server on a VM.
