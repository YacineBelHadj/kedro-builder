import { useMemo, useState } from 'react';
import { Background, Controls, MarkerType, Position, ReactFlow } from '@xyflow/react';
import type { PipelineGraph } from './api';

export function TemplateGraph({ graph }: { graph: PipelineGraph }) {
  const [selected, setSelected] = useState<string>();
  const { nodes, edges } = useMemo(() => {
    const nodes = graph.layers.flatMap((layer, row) => layer.map((node, column) => ({
      id: node.name,
      data: { label: node.name },
      position: { x: (column - (layer.length - 1) / 2) * 280, y: row * 95 },
      targetPosition: Position.Top,
      sourcePosition: Position.Bottom,
      style: { width: 235, fontSize: 14, overflowWrap: 'anywhere' as const },
    })));
    const edges = graph.layers.flat().flatMap(node => node.parents.map(parent => ({
      id: JSON.stringify([parent, node.name]), source: parent, target: node.name,
      markerEnd: { type: MarkerType.ArrowClosed },
    })));
    return { nodes, edges };
  }, [graph]);
  const detail = graph.layers.flat().find(node => node.name === selected);
  return (
    <section className="template-graph" aria-label="Registered Kedro pipeline">
      <h2>{graph.name} <small>{nodes.length} nodes</small></h2>
      <div className="template-graph__canvas">
        <ReactFlow nodes={nodes} edges={edges} fitView minZoom={0.1}
          onNodeClick={(_, node) => setSelected(node.id)}
          onPaneClick={() => setSelected(undefined)}
          nodesConnectable={false} nodesDraggable={false} deleteKeyCode={null}>
          <Background /><Controls showInteractive={false} />
        </ReactFlow>
      </div>
      {detail && <div className="template-graph__detail">
        <strong>{detail.name}</strong>
        <p>Inputs · {detail.inputs.join(', ') || 'None'}</p>
        <p>Outputs · {detail.outputs.join(', ') || 'None'}</p>
      </div>}
    </section>
  );
}
