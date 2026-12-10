import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { templateApi } from './api';
import type { Preset, Stage } from './api';
import { TemplateGraph } from './TemplateGraph';
import { RunForm } from './RunForm';
import './Templates.scss';

const stageLabels: Record<Stage, string> = {
  training: 'Training', inference: 'Inference', adaptation: 'Adaptation',
};

export function TemplateWorkspace() {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [task, setTask] = useState('');
  const [stage, setStage] = useState<Stage>('training');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const preset = presets.find(item => item.task === task);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    templateApi<{presets: Preset[]}>('templates', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        if (!result.presets?.length) throw new Error('No registered presets are available.');
        setPresets(result.presets);
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load templates.');
      });
    return () => controller.abort();
  }, [attempt]);

  function selectPreset(item: Preset) {
    setTask(item.task);
    if (!item.stages[stage]) setStage((Object.keys(item.stages) as Stage[])[0]);
  }

  return (
    <div className="app templates">
      <header className="templates__header">
        <a href="#" className="templates__back"><ArrowLeft size={16}/> Builder</a>
        <h1>Project templates</h1>
      </header>
      <main className="templates__body">
        <aside className="templates__sidebar" aria-label="Run configuration">
          <h2>Presets</h2>
          {error ? <div role="alert"><p>{error}</p><button onClick={() => setAttempt(n => n + 1)}>Retry</button></div>
            : !presets.length && <p role="status">Loading presets…</p>}
          <div className="templates__list">
            {presets.map(item => (
              <button key={item.task} aria-pressed={item.task === task} onClick={() => selectPreset(item)}>
                {item.task.toUpperCase()}
              </button>
            ))}
          </div>
          {preset && <>
            <label>Stage<select value={stage} onChange={event => setStage(event.target.value as Stage)}>
              {(Object.keys(preset.stages) as Stage[]).map(name => (
                <option key={name} value={name}>{stageLabels[name]}</option>
              ))}
            </select></label>
            <RunForm key={task + '/' + stage} preset={preset} stage={stage} />
          </>}
        </aside>
        {preset?.stages[stage] ? <TemplateGraph key={task + '/' + stage} graph={preset.stages[stage]} />
          : <p className="templates__empty">Choose a preset to see its Kedro pipeline and run settings.</p>}
      </main>
    </div>
  );
}
