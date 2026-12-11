import type { RegistryRunner } from './useRegistryRun';

export function RegistryRunControls({ runner, packageName, pipelineName }: { runner: RegistryRunner; packageName: string; pipelineName: string }) {
  const running = runner.job?.status === 'running';
  const disabled = !runner.projectPath.trim() || runner.busy || running;
  return <section className="workbench__registered-run">
    <h3>Run registered pipeline</h3>
    <p>Uses your existing local project, including its catalog, parameters, hooks, and installed dependencies. Canvas edits are not included in this run.</p>
    <label>Local project folder<input value={runner.projectPath} onChange={event => runner.setProjectPath(event.target.value)} placeholder="/absolute/path/to/your/project" disabled={running}/></label>
    <details><summary>Python environment and Prefect server</summary>
      <label>Python interpreter<input value={runner.pythonPath} onChange={event => runner.setPythonPath(event.target.value)} placeholder="Defaults to the project's .venv/bin/python" disabled={running}/></label>
      <label>Prefect API URL<input value={runner.apiUrl} onChange={event => runner.setApiUrl(event.target.value)} placeholder="http://YOUR_SERVER:4200/api" disabled={running}/></label>
      <label>Kedro environment<input value={runner.env} onChange={event => runner.setEnv(event.target.value)} disabled={running}/></label>
      <label>Runtime parameters (JSON)<textarea value={runner.params} onChange={event => runner.setParams(event.target.value)} disabled={running}/></label>
    </details>
    <div className="workbench__run-actions">
      <button disabled={disabled} onClick={() => void runner.submit('run', packageName, pipelineName)}>Run {pipelineName} in Prefect</button>
      <button disabled={disabled} onClick={() => void runner.submit('serve', packageName, pipelineName)}>Serve {pipelineName} in Prefect</button>
    </div>
    <p>Run starts now. Serve registers a deployment for runs and schedules in Prefect; keep its process running.</p>
    {runner.error && <p role="alert" className="workbench__error">{runner.error}</p>}
    {runner.job && <div className="workbench__job"><strong>{runner.job.pipeline_name}: {runner.job.action} {runner.job.status}</strong>
      {running && <button onClick={() => void runner.stop()}>Stop registered job</button>}
      <pre aria-label="Registered execution log">{runner.job.log || 'Starting…'}</pre>
    </div>}
  </section>;
}
