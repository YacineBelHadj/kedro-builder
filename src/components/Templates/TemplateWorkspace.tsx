import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { templateApi } from './api';
import type { PipelineGraph, Preset, Stage, Variant } from './api';
import { TemplateGraph } from './TemplateGraph';
import { VariantEditor } from './VariantEditor';
import { RunForm } from './RunForm';
import './Templates.scss';

const stageLabels: Record<Stage, string> = {
  training: 'Training', inference: 'Inference', adaptation: 'Adaptation',
};

export function TemplateWorkspace() {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [library, setLibrary] = useState<PipelineGraph[]>([]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [versionId, setVersionId] = useState('');
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState(false);
  const [task, setTask] = useState('');
  const [stage, setStage] = useState<Stage>('training');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const preset = presets.find(item => item.task === task);

  const versions = variants.filter(v => v.task === task && v.stage === stage);
  const selected = versions.find(v => v.id === versionId);
  const graph = selected?.graph ?? preset?.stages[stage];

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    templateApi<{presets: Preset[]; variants?: Variant[]; library?: PipelineGraph[]}>('templates', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        if (!result.presets?.length) throw new Error('No registered presets are available.');
        setPresets(result.presets);
        setLibrary([...result.presets.flatMap(p => Object.values(p.stages)), ...(result.library ?? [])]);
        setVariants(result.variants ?? []);
        setCanEdit(Array.isArray(result.variants));
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load templates.');
      });
    return () => controller.abort();
  }, [attempt]);

  function selectPreset(item: Preset) {
    setTask(item.task);
    setVersionId('');
    setEditing(false);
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
              <button key={item.task} aria-pressed={item.task === task} disabled={editing} onClick={() => selectPreset(item)}>
                {item.task.toUpperCase()}
              </button>
            ))}
          </div>
          {preset && <>
            <label>Stage<select value={stage} disabled={editing} onChange={event => { setStage(event.target.value as Stage); setVersionId(''); }}>
              {(Object.keys(preset.stages) as Stage[]).map(name => (
                <option key={name} value={name}>{stageLabels[name]}</option>
              ))}
            </select></label>
            <label>Pipeline version<select value={versionId} disabled={editing} onChange={e => setVersionId(e.target.value)}>
              <option value="">Registered pipeline</option>
              {versions.map(v => <option value={v.id} key={v.id}>{v.name} · v{v.version}</option>)}
            </select></label>
            {!editing && <>
              <button className="app__header-button" disabled={!canEdit} onClick={() => setEditing(true)}>Edit pipeline</button>
              {!canEdit && <small>Update the Builder API to enable pipeline editing.</small>}
              <RunForm key={[task, stage, versionId].join('/')} preset={preset} stage={stage} variantId={selected?.id} />
            </>}
          </>}
        </aside>
        {preset && editing ? <VariantEditor library={library} preset={preset} stage={stage} initial={selected}
          onCancel={() => setEditing(false)} onSave={v => {
            setVariants(all => [v, ...all.filter(other => other.id !== v.id)]);
            setVersionId(v.id);
            setEditing(false);
          }} /> : graph ? <TemplateGraph key={[task, stage, versionId].join('/')} graph={graph} />
          : <p className="templates__empty">Choose a preset to see its Kedro pipeline and run settings.</p>}
      </main>
    </div>
  );
}
