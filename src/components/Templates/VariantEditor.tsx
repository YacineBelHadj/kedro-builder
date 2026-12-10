import { useRef, useState } from 'react';
import { templateApi } from './api';
import type { GraphEdits, PipelineGraph, Preset, Stage, Variant } from './api';

const isParameter = (name: string) => name === 'parameters' || name.startsWith('params:');

interface Props {
  library: PipelineGraph[]; preset: Preset; stage: Stage; initial?: Variant;
  onSave: (variant: Variant) => void; onCancel: () => void;
}

export function VariantEditor({ library, preset, stage, initial, onSave, onCancel }: Props) {
  const base = preset.stages[stage]!;
  const [name, setName] = useState(initial?.name ?? base.name + ' edited');
  const [edits, setEdits] = useState<GraphEdits>(initial?.edits ?? {additions: [], connections: {}});
  const [source, setSource] = useState(base.name);
  const functions = library.find(graph => graph.name === source)!.layers.flat().filter(node => node.outputs.length > 0);
  const [selected, setSelected] = useState('');
  const chosen = functions.find(node => node.name === selected) ?? functions[0];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const lastSave = useRef({ payload: '', id: '' });
  const baseNodes = base.layers.flat();
  const outputLabels = new Map<string, string>();
  const addedNodes = edits.additions.map(entry => {
    const node = library.find(graph => graph.name === entry.pipeline)?.layers.flat().find(n => n.name === entry.node);
    return {name: entry.id, label: entry.node, inputs: node?.inputs ?? [],
      outputs: (node?.outputs ?? []).map((output, i) => {
        const key = 'builder_' + entry.id + '_' + i;
        outputLabels.set(key, entry.node + ' (' + entry.id + ') → ' + output);
        return key;
      })};
  });
  const instances = [...baseNodes.map(n => ({...n, label: n.name})), ...addedNodes];
  const produced = new Set(baseNodes.flatMap(node => node.outputs));
  const external = baseNodes.flatMap(n => n.inputs).filter(v => !produced.has(v) && !isParameter(v));

  function addNode() {
    if (!chosen) return;
    let i = 1;
    while (instances.some(node => node.name === 'added_' + i)) i++;
    setEdits({...edits, additions: [...edits.additions, {id: 'added_' + i, pipeline: source, node: chosen.name}]});
  }

  function connect(key: string, input: string, value: string) {
    const wires = {...edits.connections[key]};
    if (value === input) delete wires[input];
    else wires[input] = value;
    setEdits({...edits, connections: {...edits.connections, [key]: wires}});
  }

  function remove(key: string) {
    const removed = new Set(addedNodes.find(n => n.name === key)?.outputs);
    const connections = Object.fromEntries(Object.entries(edits.connections).filter(([id]) => id !== key)
      .map(([id, wires]) => [id, Object.fromEntries(Object.entries(wires).filter(([, to]) => !removed.has(to)))]));
    setEdits({ additions: edits.additions.filter(n => n.id !== key), connections });
  }

  async function save() {
    setPending(true);
    setError('');
    try {
      const body = {task: preset.task, stage, name, edits};
      const payload = JSON.stringify(body);
      if (payload !== lastSave.current.payload) lastSave.current = {payload, id: crypto.randomUUID()};
      const version = await templateApi<Variant>('variants', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...body, id: lastSave.current.id})});
      onSave(version);
    } catch (e) { setError(e instanceof Error ? e.message : 'Save failed.'); }
    finally { setPending(false); }
  }

  return <section className="variant-editor" aria-label="Edit pipeline">
    <h2>Edit pipeline</h2>
    <fieldset disabled={pending}>
      <label>Pipeline name<input value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="variant-editor__add">
        <label>Functions from<select value={source} onChange={e => { setSource(e.target.value); setSelected(''); }}>
          {library.map(g => <option key={g.name}>{g.name}</option>)}
        </select></label>
        <label>Registered function<select value={chosen?.name ?? ''} onChange={e => setSelected(e.target.value)}>
          {functions.map(node => <option key={node.name}>{node.name}</option>)}
        </select></label>
        <button disabled={!chosen} onClick={addNode}>Add function</button>
      </div>
      <p>For each input, select the dataset that should feed it.</p>
      {instances.map(n => {
        const choices = [...new Set([...external, ...instances.filter(other => other.name !== n.name).flatMap(other => other.outputs)])];
        return <article key={n.name}>
          <h3>{n.label} {n.label !== n.name && <small>({n.name})</small>}</h3>
          {[...new Set(n.inputs)].filter(input => !isParameter(input)).map(input => {
            const value = edits.connections[n.name]?.[input] ?? input;
            return <label key={input}>{input}<select aria-label={n.name + ' input ' + input}
              value={choices.includes(value) ? value : ''} onChange={e => connect(n.name, input, e.target.value)}>
              <option value="" disabled>Choose a dataset</option>
              {choices.map(dataset => <option key={dataset} value={dataset}>{outputLabels.get(dataset) ?? dataset}</option>)}
            </select></label>;
          })}
          <small>Outputs · {n.outputs.map(output => outputLabels.get(output) ?? output).join(', ') || 'None'}</small>
          {edits.additions.some(a => a.id === n.name) && <button onClick={() => remove(n.name)}>Remove function</button>}
        </article>;
      })}
      {error && <p role="alert">{error}</p>}
      <div className="variant-editor__actions">
        <button onClick={save} disabled={!name.trim()}>Save version</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </section>;
}
