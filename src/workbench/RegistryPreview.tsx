import { useMemo, useState } from 'react';
import { Background, Controls, ReactFlow, MarkerType, Position } from '@xyflow/react';
import { createCanvas, type ProjectSource, type SourcePipeline } from '../infrastructure/openProject/model';
import { RegistryRunControls } from './RegistryRunControls';
import type { RegistryRunner } from './useRegistryRun';

export function RegistryPreview({ project, onOpenCanvas, runner, initialPipeline }: {
  project: ProjectSource;
  runner: RegistryRunner;
  initialPipeline?: string;
  onOpenCanvas?: (project: ProjectSource, pipeline: SourcePipeline) => void;
}) {
  const [choice, setChoice] = useState(initialPipeline || (project.pipelines.some(item => item.name === '__default__') ? '__default__' : project.pipelines[0].name));
  const [selected, setSelected] = useState('');
  const pipeline = project.pipelines.find(item => item.name === choice) ?? project.pipelines[0];
  const node = pipeline.nodes.find(item => item.name === selected) ?? pipeline.nodes[0];
  const graph = useMemo(() => {
    const canvas = createCanvas(project, pipeline);
    return {
      nodes: [
        ...canvas.nodes.map(item => ({ id: item.id, position: item.position, data: { label: item.name, name: item.name },
          sourcePosition: Position.Bottom, targetPosition: Position.Top,
          style: { background: '#ffca28', width: 240, overflowWrap: 'anywhere' as const } })),
        ...canvas.datasets.map(item => ({ id: item.id, position: item.position, data: { label: item.name },
          sourcePosition: Position.Bottom, targetPosition: Position.Top,
          style: { background: item.name.startsWith('params:') ? '#e5e0ff' : '#dcf2f2', width: 240, overflowWrap: 'anywhere' as const } })),
      ],
      edges: canvas.connections.map(item => ({ id: item.id, source: item.source, target: item.target, markerEnd: { type: MarkerType.ArrowClosed } })),
    };
  }, [project, pipeline]);
  return <section className="workbench__registry">
    <div className="workbench__registry-heading">
      <label>Registered pipeline<select aria-label="Registered pipeline" value={pipeline.name} onChange={event => { setChoice(event.target.value); setSelected(''); }}>
        {project.pipelines.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
      </select></label>
      <p role="status">{project.pipelines.length} registered pipelines · {pipeline.nodes.length} nodes in {pipeline.name}</p>
      {onOpenCanvas && <button onClick={() => onOpenCanvas(project, pipeline)}>Open selected pipeline in canvas</button>}
    </div>
    <p className="workbench__registry-note">{project.resolution === 'runtime' ? 'Loaded from a runtime registry snapshot.' : 'Resolved from pipeline_registry.py without executing your node functions.'} Namespaces, tags, and dataset connections are preserved.</p>
    <div className="workbench__registry-content">
      <div className="workbench__graph"><ReactFlow key={pipeline.name} nodes={graph.nodes} edges={graph.edges} fitView minZoom={0.03} fitViewOptions={{ padding: 0.1 }} nodesDraggable={false} nodesConnectable={false}
        onNodeClick={(_, item) => { if ('name' in item.data) setSelected(String(item.data.name)); }}><Background /><Controls showInteractive={false}/></ReactFlow></div>
      <aside className="workbench__inspector">
        <RegistryRunControls runner={runner} packageName={project.packageName} pipelineName={pipeline.name}/>
        <label>Node<select aria-label="Registered node" value={node?.name ?? ''} onChange={event => setSelected(event.target.value)}>{pipeline.nodes.map(item => <option key={item.name}>{item.name}</option>)}</select></label>
        {node ? <><h3>{node.name}</h3><code>{node.functionRef}</code><p>Namespace: {node.namespace || 'None'}</p><p>Tags: {node.tags.join(', ') || 'None'}</p>
          <h4>Inputs</h4><ul>{node.inputs.map(input => <li key={input}>{input}</li>)}</ul><h4>Outputs</h4><ul>{node.outputs.map(output => <li key={output}>{output}</li>)}</ul>
          {node.boundArguments && <><h4>Bound arguments</h4><pre>{JSON.stringify(node.boundArguments, null, 2)}</pre></>}
          <details><summary>Function source</summary><pre>{node.functionCode || 'Source is not included in this snapshot.'}</pre></details>
        </> : <p>This registered pipeline is empty.</p>}
      </aside>
    </div>
  </section>;
}
