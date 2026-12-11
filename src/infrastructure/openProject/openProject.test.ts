import { afterEach, describe, expect, it, vi } from 'vitest';
import { githubTree, openTree, registryIndex } from './sources';
import { createCanvas, readRegistry } from './model';

const folder = 'src/demo/pipelines/weather/';
const files: Record<string, string> = {
  'pyproject.toml': '[tool.kedro]\npackage_name = "demo"\nproject_name = "Wind study"',
  'conf/base/catalog.yml': 'raw:\n  type: pandas.CSVDataset\n  filepath: data/sensors.csv\n  credentials: hidden',
  [folder + 'nodes.py']: '@log\ndef clean(rows):\n    return rows\n\ndef train(x, y):\n    return x, y',
  [folder + 'pipeline.py']: [
    'from kedro.pipeline import Pipeline, node',
    'from .nodes import clean as fix',
    'from . import nodes as library',
    'def create_pipeline(**kwargs):',
    '    """Docstring with node(bogus)"""',
    '    return Pipeline(nodes=[',
    '        node(fix, "raw", "clean", name="first"),',
    '        node(func=library.train, inputs={"x":"clean","y":"params:target"}, outputs=["a","b"]),',
    '    ])',
  ].join('\n'),
};
const asTree = (source = files) => ({ paths: Object.keys(source), read: async (path: string) => source[path] });

describe('open project', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('imports edges, real source, parameters and catalog types into the native canvas', async () => {
    const index = await openTree(asTree());
    expect(index.choices).toEqual(['weather']);
    const { project, pipeline } = await index.load('weather');
    const graph = createCanvas(project, pipeline);
    expect(graph.nodes.map(n => n.name)).toEqual(['first', 'train']);
    expect(graph.nodes[0].functionCode).toBe('@log\ndef clean(rows):\n    return rows');
    expect(graph.nodes[1].functionCode).toContain('def train(x, y)');
    expect(graph.datasets.find(d => d.name === 'raw')).toMatchObject({ type: 'csv', filepath: 'data/sensors.csv' });
    expect(graph.datasets.map(d => d.name)).toContain('params:target');
    expect(graph.connections).toHaveLength(6);
    expect(graph.nodes[1].position.y).toBeGreaterThan(graph.nodes[0].position.y);
    expect(JSON.stringify(project.catalog)).not.toContain('hidden');
  });

  it('rejects a dynamic construction rather than silently dropping nodes', async () => {
    const path = folder + 'pipeline.py';
    const tree = asTree({ ...files, [path]: files[path].replace('node(fix,', 'make_extra(), node(fix,') });
    const index = await openTree(tree);
    await expect(index.load('weather')).rejects.toThrow('assembled in Python');
  });

  it('prefers the runtime registry, including a factory-defined name and an empty pipeline', async () => {
    const result = await (await openTree(asTree())).load('weather');
    const project = { ...result.project, pipelines: [{ ...result.pipeline, name: 'variant_a' }, {name: 'empty', nodes: []}] };
    const index = await openTree(asTree({ ...files, 'builder.kedro.json': JSON.stringify(project) }));
    expect(index.choices).toEqual(['variant_a', 'empty']);
    expect((await index.load('empty')).pipeline.nodes).toEqual([]);
    expect(() => registryIndex(readRegistry('{"presets":[]}'))).toThrow('registry');
  });

  it('reads one immutable GitHub tree, reuses blob reads and scopes private tokens to GitHub', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toMatch(/^https:\/\/api\.github\.com\/repos\/org\/repo\//);
      expect(init.headers).toMatchObject({ Authorization: 'Bearer test' });
      if (url.endsWith('feature%2Fwind')) return Response.json({commit: {tree: {sha: 'tree1'}}});
      if (url.endsWith('tree1?recursive=1')) return Response.json({tree: [
        { type: 'blob', path: 'example/x.py', sha: 'abc' },
        { type: 'blob', path: 'example/.venv/x.py', sha: 'ignore' },
      ]});
      if (url.endsWith('blobs/abc')) return new Response('body');
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetcher);
    const tree = await githubTree('https://github.com/org/repo.git', 'feature/wind', 'example', new AbortController().signal, 'test');
    expect(tree.paths).toEqual(['x.py']);
    expect(await tree.read('x.py')).toBe('body');
    expect(await tree.read('x.py')).toBe('body');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('resolves registry choices before pipeline folders and preserves composition metadata', async () => {
    const node = { name: 'model.training.fit', inputs: ['prepared'], outputs: ['model.training.model'], tags: ['training'], namespace: 'model.training', functionRef: 'demo.nodes:train' };
    const snapshot = { format: 'kedro-builder/v1', name: 'Wind study', packageName: 'demo', resolution: 'source', catalog: {},
      pipelines: [{ name: '__default__', nodes: [node] }, { name: 'training', nodes: [node] }, { name: 'all', nodes: [node] }] };
    const fetcher = vi.fn().mockResolvedValue(Response.json(snapshot));
    vi.stubGlobal('fetch', fetcher);
    const index = await openTree(asTree({ ...files, 'src/demo/pipeline_registry.py': 'def register_pipelines(): pass' }));
    expect(index.description).toBe('Registered pipelines');
    expect(index.choices).toEqual(['__default__', 'training', 'all']);
    expect(fetcher.mock.calls[0][0]).toBe('/api/registry');
    const request = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(request.files).toHaveProperty('src/demo/pipeline_registry.py');
    expect(request.files).not.toHaveProperty('conf/base/catalog.yml');
    const { project, pipeline } = await index.load('training');
    expect(createCanvas(project, pipeline).nodes[0]).toMatchObject(node);
    expect(project.catalog.raw.type).toBe('pandas.CSVDataset');
  });

  it('does not silently replace an unresolved registry with two pipeline modules', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Factory requires a runtime snapshot' }, { status: 400 })));
    await expect(openTree(asTree({ ...files, 'src/demo/pipeline_registry.py': 'dynamic()' }))).rejects.toThrow('runtime snapshot');
  });
});
