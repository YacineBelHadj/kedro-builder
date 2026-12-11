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
| Existing registries | Resolves supported `register_pipelines()` factories, composition, aliases, `find_pipelines()`, loops, selections, namespaces, parameter remapping, and tags with Kedro's graph operations. Both import paths show registry entries. |
| Registry preview | Defaults to `__default__`, switches between composed graphs, displays node source/bound arguments, opens the selected graph in the native canvas, and exports a registry snapshot. |
| Components | Library populated from imported public functions/methods, with source inspection and explicit workflow assignment. No wind, DEM, or CatBoost assumptions. |
| Mapping | Versioned YAML schema for functions, arguments, datasets, parameters, dependencies, workflows, default workflow, tags, and optional tracking. |
| Validation | Required/unknown arguments, missing parameters and external inputs, cycles, duplicate outputs, unsupported callables, invalid names, and package collisions. |
| Graph | Workflow selection, function/dataset graph, and editable bindings/output/tags. YAML remains authoritative. |
| Generation | Preserved Python modules plus adapters, independent registered pipelines, catalog/parameters, package metadata, and Prefect entry point. |
| Export | Generated-file preview, project ZIP, mapping download, workspace backup/restore, and browser draft storage. |
| Execution | Local Python companion: immutable submissions, environment preparation, run/serve jobs, bounded logs, cancellation, and per-project concurrency control. |
| Prefect | Stage/runtime settings and one named/tagged task per Kedro node, preserving catalog operations and hooks. |
| Existing-project runs | Main-canvas **Run in Prefect** button and registry Run/Serve controls execute a selected entry from the original local project using its own Python environment. Original hooks/catalog/config are preserved. |
| MLflow | Optional hooks for parameters, declared metrics/artifacts, and failure status; explicit model serialization through the catalog. |
| Examples | A training/inference/adaptation model and an unrelated text-processing project. |
| Documentation | Setup, mapping, execution, deployment, testing, and supported-scope guide. |

The existing visual editor and project importer remain available. The workbench
uses the existing React/TypeScript, React Flow, and YAML dependencies.
Basic function inspection uses Python's standard library. Registry resolution also
requires Kedro 1.9 (`companion/requirements.txt`). Exported projects declare their
own runtime dependencies; existing-project runs use the supplied project environment.

## Verification

- Production TypeScript/Vite build and ESLint checks.
- **391 passing JavaScript/TypeScript tests**, including the optional real-runtime
  test with `KEDRO_TEST_PYTHON` configured.
- **15 passing Python tests**: inspection without execution, package paths,
  unsupported signatures, limits/traversal, submission, failures, concurrency,
  cancellation, registry compositions compared with a real Kedro factory, aliases,
  standard autodiscovery, recursion limits, and project/environment validation.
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
- Source resolution of that project's registry produces **7 entries**:
  `prepare_observations` (8 nodes), `ml` (1), `training` (14), `inference` (7),
  `adaptation` (14), `dem` (35), and `__default__` (the 14-node training graph).
- Existing-project integration check: a merged pipeline ran through the companion
  using original catalog/parameters/hooks and runtime overrides, produced the
  expected persisted value, exposed named/tagged Prefect tasks and a deployment
  pipeline enum, and propagated an intentional failure. Fixture source/config
  remained unchanged with telemetry disabled for the test.
- Browser verification of the resolved registry snapshot: all seven entries in the
  selector, 14-node training and 35-node combined graphs, main-header **Run in Prefect**,
  and visible per-pipeline Run/Serve controls. Direct folder-picker automation stalled;
  the registry was inspected from the local clone and then loaded as a snapshot.

## Boundaries

The source registry resolver handles a supported declarative subset, not arbitrary
Python. Unsupported dynamic code requires a runtime snapshot from the original
project environment. Source inspection does not run node implementations or import
project modules. Existing-project runs do import and execute that project's actual
registry in its own environment, through KedroSession and Prefect.

Function/YAML generation does not automatically migrate existing hooks/catalog
factories, convert scripts/notebooks, or discover non-Python components natively.
Async, instance/class, and variadic APIs require wrappers in that generation path.

The workbench graph is a preview with binding edits, not free-form drag-to-connect
editing. Data, secrets, non-Python resources, and arbitrary environment managers
remain outside the source bundle. Users review dependency hints and configure
dataset/model paths. Model promotion/retraining policy is not automatic. The
companion is single-user and local; virtual environments are not security sandboxes.
Existing-project runs require its absolute local folder and installed dependencies;
browser canvas edits are not applied to that project. Serving requires a persistent
Prefect API and a running local listener. A full browser reload loses UI job handles.

See [the guide](docs/PROJECT_WORKBENCH.md) for executable examples and connecting a
local serving process to a Prefect server on a VM.
