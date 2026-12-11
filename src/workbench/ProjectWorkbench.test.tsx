import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { ProjectWorkbench } from './ProjectWorkbench';
import source from '../../examples/mean_model/model.py?raw';

vi.mock('./WorkflowGraph', () => ({ WorkflowGraph: ({ stage, onSelect }: { stage: string; onSelect: (name: string) => void }) => <button onClick={() => onSelect('fit')}>Graph: {stage}</button> }));
const bundle = JSON.parse(execFileSync('python3', ['-c', 'import json,sys; from companion.inspect_project import inspect_project; print(json.dumps(inspect_project({"model.py": sys.stdin.read()}, "")))'], { input: source, encoding: 'utf8' }));
afterEach(() => vi.unstubAllGlobals());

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
});
