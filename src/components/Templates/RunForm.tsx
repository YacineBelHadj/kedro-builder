import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { templateApi } from './api';
import type { Preset, Receipt, Stage } from './api';

export function RunForm({ preset, stage, variantId }: {preset: Preset; stage: Stage; variantId?: string}) {
  const channel = preset.editable_target;
  const defaultTarget = channel ? preset.targets[channel] : '';
  const defaults = stage === 'inference' ? preset.predict_locations : preset.train_locations;
  const defaultLocations = Array.isArray(defaults) ? defaults.join(', ') : defaults;
  const [target, setTarget] = useState(defaultTarget);
  const [locations, setLocations] = useState(defaultLocations);
  const [start, setStart] = useState(preset.start_timestamp);
  const [end, setEnd] = useState(preset.end_timestamp);
  const [models, setModels] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState('');
  const requestId = useRef<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || receipt) return;
    setError('');
    setPending(true);
    try {
      requestId.current ??= crypto.randomUUID();
      const names = locations.split(',').map(value => value.trim()).filter(Boolean);
      const result = await templateApi<Receipt>('runs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request_id: requestId.current, task: preset.task, stage, variant_id: variantId,
          target: target === defaultTarget ? null : target.trim(),
          locations: locations === defaultLocations ? null : locations.trim() === 'all' ? 'all' : names,
          start_timestamp: start, end_timestamp: end,
          model_uris: Object.fromEntries(Object.entries(models).filter(([, value]) => value.trim())
            .map(([key, value]) => [key, value.trim()])),
        }),
      });
      setReceipt(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Submission failed.');
    } finally {
      setPending(false);
    }
  }
  if (receipt) return (
    <div className="template-receipt" role="status">
      <strong>Submitted to Prefect</strong>
      <a href={receipt.url} target="_blank" rel="noreferrer">Open flow run ↗</a>
      <button onClick={() => { requestId.current = null; setReceipt(undefined); }}>Configure another run</button>
    </div>
  );
  return (
    <form className="template-form" onSubmit={submit}>
      <fieldset disabled={pending}>
        <legend>Run settings</legend>
        {Object.entries(preset.targets).map(([name, value]) => (
          <label key={name}>Target · {name}
            <input value={name === channel ? target : value} readOnly={name !== channel}
              onChange={event => setTarget(event.target.value)} required />
          </label>
        ))}
        <label>Locations<input value={locations} onChange={event => setLocations(event.target.value)}
          required aria-describedby="locations-hint" /></label>
        <small id="locations-hint">Separate names with commas, or enter all.</small>
        <label>Start time<input value={start} onChange={event => setStart(event.target.value)} required /></label>
        <label>End time<input value={end} onChange={event => setEnd(event.target.value)} required /></label>
        {stage !== 'training' && Object.keys(preset.targets).map(name => (
          <label key={name}>Model URI · {name}{stage === 'inference' && ' (optional)'}
            <input value={models[name] ?? ''} required={stage === 'adaptation'}
              placeholder="models:/forecast@champion"
              onChange={event => setModels(previous => ({ ...previous, [name]: event.target.value }))} />
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <button className="app__header-button app__header-button--primary" type="submit">
          {pending ? 'Submitting…' : 'Run in Prefect'}
        </button>
      </fieldset>
    </form>
  );
}
