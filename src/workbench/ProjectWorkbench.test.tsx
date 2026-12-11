import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { ProjectWorkbench } from './ProjectWorkbench';
import source from '../../examples/mean_model/model.py?raw';

vi.mock('./WorkflowGraph', () => ({ WorkflowGraph: ({ stage, onSelect }: { stage: string; onSelect: (name: string) => void }) => <button onClick={() => onSelect('fit')}>Graph: {stage}</button> }));
const bundle = JSON.parse(execFileSync('python3', ['-c', 'import json,sys; from companion.inspect_project import inspect_project; print(json.dumps(inspect_project({"model.py": sys.stdin.read()}, "")))'], { input: source, encoding: 'utf8' }));
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe('project workbench', () => {
  it('imports functions, previews generated files and switches workflows without executing code', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => bundle });
    vi.stubGlobal('fetch', fetch);
    render(<ProjectWorkbench onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Model example' }));
    await screen.findByText('Mapping valid · 3 registered workflows · default: training');
    expect(screen.getByText('model:adapt')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/api/inspect');
    fireEvent.click(screen.getByRole('button', { name: 'Generated files' }));
    fireEvent.change(screen.getByLabelText('Generated file'), { target: { value: 'src/mean_workflows/pipelines/training/nodes.py' } });
    expect(screen.getByText(/Thin adapters; imported source remains unchanged/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Workflow graph' }));
    fireEvent.change(screen.getByLabelText('Workflow'), { target: { value: 'inference' } });
    expect(screen.getByRole('button', { name: 'Graph: inference' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run inference' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Export Kedro project' })).toBeEnabled();
  });

  it('shows actionable companion errors and blocks invalid exports', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<ProjectWorkbench onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Model example' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('python -m companion.server'));
    fireEvent.change(screen.getByLabelText('Workflow YAML mapping'), { target: { value: 'invalid: [' } });
    expect(screen.getByRole('button', { name: 'Export Kedro project' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Prepare environment' })).toBeDisabled();
  });

  it('opens the project registry by default and switches between merged graphs', async () => {
    vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
    const node = { name: 'dem.training.fit', inputs: ['dem.training.prepared'], outputs: ['dem.training.model'], tags: ['training'], namespace: 'dem.training', functionRef: 'demo.nodes:train' };
    const registry = { format: 'kedro-builder/v1', name: 'Imported project', packageName: 'demo', resolution: 'source', catalog: {},
      pipelines: [{ name: '__default__', nodes: [node] }, { name: 'training', nodes: [node] }, { name: 'dem', nodes: [node, { ...node, name: 'dem.inference.predict', inputs: ['dem.training.model'], outputs: ['dem.inference.predictions'], tags: ['inference'], namespace: 'dem.inference' }] }] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...bundle, registry }) }));
    const open = vi.fn();
    render(<ProjectWorkbench onClose={vi.fn()} onOpenRegistry={open}/>);
    fireEvent.click(screen.getByRole('button', { name: 'Model example' }));
    await screen.findByText('3 registered pipelines · 1 nodes in __default__');
    expect(screen.getByLabelText('Registered pipeline')).toHaveValue('__default__');
    fireEvent.change(screen.getByLabelText('Registered pipeline'), { target: { value: 'dem' } });
    expect(screen.getByText('3 registered pipelines · 2 nodes in dem')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Registered node'), { target: { value: 'dem.inference.predict' } });
    expect(screen.getByText('Tags: inference')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export registry snapshot' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Run training' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open selected pipeline in canvas' }));
    expect(open.mock.calls[0][1].name).toBe('dem');
    expect(open.mock.calls[0][1].nodes).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Run dem in Prefect' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Local project folder'), { target: { value: '/projects/demo' } });
    const fetcher = vi.mocked(fetch);
    fetcher.mockResolvedValueOnce(Response.json({ id: 'run1', status: 'completed', action: 'run', pipeline_name: 'dem', log: 'done', exit_code: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'Run dem in Prefect' }));
    await screen.findByText('dem: run completed');
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe('/api/registered-jobs');
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ pipeline_name: 'dem', project_path: '/projects/demo', package_name: 'demo', action: 'run' });
    fetcher.mockResolvedValueOnce(Response.json({ id: 'serve1', status: 'running', action: 'serve', pipeline_name: 'dem', log: '', exit_code: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Serve dem in Prefect' }));
    await screen.findByRole('button', { name: 'Stop registered job' });
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body)).action).toBe('serve');
  });
});
