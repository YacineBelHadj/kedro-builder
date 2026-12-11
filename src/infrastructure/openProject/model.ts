import { z } from 'zod';
import { DATASET_TYPE_MAPPING } from '../../constants/datasetTypes';
import { generateNodeId, generateDatasetId, generateConnectionId } from '../../domain/IdGenerator';
import type { DatasetType, KedroDataset, KedroConnection, KedroNode } from '../../types/kedro';

const name = z.string().min(1);
const nodeSchema = z.object({
  name, inputs: z.array(name), outputs: z.array(name), functionCode: z.string().optional(),
  tags: z.array(z.string()).default([]), namespace: z.string().nullable().optional(),
  functionRef: z.string().optional(), boundArguments: z.record(z.string(), z.unknown()).optional(),
});
const catalogEntry = z.object({ type: z.string().optional(), filepath: z.string().optional() });
export const projectSchema = z.object({
  format: z.literal('kedro-builder/v1'),
  name, packageName: name,
  catalog: z.record(z.string(), catalogEntry).default({}),
  pipelines: z.array(z.object({ name, nodes: z.array(nodeSchema) })).min(1),
  resolution: z.enum(['source', 'runtime']).optional(),
});
export type ProjectSource = z.infer<typeof projectSchema>;
export type SourcePipeline = ProjectSource['pipelines'][number];
export type SourceNode = z.infer<typeof nodeSchema>;
export const registryHint = 'For unsupported dynamic Python, create a registry file with tools/inspect_project.py in the project environment and open that file.';

export function readRegistry(text: string): ProjectSource {
  const result = projectSchema.safeParse(JSON.parse(text));
  if (!result.success) throw new Error('Choose a registry JSON created by tools/inspect_project.py.');
  return result.data;
}

const datasetTypes = new Map(Object.entries(DATASET_TYPE_MAPPING).map(([key, value]) => [value, key as DatasetType]));

export function createCanvas(source: ProjectSource, pipeline: SourcePipeline) {
  const nodes: KedroNode[] = [];
  const datasets = new Map<string, KedroDataset>();
  const connections = new Map<string, KedroConnection>();
  const producer = new Map<string, SourceNode>();
  for (const node of pipeline.nodes) {
    for (const output of node.outputs) {
      if (producer.has(output)) throw new Error('Multiple functions produce ' + output);
      producer.set(output, node);
    }
  }

  const rows = new Map<number, number>();
  const position = (column: number) => {
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    return { x: 40 + row * 280, y: 40 + column * 150 };
  };
  const depths = new Map<SourceNode, number>();
  const visiting = new Set<SourceNode>();
  function depth(node: SourceNode): number {
    const cached = depths.get(node);
    if (cached !== undefined) return cached;
    if (visiting.has(node)) throw new Error('This pipeline contains a cycle.');
    visiting.add(node);
    let column = 1;
    for (const input of node.inputs) {
      const parent = producer.get(input);
      if (parent) column = Math.max(column, depth(parent) + 2);
    }
    visiting.delete(node);
    depths.set(node, column);
    return column;
  }
  function dataset(name: string) {
    const existing = datasets.get(name);
    if (existing) return existing;
    const config = Object.hasOwn(source.catalog, name) ? source.catalog[name] : {};
    const parent = producer.get(name);
    const item: KedroDataset = {
      id: generateDatasetId(), name, type: datasetTypes.get(config.type ?? '') ?? 'memory',
      filepath: config.filepath, position: position(parent ? depth(parent) + 1 : 0),
    };
    datasets.set(name, item);
    return item;
  }
  function connect(from: string, to: string) {
    const id = generateConnectionId(from, to);
    connections.set(id, { id, source: from, target: to, sourceHandle: 'output', targetHandle: 'input' });
  }
  for (const node of pipeline.nodes) {
    const id = generateNodeId();
    nodes.push({ ...node, id, type: 'custom', position: position(depth(node)) });
    node.inputs.forEach(input => connect(dataset(input).id, id));
    node.outputs.forEach(output => connect(id, dataset(output).id));
  }
  const now = Date.now();
  return {
    project: {
      id: 'import-' + generateNodeId(), name: source.name, description: '',
      pythonPackage: source.packageName, pipelineName: pipeline.name, createdAt: now, updatedAt: now, registry: source,
    },
    nodes, datasets: [...datasets.values()], connections: [...connections.values()],
  };
}
