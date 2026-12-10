# Host project templates on a VM

The **Templates** tab reads a private snapshot of a Kedro project. Selecting a preset shows the registered node graph and each node's inputs and outputs. A colleague can change run settings and submit the selected stage to Prefect. The returned link shows its status and logs.

## 1. Export the presets from the project

Run the exporter with the Python environment that already imports your Kedro project. The project can live on a different machine from the web server. The export reads the registry and resolved parameters without running a pipeline. Use the same checkout and Kedro environment as the Prefect runner.

```bash
umask 077
/path/to/project/.venv/bin/python /path/to/kedro-builder/server/export_templates.py \
  --project /path/to/project --env local > project.local.json
python3 -m json.tool project.local.json > /dev/null
```

This adapter uses one model workflow definition. It reads presets from `ml_tasks`, discovers registered `train_<task>`, `predict_<task>` and `adapt_<task>` pipelines, and reads dates from `observation_query`. It checks whether the runtime parameter `<task>_target` actually changes a configured target before enabling that input. Each task supplies its own target channels and training and prediction locations. Other project conventions can be mapped in `export_templates.py`.

Copy the JSON file privately to the VM. Keep it outside the website directory. Regenerate it when the registered functions, configuration, or pipeline structure changes.

## 2. Install the API on the VM

These commands assume Amazon Linux, the `ec2-user` account, Python 3.11 or newer, and a clone of this fork at `~/kedro-builder`. Use a Python version supported by your installed Prefect release. From the VM:

```bash
cd ~/kedro-builder
python3.11 -m venv .venv
.venv/bin/python -m pip install -r server/requirements.txt
sudo install -d -m 750 -o ec2-user -g ec2-user /etc/kedro-builder
sudo install -o ec2-user -g ec2-user -m 600 ~/project.local.json /etc/kedro-builder/project.json
sudo touch /etc/kedro-builder/service.env
sudo chmod 600 /etc/kedro-builder/service.env
sudoedit /etc/kedro-builder/service.env
```

Example environment file. Set the UI URL to the address your colleagues use. Set the API URL to a reachable Prefect API. If it uses basic authentication, add its `PREFECT_API_AUTH_STRING` to this file.

```ini
BUILDER_MANIFEST=/etc/kedro-builder/project.json
BUILDER_DEPLOYMENT=run-pipeline/run-pipeline
BUILDER_PREFECT_UI_URL=https://prefect.example.org:8443
PREFECT_API_URL=http://127.0.0.1:4200/api
```

The existing Prefect deployment must accept `model_task`, `stage`, `params`, `model_uris`, and `env`. A process serving the deployment or its worker must be running to execute submitted runs. Training with a new date window requests fresh training. Inference can use the deployment's default models. Adaptation requires an existing registered MLflow version or alias for each target channel.

```bash
sudo install -m 644 server/kedro-builder-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kedro-builder-api
curl --fail http://127.0.0.1:8110/templates
```

If startup fails, inspect `sudo journalctl -u kedro-builder-api -n 40`. Restart the service after updating its snapshot or environment.

## 3. Serve the fork through Nginx

Build the website using Node 22 or newer and the checked-in lockfile. You can build on your laptop and transfer the contents of `dist/` to the VM. Put the files in the static directory that currently serves `/kedro-builder/` (copy assets before replacing `index.html`).

```bash
npm ci
npm run build -- --base=/kedro-builder/
```

In the existing HTTPS server block, add the following sibling to the static Builder location. Apply the same user authentication and network restrictions to both locations. Nginx inherits settings from the enclosing server block, while sibling locations have independent settings. If authentication lives in the static location, repeat its auth directives inside the API location. Access to this endpoint grants permission to submit runs.

```nginx
location ^~ /kedro-builder/api/ {
    # Use the same realm and password file as the Builder page.
    auth_basic "Private Builder";
    auth_basic_user_file /path/to/your/existing/htpasswd;
    proxy_pass http://127.0.0.1:8110/;
    proxy_set_header Host $host;
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

From an authorized browser, open `/kedro-builder/api/templates` to verify that the proxy returns JSON. Open `/kedro-builder/#templates`, select a preset and stage, then select **Run in Prefect**. **Open flow run** takes you to the submitted run. A scheduled run waiting for execution is visible in Prefect.

## Edit a registered pipeline

In **Templates**, choose a preset and stage, then open **Edit pipeline**. Name the derived pipeline. Under **Functions from**, choose a registered pipeline, select one of its function nodes, and click **Add function**. Each instance has its own output datasets. Use the input menus to choose the dataset each function receives, including the output of the added instance. **Save version** validates the connections, rejects cycles and shows the resulting graph. **Run in Prefect** submits the selected version. Reopen it with **Edit pipeline** to save another revision.

The VM stores shared versions in SQLite at `~/.local/share/kedro-builder/variants.sqlite3` under the API service account. Set `BUILDER_VARIANTS_DB` to choose another writable persistent path. Keep this database when upgrading or backing up the VM. Colleagues can reload the page to see newly saved versions. Each submitted flow run carries its own copy of the saved wiring.

Existing snapshots expose nodes from the model stages. Regenerating the snapshot with the new exporter also exposes nodes from other named pipelines in the project registry. To make a new Python callable available, register it in a Kedro node and refresh the snapshot.

### Start the runner for edited versions

On the machine that already runs the **private Kedro project**, obtain a checkout of this Builder fork. Use the project's Python environment and its usual Prefect, MLflow and data access settings. For a self-hosted Prefect server, set `PREFECT_API_URL` to its API address and configure any required credentials there.

```bash
export BUILDER_PROJECT_PATH=/absolute/path/to/your/private-kedro-project
cd /absolute/path/to/kedro-builder/server
"$BUILDER_PROJECT_PATH/.venv/bin/python" serve_graphs.py
```

This process registers and serves the Prefect deployment `run-builder-pipeline/run-builder-pipeline`. Keep it running alongside the deployment for original presets. The adapter loads the project's registered nodes and its `<project_package>.deployment.PrefectRunner`. It validates the saved graph against the runner checkout, binds the chosen datasets, and starts a Kedro session that sees the revised pipeline. The default configuration uses the `local` Kedro environment. Set `BUILDER_KEDRO_ENV` on the runner if the snapshot uses another environment. Dataset compatibility remains part of the function's contract, so connect an output with the data shape the next node expects.

### Upgrade an existing installation

1. Update the Builder fork on the VM and on the machine serving the private Kedro project with `git pull --ff-only origin main`.
2. Build or copy the new `dist/` into the existing Nginx Builder directory as described above.
3. Restart the Builder API. For systemd use `sudo systemctl restart kedro-builder-api`. For a foreground Uvicorn process press Ctrl+C in its terminal and rerun its original launch command in that shell.
4. Start the graph runner on the private project machine with the commands above. Open the Templates page and refresh it.
