import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { FolderOpen, X } from 'lucide-react';
import { useAppDispatch } from '../../store/hooks';
import { completeTutorial, skipWalkthrough } from '../../features/onboarding/onboardingSlice';
import { openCanvas } from '../../store';
import { createCanvas, readRegistry, registryHint } from '../../infrastructure/openProject/model';
import { githubTree, localFolder, openTree, registryIndex } from '../../infrastructure/openProject/sources';
import type { ProjectIndex } from '../../infrastructure/openProject/sources';
import './OpenProject.scss';

function OpenForm({ close, hasContent }: { close: () => void; hasContent: boolean }) {
  const dispatch = useAppDispatch();
  const [github, setGithub] = useState(false);
  const [repo, setRepo] = useState('');
  const [ref, setRef] = useState('');
  const [folder, setFolder] = useState('');
  const [token, setToken] = useState('');
  const [index, setIndex] = useState<ProjectIndex>();
  const [choice, setChoice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const registryInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function inspect(load: (signal: AbortSignal) => Promise<ProjectIndex>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setIndex(undefined);
    setBusy(true);
    try {
      const result = await load(controller.signal);
      if (!controller.signal.aborted) {
        setIndex(result);
        setChoice(result.choices.includes('__default__') ? '__default__' : result.choices[0]);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not open project.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function open() {
    if (!index) return;
    const signal = request.current?.signal;
    setBusy(true);
    setError('');
    try {
      const { project, pipeline } = await index.load(choice);
      if (signal?.aborted) return;
      const canvas = createCanvas(project, pipeline);
      dispatch(completeTutorial());
      dispatch(skipWalkthrough());
      dispatch(openCanvas(canvas));
      close();
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Could not read the pipeline.');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  return <>
    <div className="open-project__header">
      <Dialog.Title>Open project</Dialog.Title>
      <Dialog.Close className="app__header-button" aria-label="Close"><X size={18}/></Dialog.Close>
    </div>
    <Dialog.Description>Load a Kedro pipeline into the canvas to inspect and edit a browser copy.</Dialog.Description>
    <div className="open-project__actions">
      <button className="app__header-button" onClick={() => folderInput.current?.click()}>Local folder</button>
      <button className="app__header-button" onClick={() => registryInput.current?.click()}>Registry file</button>
      <button className="app__header-button" aria-expanded={github} onClick={() => setGithub(!github)}>GitHub repository</button>
    </div>
    <input ref={folderInput} type="file" multiple {...{ webkitdirectory: '' }} hidden aria-label="Project folder"
      onChange={event => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (files.length) { setGithub(false); void inspect(() => openTree(localFolder(files))); }
      }}/>
    <input ref={registryInput} type="file" accept=".json" hidden aria-label="Registry JSON"
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) { setGithub(false); void inspect(async () => registryIndex(readRegistry(await file.text()))); }
      }}/>
    {github && <form className="open-project__form" onSubmit={event => {
      event.preventDefault();
      void inspect(async signal => openTree(await githubTree(repo, ref, folder, signal, token.trim())));
    }}>
      <label>Repository<input value={repo} required placeholder="https://github.com/owner/project" onChange={e => setRepo(e.target.value)}/></label>
      <details>
        <summary>Revision, project folder, or private repository</summary>
        <label>Branch, tag, or commit<input value={ref} placeholder="Default branch" onChange={e => setRef(e.target.value)}/></label>
        <label>Project folder<input value={folder} placeholder="Repository root" onChange={e => setFolder(e.target.value)}/></label>
        <label>GitHub token<input type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)}/></label>
        <small>Private repositories can use a fine-grained token with read access to Contents. It is sent only to GitHub for this import.</small>
      </details>
      <button className="app__header-button" type="submit" disabled={busy}>Find pipelines</button>
    </form>}
    {index && <div className="open-project__selection">
      <label>{index.description} in {index.name}
        <select value={choice} onChange={e => { setChoice(e.target.value); setError(''); }}>
          {index.choices.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      {index.description === 'Pipeline modules' && <small>{registryHint}</small>}
      {hasContent && <p>Opening replaces the current canvas in this browser. Export any edits you want to keep first.</p>}
      <button className="app__header-button app__header-button--primary" disabled={busy} onClick={open}>Open pipeline</button>
    </div>}
    {busy && <p role="status">Reading project…</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export function OpenProjectDialog({ hasContent }: { hasContent: boolean }) {
  const [open, setOpen] = useState(() => window.location.hash === '#open');
  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next && window.location.hash === '#open') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild><button className="app__header-button"><FolderOpen size={16}/> Open project</button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="open-project__overlay"/>
      <Dialog.Content className="open-project">
        <OpenForm hasContent={hasContent} close={() => changeOpen(false)}/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
