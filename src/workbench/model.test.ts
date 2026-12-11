// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { stringify } from 'yaml';
import { BundleSchema, parseManifest, validateManifest, addComponent } from './model';
import { generateProject } from './generate';

export function fixture(name = 'mean_model', filename = 'model.py') {
  const source = readFileSync(`examples/${name}/${filename}`, 'utf8');
  const bundle = BundleSchema.parse(JSON.parse(execFileSync('python3', ['-c', 'import json,sys; from companion.inspect_project import inspect_project; print(json.dumps(inspect_project(json.load(sys.stdin), "")))'], { input: JSON.stringify({ [filename]: source }), encoding: 'utf8' })));
  const manifest = parseManifest(readFileSync(`examples/${name}/builder.yml`, 'utf8'));
  return { bundle, manifest };
}

describe('project-independent import and generation', () => {
  it('imports different projects and preserves original sources', () => {
    for (const [name, filename] of [['mean_model', 'model.py'], ['text_processing', 'text_tools.py']]) {
      const { bundle, manifest } = fixture(name, filename);
      expect(validateManifest(manifest, bundle)).toEqual([]);
      const files = generateProject(manifest, bundle);
      expect(files[`src/${filename}`]).toBe(bundle.files[filename]);
      expect(files[`src/${manifest.project.package_name}/pipeline_registry.py`]).not.toContain('sum(');
      expect(files['builder.yml']).toContain(manifest.default_workflow);
      const root = mkdtempSync(join(tmpdir(), 'builder-syntax-'));
      try {
        for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
        execFileSync('python3', ['-m', 'compileall', '-q', root]);
        execFileSync('python3', ['-c', 'import tomllib,sys; tomllib.load(open(sys.argv[1], "rb"))', join(root, 'pyproject.toml')]);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  it('keeps independent stages, keyword mappings, and task tags', () => {
    const { bundle, manifest } = fixture();
    const files = generateProject(manifest, bundle);
    expect(files['src/mean_workflows/pipelines/training/nodes.py']).toContain('return target(model=model, values=values)');
    expect(files['src/mean_workflows/pipelines/inference/pipeline.py']).not.toContain('training.fit');
    expect(files['src/mean_workflows/pipelines/adaptation/pipeline.py']).toContain('"adaptation"');
    expect(files['src/mean_workflows/deployment.py']).toContain('tags=sorted(node.tags)');
    expect(files['src/mean_workflows/deployment.py']).toContain('Literal["training", "inference", "adaptation"]');
  });

  it('reports unbound parameters, absent functions, datasets and duplicate outputs', () => {
    const { bundle, manifest } = fixture();
    manifest.workflows.training.nodes[0].inputs = { wrong: 'absent_data' };
    manifest.workflows.inference.nodes[0].function = 'missing:function';
    manifest.workflows.training.nodes[1].outputs = 'candidate_model';
    const errors = validateManifest(manifest, bundle).join('\n');
    expect(errors).toContain('map required argument values');
    expect(errors).toContain('unknown argument wrong');
    expect(errors).toContain('external input absent_data');
    expect(errors).toContain('was not discovered');
    expect(errors).toContain('multiple producers');
    expect(() => generateProject(manifest, bundle)).toThrow();
  });

  it('rejects cycles and unsafe generated package names', () => {
    const { bundle, manifest } = fixture();
    manifest.workflows.training.nodes[0].inputs.values = 'test_predictions';
    expect(validateManifest(manifest, bundle).join()).toContain('cycle');
    expect(() => parseManifest(stringify({ ...manifest, project: { ...manifest.project, package_name: '../escape' } }))).toThrow();
    expect(() => parseManifest(stringify({ ...manifest, project: { ...manifest.project, package_name: 'class' } }))).toThrow();
    expect(() => parseManifest('version: 1\nversion: 1')).toThrow();
    expect(() => parseManifest('parameters: &a [1]\nother: *a')).toThrow();
  });

  it('adds components explicitly without inventing training or adaptation', () => {
    const { bundle, manifest } = fixture('text_processing', 'text_tools.py');
    const yaml = addComponent(stringify(manifest), bundle.components[0], 'processing');
    const updated = parseManifest(yaml);
    expect(Object.keys(updated.workflows)).toEqual(['processing']);
    expect(updated.workflows.processing.nodes).toHaveLength(3);
  });

  it('rejects source collisions and emits optional MLflow tracking', () => {
    const { bundle, manifest } = fixture();
    manifest.project.package_name = 'model';
    expect(validateManifest(manifest, bundle).join()).toContain('differs from');
    manifest.project.package_name = 'mean_workflows';
    manifest.tracking = { experiment: 'demo', metrics: ['metrics'], artifacts: ['data/metrics.json'] };
    const files = generateProject(manifest, bundle);
    expect(files['src/mean_workflows/hooks.py']).toContain('mlflow.log_metric');
    expect(files['src/mean_workflows/settings.py']).toContain('TrackingHooks');
  });
});

it.skipIf(!process.env.KEDRO_TEST_PYTHON)('executes generated Kedro/Prefect workflows and verifies their persisted results', () => {
  const { bundle, manifest } = fixture();
  manifest.tracking = { experiment: 'builder-tests', metrics: ['metrics'], artifacts: ['data/metrics.json'] };
  const root = mkdtempSync(join(tmpdir(), 'builder-runtime-'));
  try {
    const files = generateProject(manifest, bundle);
    for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
    const result = execFileSync(process.env.KEDRO_TEST_PYTHON!, ['scripts/check_generated_project.py', root], { encoding: 'utf8', timeout: 180_000, env: { ...process.env, DO_NOT_TRACK: '1', PREFECT_SERVER_ANALYTICS_ENABLED: 'false' }, maxBuffer: 8_000_000 });
    expect(result).toContain('Generated project integration passed');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 190_000);
