import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { parseDocument, stringify } from 'yaml';
import JSZip from 'jszip';
import { BundleSchema, addComponent, emptyManifest, parseManifest, validateManifest, type Manifest, type SourceBundle, type WorkflowNode } from './model';
import { generateProject } from './generate';
import { WorkflowGraph } from './WorkflowGraph';
import { RegistryPreview } from './RegistryPreview';
import type { ProjectSource, SourcePipeline } from '../infrastructure/openProject/model';
import { api, type Job } from './api';
import { useRegistryRun } from './useRegistryRun';
import modelSource from '../../examples/mean_model/model.py?raw';
import modelMapping from '../../examples/mean_model/builder.yml?raw';
import textSource from '../../examples/text_processing/text_tools.py?raw';
import textMapping from '../../examples/text_processing/builder.yml?raw';
import './ProjectWorkbench.scss';

const STORAGE = 'kedro-builder-workbench-v1';
const EMPTY: SourceBundle = { files: {}, components: [], dependencies: [], diagnostics: [] };
interface Prepared { id: string; fingerprint: string; ready: boolean }

function savedWorkspace(): { bundle: SourceBundle; yaml: string; stage: string } {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE) || 'null');
    if (data && typeof data.yaml === 'string') return { bundle: BundleSchema.parse(data.bundle), yaml: data.yaml, stage: typeof data.stage === 'string' ? data.stage : 'training' };
  } catch { /* An invalid draft must not prevent the editor from opening. */ }
  return { bundle: EMPTY, yaml: emptyManifest(), stage: 'training' };
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ProjectWorkbench({ onClose, open = true, onOpenRegistry }: { onClose: () => void; open?: boolean; onOpenRegistry?: (project: ProjectSource, pipeline: SourcePipeline) => void }) {
  const [initial] = useState(savedWorkspace);
  const registryRunner = useRegistryRun();
  const [bundle, setBundle] = useState(initial.bundle);
  const [registryVisible, setRegistryVisible] = useState(Boolean(initial.bundle.registry || initial.bundle.registry_error));
  const [yaml, setYaml] = useState(initial.yaml);
  const [stage, setStage] = useState(initial.stage);
  const [sourceRoot, setSourceRoot] = useState('src');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [newStage, setNewStage] = useState('');
  const [tab, setTab] = useState<'mapping' | 'graph' | 'files'>('mapping');
  const [file, setFile] = useState('builder.yml');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Prepared>();
  const [job, setJob] = useState<Job>();
  const [overrides, setOverrides] = useState('{}');
  const directory = useRef<HTMLInputElement>(null);

  const checked = useMemo(() => {
    try { const manifest = parseManifest(yaml); return { manifest, errors: validateManifest(manifest, bundle) }; }
    catch (cause) { return { manifest: undefined, errors: [cause instanceof Error ? cause.message : String(cause)] }; }
  }, [yaml, bundle]);
  const stages = useMemo(() => {
    try { return Object.keys(parseDocument(yaml).toJS({ maxAliasCount: 0 })?.workflows ?? {}); } catch { return []; }
  }, [yaml]);
  const selectedStage = stages.includes(stage) ? stage : stages[0] || '';
  const generated = useMemo(() => {
    if (!checked.manifest || checked.errors.length) return undefined;
    try { return { files: generateProject(checked.manifest, bundle), error: '' }; }
    catch (cause) { return { files: undefined, error: String(cause) }; }
  }, [checked, bundle]);
  const files = generated?.files;
  const fingerprint = useMemo(() => files ? JSON.stringify(files) : '', [files]);
  const ready = prepared?.ready && prepared.fingerprint === fingerprint;
  const running = job?.status === 'running';
  const workflow = checked.manifest?.workflows[selectedStage];
  const selectedNode = workflow?.nodes.find(node => node.name === selected);

  useEffect(() => { directory.current?.setAttribute('webkitdirectory', ''); }, [open]);
  useEffect(() => {
    const timer = setTimeout(() => {
      try { localStorage.setItem(STORAGE, JSON.stringify({ bundle, yaml, stage })); }
      catch { setError('Browser storage is full. Download the workspace to keep this draft.'); }
    }, 500);
    return () => clearTimeout(timer);
  }, [bundle, yaml, stage]);
  useEffect(() => {
    if (!job || job.status !== 'running') return;
    let active = true;
    const timer = setInterval(() => {
      api<Job>(`jobs/${job.id}`).then(result => {
        if (!active) return;
        setJob(result);
        if (result.action === 'prepare' && result.status === 'completed') setPrepared(current => current ? { ...current, ready: true } : current);
      }).catch(cause => { if (active) setError(String(cause)); });
    }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [job?.id, job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function attempt(action: () => Promise<void> | void) {
    setError(''); setBusy(true);
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }

  async function inspect(filesToRead: Record<string, string>, root: string, mapping?: string) {
    const result = BundleSchema.parse(await api('inspect', 'POST', { files: filesToRead, source_root: root }));
    setBundle(result); setYaml(mapping || emptyManifest(result.dependencies)); setStage('training'); setSelected(''); setTab('mapping'); setPrepared(undefined);
    setRegistryVisible(Boolean(result.registry || result.registry_error));
  }

  async function importDirectory(list: FileList | null) {
    if (!list) return;
    const selectedFiles = Array.from(list).filter(item => {
      const path = item.webkitRelativePath || item.name;
      return !path.split('/').some(part => part.startsWith('.') || ['node_modules', 'venv', '__pycache__', 'tests'].includes(part)) && (path.endsWith('.py') || item.name === 'pyproject.toml');
    });
    if (selectedFiles.reduce((sum, item) => sum + item.size, 0) > 2_000_000) throw new Error('Select a smaller source folder: the source limit is 2 MB.');
    const content = Object.fromEntries(await Promise.all(selectedFiles.map(async item => [(item.webkitRelativePath || item.name).split('/').slice(item.webkitRelativePath ? 1 : 0).join('/'), await item.text()])));
    await inspect(content, sourceRoot);
  }

  function changeNode(changes: Partial<WorkflowNode>) {
    if (!checked.manifest || !selectedNode) return;
    const updated: Manifest = { ...checked.manifest, workflows: { ...checked.manifest.workflows, [selectedStage]: { ...workflow!, nodes: workflow!.nodes.map(node => node.name === selected ? { ...node, ...changes } : node) } } };
    setYaml(stringify(updated));
  }

  function addWorkflow() {
    if (!/^[a-z][a-z0-9_]*$/.test(newStage)) throw new Error('Use a lowercase workflow name with underscores.');
    const document = parseDocument(yaml);
    const data = document.toJS({ maxAliasCount: 0 });
    if (data.workflows[newStage]) throw new Error('That workflow already exists.');
    data.workflows[newStage] = { tags: [newStage], nodes: [] };
    setYaml(stringify(data)); setStage(newStage); setNewStage('');
  }

  async function run(action: 'prepare' | 'run' | 'serve') {
    if (!files) throw new Error('Resolve the mapping errors before submitting.');
    const params = JSON.parse(overrides);
    if (!params || Array.isArray(params) || typeof params !== 'object') throw new Error('Runtime parameters must be a JSON object.');
    let id = prepared?.id;
    if (action === 'prepare') {
      const submitted = await api<{ id: string }>('projects', 'POST', { files });
      id = submitted.id; setPrepared({ id, fingerprint, ready: false });
    } else if (!ready) throw new Error('Prepare this version of the project first.');
    setJob(await api<Job>('jobs', 'POST', { project_id: id, action, stage: selectedStage, params }));
  }

  return <Dialog.Root open={open} onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="workbench-overlay" /><Dialog.Content className="workbench" data-heap-redact-text>
      <header className="workbench__header"><div><Dialog.Title>Python project workbench</Dialog.Title><Dialog.Description>Import your functions, map workflows, and run the generated Kedro project.</Dialog.Description></div><Dialog.Close className="workbench__close" aria-label="Close project workbench">×</Dialog.Close></header>
      <div className="workbench__toolbar">
        <label>Source root <input value={sourceRoot} placeholder="Empty for flat projects" onChange={event => setSourceRoot(event.target.value)} /></label>
        <button disabled={busy || running} onClick={() => directory.current?.click()}>Import Python folder</button>
        <input ref={directory} type="file" multiple hidden onChange={event => { void attempt(() => importDirectory(event.target.files)); event.target.value = ''; }} />
        <button disabled={busy || running} onClick={() => void attempt(() => inspect({ 'model.py': modelSource }, '', modelMapping))}>Model example</button>
        <button disabled={busy || running} onClick={() => void attempt(() => inspect({ 'text_tools.py': textSource }, '', textMapping))}>Text example</button>
        <label className="workbench__file-button">Load mapping<input type="file" accept=".yml,.yaml" disabled={running} hidden onChange={event => { const item = event.target.files?.[0]; if (item) void attempt(async () => setYaml(await item.text())); event.target.value = ''; }} /></label>
        <label className="workbench__file-button">Restore workspace<input type="file" accept=".json" disabled={running} hidden onChange={event => { const item = event.target.files?.[0]; if (item) void attempt(async () => { const data = JSON.parse(await item.text()); const restored = BundleSchema.parse(data.bundle); if (typeof data.yaml !== 'string') throw new Error('Invalid workspace'); setBundle(restored); setRegistryVisible(Boolean(restored.registry || restored.registry_error)); setYaml(data.yaml); setStage(data.stage || 'training'); }); event.target.value = ''; }} /></label>
        {(bundle.registry || bundle.registry_error) && <button onClick={() => setRegistryVisible(!registryVisible)}>{registryVisible ? 'Build new workflows' : 'Registered pipelines'}</button>}
      </div>
      {error && <div role="alert" className="workbench__error">{error}</div>}
      {registryVisible ? (bundle.registry ? <RegistryPreview project={bundle.registry} onOpenCanvas={onOpenRegistry} runner={registryRunner}/> : <div className="workbench__error" role="alert"><h3>Could not resolve the project registry</h3><p>{bundle.registry_error}</p><p>Open a runtime snapshot through Open project → Registry file, or choose Build new workflows for explicit function mappings.</p></div>) : <div className="workbench__body">
        <aside className="workbench__library"><h3>Project components <small>{bundle.components.length}</small></h3><input aria-label="Search components" placeholder="Search functions…" value={query} onChange={event => setQuery(event.target.value)} />
          {!bundle.components.length && <p>Import a Python folder or load an example. Start the companion with <code>python -m companion.server</code>.</p>}
          {bundle.diagnostics.map((message, index) => <p className="workbench__notice" key={index}>{message}</p>)}
          {bundle.components.filter(component => `${component.reference} ${component.documentation}`.toLowerCase().includes(query.toLowerCase())).map(component => <article key={component.reference}>
            <strong>{component.name}</strong><code>{component.reference}</code><p>{component.documentation || component.signature}</p>
            {component.supported ? <button disabled={busy || !selectedStage || running} onClick={() => void attempt(() => setYaml(addComponent(yaml, component, selectedStage)))}>Add to {selectedStage}</button> : <p className="workbench__notice">{component.reason}</p>}
            <details><summary>Source · line {component.line}</summary><pre>{bundle.files[component.path]}</pre></details>
          </article>)}
        </aside>
        <section className="workbench__editor">
          <div className="workbench__stage"><label>Workflow <select value={selectedStage} onChange={event => { setStage(event.target.value); setSelected(''); }}>{stages.map(name => <option key={name}>{name}</option>)}</select></label><input aria-label="New workflow name" placeholder="New workflow name" value={newStage} onChange={event => setNewStage(event.target.value)} /><button disabled={!newStage || running} onClick={() => void attempt(addWorkflow)}>Add workflow</button></div>
          <nav aria-label="Project views">{(['mapping', 'graph', 'files'] as const).map(name => <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{name === 'mapping' ? 'YAML mapping' : name === 'graph' ? 'Workflow graph' : 'Generated files'}</button>)}</nav>
          {tab === 'mapping' && <textarea aria-label="Workflow YAML mapping" spellCheck={false} value={yaml} onChange={event => setYaml(event.target.value)} />}
          {tab === 'graph' && <div className="workbench__graph">{checked.manifest ? <WorkflowGraph manifest={checked.manifest} stage={selectedStage} onSelect={setSelected} /> : <p>Complete the mapping to preview the workflow.</p>}</div>}
          {tab === 'files' && (files ? <div className="workbench__files"><select aria-label="Generated file" value={files[file] === undefined ? Object.keys(files)[0] : file} onChange={event => setFile(event.target.value)}>{Object.keys(files).sort().map(name => <option key={name}>{name}</option>)}</select><pre>{files[file] ?? files[Object.keys(files)[0]]}</pre></div> : <p>Resolve mapping errors to generate the project.</p>)}
          <div className="workbench__validation" role="status">{checked.errors.length ? <><strong>{checked.errors.length} mapping issue{checked.errors.length > 1 ? 's' : ''}</strong><ul>{checked.errors.map((message, index) => <li key={index}>{message}</li>)}</ul></> : <strong>Mapping valid · {stages.length} registered workflows · default: {checked.manifest?.default_workflow}</strong>}{generated?.error}</div>
        </section>
        <aside className="workbench__inspector"><h3>{selectedNode ? selectedNode.name : 'Workflow settings'}</h3>
          {selectedNode ? <><code>{selectedNode.function}</code><p>Map arguments to datasets or <code>params:name</code>. Edit multiple outputs in YAML.</p>{Object.entries(selectedNode.inputs).map(([argument, dataset]) => <label key={argument}>{argument}<input key={`${selectedStage}.${selected}.${argument}`} defaultValue={dataset} onBlur={event => changeNode({ inputs: { ...selectedNode.inputs, [argument]: event.target.value } })} /></label>)}<label>Tags<input key={`${selectedStage}.${selected}.tags`} defaultValue={selectedNode.tags.join(', ')} onBlur={event => changeNode({ tags: event.target.value.split(',').map(value => value.trim()).filter(Boolean) })} /></label>{typeof selectedNode.outputs === 'string' && <label>Output dataset<input key={`${selectedStage}.${selected}.output`} defaultValue={selectedNode.outputs} onBlur={event => changeNode({ outputs: event.target.value })} /></label>}</> : <p>Click a function in the graph to edit its bindings. The mapping declares datasets, parameters, dependencies, and stage tags.</p>}
          <h3>Run this project</h3><p>Prepare installs this project's dependencies in a local virtual environment. Runs execute on the companion machine.</p>
          <label>Runtime parameters (JSON)<textarea aria-label="Runtime parameters" rows={4} value={overrides} onChange={event => setOverrides(event.target.value)} /></label>
          <button disabled={!files || busy || running} onClick={() => void attempt(() => run('prepare'))}>Prepare environment</button>
          <button disabled={!ready || busy || running} onClick={() => void attempt(() => run('run'))}>Run {selectedStage}</button>
          <button disabled={!ready || busy || running} onClick={() => void attempt(() => run('serve'))}>Serve in Prefect</button>
          {!ready && prepared && <p>Prepare the current project version before running.</p>}
          {job && <div className="workbench__job"><strong>{job.action}: {job.status}</strong>{running && <button onClick={() => void attempt(async () => setJob(await api<Job>(`jobs/${job.id}`, 'DELETE')))}>Stop job</button>}<pre aria-label="Execution log">{job.log || 'Starting…'}</pre></div>}
        </aside>
      </div>}
      <footer><span>{Object.keys(bundle.files).length} source files · {busy ? 'Working…' : 'Source discovery does not execute Python'}</span><button onClick={() => download(new Blob([JSON.stringify({ bundle, yaml, stage }, null, 2)], { type: 'application/json' }), 'builder-workspace.json')}>Save workspace</button>{registryVisible ? <button disabled={!bundle.registry} onClick={() => download(new Blob([JSON.stringify(bundle.registry, null, 2)], { type: 'application/json' }), 'builder.kedro.json')}>Export registry snapshot</button> : <><button disabled={!files} onClick={() => download(new Blob([yaml], { type: 'application/yaml' }), 'builder.yml')}>Save mapping</button><button disabled={!files || busy} onClick={() => void attempt(async () => { const zip = new JSZip(); Object.entries(files!).forEach(([name, content]) => zip.file(name, content)); download(await zip.generateAsync({ type: 'blob' }), `${checked.manifest!.project.package_name}.zip`); })}>Export Kedro project</button></>}</footer>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
