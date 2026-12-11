import { useEffect, useState } from 'react';
import { api, type Job } from './api';

export function useRegistryRun() {
  const [projectPath, setProjectPath] = useState('');
  const [pythonPath, setPythonPath] = useState('');
  const [apiUrl, setApiUrl] = useState('');
  const [env, setEnv] = useState('local');
  const [params, setParams] = useState('{}');
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (job?.status !== 'running') return;
    let active = true;
    const timer = setInterval(() => {
      api<Job>(`jobs/${job.id}`).then(result => { if (active) setJob(result); })
        .catch(cause => { if (active) { setError(String(cause)); setJob(undefined); } });
    }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [job?.id, job?.status]);
  async function submit(action: 'run' | 'serve', packageName: string, pipelineName: string) {
    setError(''); setBusy(true);
    try {
      const parsed = JSON.parse(params);
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Runtime parameters must be a JSON object.');
      setJob(await api<Job>('registered-jobs', 'POST', { project_path: projectPath, python_path: pythonPath,
        package_name: packageName, pipeline_name: pipelineName, action, params: parsed, env, api_url: apiUrl }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  async function stop() {
    if (!job) return;
    try { setJob(await api<Job>(`jobs/${job.id}`, 'DELETE')); }
    catch (cause) { setError(String(cause)); }
  }
  return { projectPath, setProjectPath, pythonPath, setPythonPath, apiUrl, setApiUrl, env, setEnv, params, setParams, job, error, busy, submit, stop };
}
export type RegistryRunner = ReturnType<typeof useRegistryRun>;
