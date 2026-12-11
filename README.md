# Kedro Builder

This fork adds a **Python project workbench** for importing existing code, mapping
functions through YAML, generating independent Kedro workflows, and running them
with Prefect. See [the workbench guide](docs/PROJECT_WORKBENCH.md) and
[the adaptation report](ADAPTATION_REPORT.md).

> A visual drag-and-drop pipeline builder for [Kedro](https://github.com/kedro-org/kedro) projects.

## Overview

Kedro Builder lets data teams design Kedro pipelines without touching YAML or Python boilerplate. Build pipelines visually, configure nodes and datasets through guided forms, validate the graph, preview the generated project structure, and export a production-ready Kedro project in seconds.

The native visual editor and existing-project importer run in the browser. The new
Python workbench uses an optional local companion for AST discovery and execution.

## Open an existing project

Select **Open project** in the header. Choose a source, select the pipeline, and click **Open pipeline**. Select a function on the canvas to read or edit its Python in the right-hand panel. The URL fragment `#open` opens the picker directly, including on a first visit.

| Source | What to select |
| --- | --- |
| Local folder | The folder containing the Kedro project's `pyproject.toml`. |
| GitHub repository | An `owner/repo` or repository URL. You can specify a revision and a subfolder. For a private repository, use a local clone or a fine-grained token with Contents read access. |
| Registry file | A snapshot created in the project's Python environment. It lists the pipelines Kedro actually registered, including aliases and generated variants. |

Folder and GitHub imports read standard `create_pipeline()` modules with a literal list of nodes and project-defined Python functions. For example, try `mahurtado/spaceflights` and select `data_engineering`. The browser reads the Python as text. It loads the base catalog's supported dataset types and paths. A GitHub import pins its reads to a single revision. A local import stays in the browser.

### Projects with pipeline factories or namespaces

From your trusted project directory, use its existing environment and the helper from this fork.

```bash
.venv/bin/python /path/to/kedro-builder/tools/inspect_project.py --output builder.kedro.json
```

The helper imports the project's pipeline registry and reads the functions behind the nodes. Pipeline computation and data loading are unnecessary. Open the resulting file with **Registry file**, or keep it beside `pyproject.toml` for folder import. GitHub import also recognises this filename at the selected project root. Regenerate it when the source changes. The file contains your function source, so give it the same visibility as the code.

Builder saves edits to the active canvas in this browser. Opening another pipeline replaces that canvas. **Validate & Export** generates a new Kedro scaffold. An imported graph can reference project-specific helpers, bound arguments, parameters, custom datasets, configuration and dependencies that need the original project to execute. The importer displays parameter references as graph inputs and represents unsupported catalog types with the native memory dataset shape.

## Features

- **Drag-and-drop canvas** — Powered by ReactFlow with custom Kedro node and dataset components, bulk selection, copy/paste, and live connection validation.
- **Rich configuration forms** — Snake_case enforcement, optional node function code, dataset type presets (75+ types), and a filepath builder that understands Kedro data layers.
- **Guided onboarding** — Five-step tutorial, contextual walkthrough overlays, and empty-state guidance for first-time users.
- **Auto-save** — Persists the active project, onboarding progress, and theme (light/dark) to localStorage with graceful degradation and quota handling.
- **Validation-first export** — Checks for circular dependencies, duplicate/invalid names, orphaned components, and missing configuration before allowing code preview or export.
- **One-click code generation** — Builds a complete Kedro project (`pyproject.toml`, `conf/`, pipeline package, data directories) and downloads it as a ZIP. A built-in code viewer previews every file before export.
- **Error resilience** — React Error Boundaries around critical sections and comprehensive input validation for Python identifiers.

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) 22.12 or newer
- npm 10 or newer

### Install and run

```bash
git clone -b codex/project-import-workflows https://github.com/YacineBelHadj/kedro-builder.git
cd kedro-builder
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in your browser.

To use **Import Python project**, also start the companion in another terminal
(Python 3.11+):

```sh
python3 -m companion.server
```

For a single-process local installation, run `npm run build`, then
`python3 -m companion.server` and open http://127.0.0.1:8001.

## Usage

1. **Create a project** — The setup modal enforces a valid Kedro-friendly name and optional description.
2. **Drag components** from the palette onto the canvas — function nodes and datasets.
3. **Configure each component** via the right-hand panel; forms validate naming rules, dataset paths, and optional Python functions.
4. **Connect components** — connections are validated on the fly (bipartite graph: nodes connect only to datasets, never directly to each other).
5. **Review validation** — open the validation panel or click View Code; blocking errors must be resolved before export.
6. **Export** — launch the export wizard to confirm metadata, review warnings, and download the generated Kedro project ZIP.

## Tech Stack

| Category | Technology |
|----------|-----------|
| UI | React 19, TypeScript 5 (strict), Vite 5 |
| State | Redux Toolkit (8 normalized slices) |
| Canvas | @xyflow/react (ReactFlow) |
| Forms | react-hook-form, Zod |
| Styling | SCSS with BEM conventions, Radix UI primitives |
| Code gen | JSZip, TypeScript string templates |
| Testing | Vitest, React Testing Library (375 tests, 47 test files) |

## Project Structure

```
src/
├── components/        # React components (Canvas, ConfigPanel, ExportWizard, CodeViewer, UI primitives)
├── features/          # Redux slices (project, nodes, datasets, connections, onboarding, ui, validation, theme, canvas)
├── validation/        # Pipeline validation engine (8 pluggable validators, Strategy pattern)
├── domain/            # Framework-agnostic business logic (ID generation, graph operations)
├── infrastructure/    # External integrations (export generators, localStorage, telemetry)
├── hooks/             # Custom React hooks
├── store/             # Redux store configuration and middleware
├── types/             # TypeScript definitions including branded ID types
├── utils/             # Input validation and utility functions
├── constants/         # Application constants
└── styles/            # Global SCSS styles and theme variables
```

## Development

```bash
npm run dev            # Start dev server with HMR
npm run build          # Production build (tsc -b + Vite)
npm run lint           # ESLint
npm run test           # Run tests (Vitest)
npm run test:ui        # Vitest UI runner
npm run test:coverage  # Coverage report
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup instructions, code standards, and PR guidelines.

## Architecture

See [PROJECT_ARCHITECTURE.md](./PROJECT_ARCHITECTURE.md) for detailed architecture documentation, data flow diagrams, and implementation patterns.

## License

This fork extends the upstream [Kedro Builder](https://github.com/kedro-org/kedro-builder). See the repository for license details.
