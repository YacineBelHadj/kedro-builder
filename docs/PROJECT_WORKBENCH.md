# Import existing Python projects

The workbench adapts existing Python functions into Kedro workflows. It is independent
of a particular dataset, model library, domain, or lifecycle. Workflows may be named
`training`, `inference`, `adaptation`, `processing`, or something else.

## Start

Requirements: Node 22.12+, npm, Python 3.11+.

```sh
npm ci
npm run dev
```

In another terminal, from the repository root:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r companion/requirements.txt
python -m companion.server
```

Open http://127.0.0.1:5173 and select **Import Python project**. Alternatively,
`npm run build` followed by `python3 -m companion.server` serves both the built
application and API at http://127.0.0.1:8001.

The companion binds to loopback. It is a local, single-user service, not an
authenticated multi-user server. Inspection uses Python's AST without importing or
executing modules. Prepare/run/serve explicitly execute submitted code. Virtual
environments isolate dependencies, not hostile code; use projects you trust.

## Import and configure

For an existing Kedro project, importing the folder detects `pipeline_registry.py`
and opens **Registered pipelines**. The selector includes composed workflows and
aliases, with `__default__` selected initially. The graph preserves namespaced
datasets, node tags, parameter remapping, and bound partial arguments. Choose
**Open selected pipeline in canvas** for the native editor or **Build new workflows**
for the separate function-mapping path described below.

Registry source inspection uses a bounded AST interpreter and Kedro's own graph
operations; project modules and node bodies are not imported/executed. Supported
constructs include local factories, loops/conditionals, comprehensions, `+`, `sum`,
`find_pipelines()`, selections, namespaces, and parameter mappings. Unsupported
dynamic Python requires a runtime snapshot from `tools/inspect_project.py`. It
does not silently replace a failed registry with incomplete module graphs.

1. Select the repository folder. Use source root `src` for src-layout packages,
   an empty root for a flat project, or another relative source directory.
2. The library lists public functions/methods, signatures, docs, and source locations.
   Top-level synchronous functions and static methods with explicit arguments can
   be mapped directly. Instance/class methods, async functions, and variadic APIs
   show an explanation of the required wrapper.
3. Add components or load `builder.yml`. Review dependencies suggested from the
   original `project.dependencies`. Add dataset extras, direct URLs, or dependencies
   managed by tools other than PEP 621 metadata.
4. Map arguments to named datasets or `params:name`; define external inputs in
   `catalog` and defaults in `parameters`. Optional function arguments can remain
   unmapped. Adapters handle positional-only and keyword-only arguments.
5. Inspect the graph and click a function to edit bindings, output, or tags. YAML
   is authoritative; the graph is a derived preview. Steps and connections are
   changed through mappings, not free-form drag-to-connect rewiring.
6. Review generated files and export the ZIP. **Save workspace** preserves the
   source bundle and mapping as a restorable JSON file; drafts also use localStorage.

Python module contents and package-relative paths are preserved. Generated Kedro
adapters reference original functions rather than renaming/reimplementing them.
The generated package name must differ from the original source packages.

Import includes Python modules and root `pyproject.toml` dependency hints. Hidden
folders, virtual environments, node_modules, and test folders are excluded. Data,
credentials, and non-Python package resources are not bundled; provide configured
paths or install resource packages separately. Source import is limited to 2 MB;
server requests are limited to 4 MB.

## Mapping format

Complete examples: [mean model](../examples/mean_model/builder.yml) and
[text processing](../examples/text_processing/builder.yml).

```yaml
version: 1
project:
  name: My workflows
  package_name: generated_workflows
dependencies:
  - scikit-learn>=1.5
  - kedro-datasets[pandas-csvdataset,pickle-pickledataset]>=9,<10
default_workflow: training
parameters:
  model: {random_state: 42}
catalog:
  training_data:
    type: pandas.CSVDataset
    filepath: data/training.csv
  model:
    type: pickle.PickleDataset
    filepath: data/model.pkl
workflows:
  training:
    tags: [training]
    nodes:
      - name: fit
        function: my_package.models:train
        inputs:
          data: training_data
          settings: params:model
        outputs: model
        tags: [estimator]
```

`function` uses `module:callable` notation; static methods use `module:Class.method`.
`inputs` maps argument names to Kedro dataset names. `outputs` accepts a dataset
name, list for tuple/list returns, dictionary mapping returned keys to dataset
names, or null for a side-effect-only function.

Validation covers required/unknown arguments, undiscovered/unsupported callables,
source/package collisions, parameters, external catalog inputs, duplicate producers,
node names, and cycles within each workflow. It does not certify data schemas or
scientific behavior. Runtime exceptions remain visible in job logs.

Every workflow is registered independently. `__default__` selects only the declared
default. Tags include the workflow name plus workflow/node tags. Dataset names remain
exactly as mapped, allowing intentional persistence across separate runs.

## Execute and serve

For **existing registered pipelines**, the registry preview includes **Run … in
Prefect** and **Serve … in Prefect**. After opening a pipeline in the native canvas,
the header's **Run in Prefect** button opens the same controls. Provide the absolute
local project folder and, if necessary, the Python interpreter in that project's
environment. The browser's folder picker cannot reveal its absolute path, so this
field is required. The environment must contain the project's dependencies,
Kedro 1.9, and Prefect 3.

The runner boots the original project and calls its selected registered pipeline
through `KedroSession`, preserving hooks/catalog/configuration. It uses current local
source; browser canvas edits are not applied. Each Kedro node becomes a named/tagged
Prefect task. Serving registers a deployment with a pipeline selector, runtime
parameters, and Kedro environment. It requires a persistent Prefect API URL, set in
the controls or the companion's environment/profile. Logs and Stop remain available
when the dialog is closed and reopened during the same page session; a full page
reload loses the UI job handle. Only one registered job runs per local project.

The following preparation workflow is for **newly generated function mappings**:

**Prepare environment** submits an immutable copy under `.builder-projects/<id>`,
creates a virtual environment, and installs the generated package with dependencies.
The UI polls job status and displays bounded logs. Editing source or mapping requires
preparing that version. **Run** executes the selected pipeline through Prefect with
JSON runtime parameters.

For persistent Prefect orchestration, configure the companion's environment:

```sh
export PREFECT_API_URL=http://YOUR_VM:4200/api
python3 -m companion.server
```

**Serve in Prefect** registers a deployment exposing `stage`, `params`, `model_uri`,
and `env`. Keep its process running. Prefect authentication/profiles are inherited
from the environment; the companion does not provision/authenticate your server.
A direct local run may use Prefect's temporary server.

Execution occurs on the companion machine. A server on a VM can therefore schedule
work executed locally, provided the local listener stays online and reaches its API.
Each node is a named/tagged Prefect task. Execution is sequential with a shared
Kedro catalog, hooks, and intermediate dataset release after the last consumer.

**Stop job** terminates the job and its process group. Only one job may run per
submitted project; each deployment also has a concurrency limit of one. Stopping
a serving job stops its listener; deployment records remain in Prefect. Use one
companion process per workspace.

Exported projects also run independently:

```sh
python -m pip install -e .
kedro run --pipelines=training
python -m generated_workflows.deployment --stage training
python -m generated_workflows.deployment --serve
```

## Models and tracking

Inference/adaptation explicitly load a model through the catalog. In-memory outputs
from previous runs are unavailable. Adaptation is supplied by the user; the builder
does not invent it. Model promotion, retraining policies, and suspended follow-up
runs are project-specific and are not generated automatically.

Optional MLflow configuration:

```yaml
tracking:
  experiment: my_project
  metrics: [evaluation_metrics]
  artifacts: [data/reports]
```

Set `MLFLOW_TRACKING_URI` before starting the companion or exported project. Hooks
record parameters, explicitly named numeric outputs/dictionaries, artifact paths,
and failures. Model storage belongs in the catalog. For registered MLflow models,
configure appropriate `kedro-mlflow` datasets and add that dependency; flavors and
registry promotion are not guessed from Python objects.

## Scope and testing

The fork's existing **Open project** feature remains available for local/GitHub
Kedro pipelines and registry snapshots. Its `tools/inspect_project.py` helper can
inspect a trusted project's registered dynamic pipelines in that project's own
environment. See the main README for that workflow.

The function-mapping generation path does not automatically migrate existing
hooks/catalog factories or turn a native-canvas snapshot, script, or notebook into
a new runnable project. Existing Kedro projects instead run through the local-project
runner, preserving their original runtime. Non-Python programs can be called through
Python wrappers; native multi-language discovery is not included.

```sh
npm run build
npm run lint
npx vitest run --maxWorkers=2
python -m unittest discover -s companion -p 'test_*.py' -v
```

For the real runtime test, prepare a separate environment with `kedro~=1.9.0`,
`kedro-datasets>=9,<10`, `prefect>=3,<4`, and `mlflow>=3,<4`, then:

```sh
KEDRO_TEST_PYTHON=/absolute/path/to/environment/bin/python \
  npx vitest run src/workbench/model.test.ts --maxWorkers=2
```

Without the variable, that optional test is reported as skipped. Other tests still
run. Integration uses a temporary project, local Prefect test server, and temporary
MLflow SQLite database.

With the same Kedro/Prefect test environment, run `python scripts/check_registry_runner.py`
to verify existing-project execution, composed graph tasks, original hooks/config,
deployment parameters, and failure propagation against a temporary project/server.
