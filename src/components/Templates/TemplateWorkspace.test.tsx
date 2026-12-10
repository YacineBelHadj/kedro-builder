import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TemplateWorkspace } from './TemplateWorkspace';

vi.mock('./TemplateGraph', () => ({
  TemplateGraph: ({ graph }: { graph: { name: string } }) => <h2>{graph.name}</h2>,
}));

const preset = {
  task: 'forecast', stages: { training: { name: 'train_forecast', layers: [] },
    adaptation: { name: 'adapt_forecast', layers: [] } }, targets: { signal: 'temperature' },
  editable_target: 'signal', train_locations: ['A', 'B'], predict_locations: 'all',
  start_timestamp: '2024-01-01T00:00:00Z', end_timestamp: '2025-01-01T00:00:00Z',
};

afterEach(() => vi.unstubAllGlobals());

it('selects a registered stage, changes a target and opens its Prefect receipt', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({presets: [preset]}))
    .mockResolvedValueOnce(Response.json({id: 'abc', url: 'https://prefect.example.org/runs/flow-run/abc'}));
  vi.stubGlobal('fetch', fetcher);
  render(<TemplateWorkspace />);
  fireEvent.click(await screen.findByRole('button', {name: 'FORECAST'}));
  expect(screen.getByText('train_forecast')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Stage'), {target: {value: 'adaptation'}});
  expect(screen.getByText('adapt_forecast')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Target · signal'), {target: {value: 'humidity'}});
  fireEvent.change(screen.getByLabelText('Model URI · signal'), {target: {value: 'models:/station/2'}});
  fireEvent.click(screen.getByRole('button', {name: 'Run in Prefect'}));
  await waitFor(() => expect(screen.getByRole('link', {name: /Open flow run/})).toHaveAttribute('href',
    'https://prefect.example.org/runs/flow-run/abc'));
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({
    task: 'forecast', stage: 'adaptation', target: 'humidity',
    locations: null, model_uris: {signal: 'models:/station/2'},
  });
});
