export type Stage = 'training' | 'inference' | 'adaptation';

export interface PipelineGraph {
  name: string;
  layers: Array<Array<{name: string; parents: string[]; inputs: string[]; outputs: string[]}>>;
}

export interface Preset {
  task: string;
  stages: Partial<Record<Stage, PipelineGraph>>;
  targets: Record<string, string>;
  editable_target: string | null;
  train_locations: string | string[];
  predict_locations: string | string[];
  start_timestamp: string;
  end_timestamp: string;
}

export interface Receipt { id: string; url: string }

export async function templateApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(new URL('api/' + path, document.baseURI), init);
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The template API is unavailable. Check the Builder API route on the server.');
  }
  const body = await response.json();
  if (!response.ok) {
    throw new Error(typeof body.detail === 'string' ? body.detail : 'Check the run settings and try again.');
  }
  return body as T;
}

export interface AddedNode { id: string; pipeline: string; node: string }
export interface GraphEdits {
  additions: AddedNode[];
  connections: Record<string, Record<string, string>>;
}
export interface Variant {
  id: string; task: string; stage: Stage; name: string; version: number;
  edits: GraphEdits; graph: PipelineGraph;
}
