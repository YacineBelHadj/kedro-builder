import { useMemo } from 'react';
import { ReactFlow, Background, Controls, MarkerType, type Node, type Edge } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { outputNames, type Manifest } from './model';

export function WorkflowGraph({ manifest, stage, onSelect }: { manifest: Manifest; stage: string; onSelect: (name: string) => void }) {
  const graph = useMemo(() => {
    const workflow = manifest.workflows[stage];
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    if (!workflow) return { nodes, edges };
    const datasets = new Map<string, { x: number; y: number }>();
    workflow.nodes.forEach((node, index) => {
      const x = index * 350 + 220;
      nodes.push({ id: `node:${node.name}`, position: { x, y: 180 }, data: { label: `${node.name}\n${node.tags.join(', ') || stage}` }, style: { background: '#ffca28', color: '#202126', border: '1px solid #e1ae14', whiteSpace: 'pre-line', borderRadius: 10, padding: 14 }, sourcePosition: 'right' as Node['sourcePosition'], targetPosition: 'left' as Node['targetPosition'] });
      Object.entries(node.inputs).forEach(([argument, input], i) => {
        if (!datasets.has(input)) datasets.set(input, { x: x - 200, y: 20 + i * 95 });
        edges.push({ id: `${node.name}:in:${argument}`, source: `data:${input}`, target: `node:${node.name}`, label: argument, markerEnd: { type: MarkerType.ArrowClosed } });
      });
      outputNames(node).forEach((output, i) => {
        datasets.set(output, { x: x + 120, y: 350 + i * 90 });
        edges.push({ id: `${node.name}:out:${output}`, source: `node:${node.name}`, target: `data:${output}`, markerEnd: { type: MarkerType.ArrowClosed } });
      });
    });
    datasets.forEach((position, name) => nodes.push({ id: `data:${name}`, position, data: { label: name }, style: { background: name.startsWith('params:') ? '#e5e0ff' : '#dcf2f2', color: '#202126', border: '1px solid #98babc', borderRadius: 6, fontSize: 12, overflowWrap: 'anywhere' } }));
    return { nodes, edges };
  }, [manifest, stage]);
  return <ReactFlow key={stage} nodes={graph.nodes} edges={graph.edges} fitView nodesDraggable={false} nodesConnectable={false} onNodeClick={(_, node) => { if (node.id.startsWith('node:')) onSelect(node.id.slice(5)); }}><Background /><Controls showInteractive={false} /></ReactFlow>;
}
