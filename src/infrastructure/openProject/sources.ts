import { parse as toml } from 'smol-toml';
import { parse as yaml } from 'yaml';
import { readPipeline } from './python';
import { readRegistry, registryHint } from './model';
import type { ProjectSource, SourcePipeline } from './model';

export interface SourceTree {
  paths: string[];
  read: (path: string) => Promise<string>;
}
export interface ProjectIndex {
  name: string;
  description: string;
  choices: string[];
  load: (name: string) => Promise<{ project: ProjectSource; pipeline: SourcePipeline }>;
}

const privateDir = /(^|\/)(?:\.git|\.venv|venv|node_modules|__pycache__|site-packages)(?:\/|$)/;
export function localFolder(files: File[]): SourceTree {
  const relative = new Map(files.map(file => [file.webkitRelativePath.split('/').slice(1).join('/'), file]));
  return {
    paths: [...relative.keys()].filter(path => !privateDir.test(path)),
    read: async path => {
      const file = relative.get(path);
      if (!file) throw new Error('Missing file ' + path);
      return file.text();
    },
  };
}

export async function githubTree(repository: string, ref: string, subdir: string, signal: AbortSignal, token = ''): Promise<SourceTree> {
  const match = /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)\/?$/.exec(repository.trim().replace(/\.git\/?$/, ''));
  if (!match || [match[1], match[2]].some(value => value === '.' || value === '..')) {
    throw new Error('Enter a GitHub repository such as owner/project. Enter its branch and project folder separately.');
  }
  const api = 'https://api.github.com/repos/' + match[1] + '/' + match[2];
  async function get(path: string, raw = false) {
    const response = await fetch(api + path, {
      signal, credentials: 'omit', redirect: 'error',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error('GitHub returned ' + response.status +
      '. Check the repository and revision. For private repositories or API rate limits, open a local clone.');
    return response;
  }
  const head = await (await get('/commits/' + encodeURIComponent(ref.trim() || 'HEAD'))).json();
  const result = await (await get('/git/trees/' + head.commit.tree.sha + '?recursive=1')).json();
  if (result.truncated) throw new Error('GitHub returned an incomplete file list. Open a local clone.');
  const folder = subdir.trim().replace(/^\/+|\/+$/g, '');
  const prefix = folder ? folder + '/' : '';
  const blobs = new Map<string, string>();
  for (const entry of result.tree) {
    if (entry.type === 'blob' && entry.mode !== '120000' && entry.path.startsWith(prefix) && !privateDir.test(entry.path)) {
      blobs.set(entry.path.slice(prefix.length), entry.sha);
    }
  }
  const cache = new Map<string, Promise<string>>();
  return {
    paths: [...blobs.keys()],
    async read(path) {
      const sha = blobs.get(path);
      if (!sha) throw new Error('Missing file ' + path);
      const cached = cache.get(sha);
      if (cached) return cached;
      const content = get('/git/blobs/' + sha, true).then(response => response.text());
      cache.set(sha, content);
      return content;
    },
  };
}

export function registryIndex(project: ProjectSource): ProjectIndex {
  return {
    name: project.name, description: 'Registered pipelines', choices: project.pipelines.map(p => p.name),
    async load(name) {
      const pipeline = project.pipelines.find(p => p.name === name);
      if (!pipeline) throw new Error('Select a registered pipeline.');
      return { project, pipeline };
    },
  };
}

async function readCatalog(tree: SourceTree): Promise<ProjectSource['catalog']> {
  const catalog: ProjectSource['catalog'] = Object.create(null);
  for (const file of tree.paths.filter(p => /^conf\/base\/(?:[^/]+\/)*catalog[^/]*(?:\/[^/]+)*\.ya?ml$/.test(p)).sort()) {
    const config = yaml(await tree.read(file));
    for (const [key, value] of Object.entries(config ?? {})) {
      if (value && typeof value === 'object') {
        const { type, filepath } = value as {type?: unknown; filepath?: unknown};
        catalog[key] = { type: typeof type === 'string' ? type : undefined, filepath: typeof filepath === 'string' ? filepath : undefined };
      }
    }
  }
  return catalog;
}

async function resolveRegistry(tree: SourceTree, sourceRoot: string): Promise<ProjectIndex> {
  const prefix = sourceRoot ? sourceRoot + '/' : '';
  const paths = tree.paths.filter(path => path === 'pyproject.toml' || path.startsWith(prefix) && path.endsWith('.py') && !privateDir.test(path));
  if (paths.length > 2000) throw new Error('Select a smaller project: at most 2000 source files can be inspected.');
  const files = Object.fromEntries(await Promise.all(paths.map(async path => [path, await tree.read(path)] as const)));
  if (Object.values(files).reduce((size, value) => size + new TextEncoder().encode(value).length, 0) > 2_000_000) throw new Error('Source exceeds the 2 MB inspection limit.');
  let response: Response;
  try {
    response = await fetch('/api/registry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) });
  } catch { throw new Error('Start the local companion to resolve pipeline_registry.py: python -m companion.server. ' + registryHint); }
  let data;
  try { data = await response.json(); }
  catch { throw new Error('Start the local companion to resolve pipeline_registry.py: python -m companion.server. ' + registryHint); }
  if (!response.ok) throw new Error(data.error || 'Could not resolve pipeline_registry.py. ' + registryHint);
  const project = readRegistry(JSON.stringify(data));
  project.catalog = await readCatalog(tree);
  return registryIndex(project);
}

export async function openTree(tree: SourceTree): Promise<ProjectIndex> {
  if (tree.paths.includes('builder.kedro.json')) return registryIndex(readRegistry(await tree.read('builder.kedro.json')));
  if (!tree.paths.includes('pyproject.toml')) throw new Error('Choose the project folder containing pyproject.toml.');
  const manifest = toml(await tree.read('pyproject.toml')) as { tool?: { kedro?: {
    package_name?: string; project_name?: string; source_dir?: string;
  } } };
  const kedro = manifest.tool?.kedro;
  if (!kedro?.package_name) throw new Error('This pyproject.toml has no tool.kedro.package_name.');
  const src = (kedro.source_dir ?? 'src').replace(/^\.\//, '').replace(/\/$/, '');
  const packagePath = (src ? src + '/' : '') + kedro.package_name.replaceAll('.', '/');
  if (tree.paths.includes(packagePath + '/pipeline_registry.py')) return resolveRegistry(tree, src);
  const prefix = packagePath + '/pipelines/';
  const modules = new Map<string, string>();
  const suffix = '/pipeline.py';
  for (const path of tree.paths) {
    if (path.startsWith(prefix) && path.endsWith(suffix)) {
      modules.set(path.slice(prefix.length, -suffix.length).replaceAll('/', '.'), path);
    }
  }
  if (!modules.size) throw new Error('No pipeline modules were found. ' + registryHint);
  const name = kedro.project_name || kedro.package_name;
  const packageName = kedro.package_name;
  return {
    name, description: 'Pipeline modules', choices: [...modules.keys()].sort(),
    async load(choice) {
      const path = modules.get(choice);
      if (!path) throw new Error('Select a pipeline module.');
      const nodes = await readPipeline(tree, path, src);
      const catalog = await readCatalog(tree);
      const pipeline = { name: choice, nodes };
      return { project: { format: 'kedro-builder/v1', name, packageName, catalog, pipelines: [pipeline] }, pipeline };
    },
  };
}
