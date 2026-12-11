import { parser } from '@lezer/python';
import type { SyntaxNode } from '@lezer/common';
import type { SourceNode } from './model';
import type { SourceTree } from './sources';

function children(node: SyntaxNode) {
  const values: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) values.push(child);
  return values;
}

function read(node: SyntaxNode, code: string) {
  return code.slice(node.from, node.to);
}

function fail(): never {
  throw new Error('This pipeline is assembled in Python. Use its registered graph.');
}

function items(node: SyntaxNode) {
  return children(node).filter(c => !['(', ')', '[', ']', '{', '}', ',', 'Comment', ':'].includes(c.name));
}

function callArguments(node: SyntaxNode, code: string, names: string[]) {
  const parts = items(node.getChild('ArgList') ?? fail());
  const result = new Map<string, SyntaxNode>();
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i + 1]?.name === 'AssignOp') {
      result.set(read(parts[i], code), parts[i + 2] ?? fail());
      i += 2;
    } else {
      result.set(names[pos++] ?? fail(), parts[i]);
    }
  }
  return result;
}

function literal(node: SyntaxNode, code: string) {
  const raw = read(node, code);
  // Kedro names are normally plain identifiers, namespaces or parameter references.
  // Leave evaluated or escaped Python strings to Kedro itself.
  if (node.name !== 'String' || !/^(['"])([^'"\\\n]*)\1$/.test(raw)) return fail();
  return raw.slice(1, -1);
}

function ports(node: SyntaxNode, code: string): string[] {
  if (node.name === 'None') return [];
  if (node.name === 'String') return [literal(node, code)];
  if (node.name === 'ArrayExpression') return items(node).map(item => literal(item, code));
  if (node.name === 'DictionaryExpression') {
    const pairs = items(node).map(item => literal(item, code));
    return pairs.filter((_, index) => index % 2 === 1);
  }
  return fail();
}

function definitions(code: string) {
  const root = parser.parse(code).topNode;
  const defs = new Map<string, { definition: SyntaxNode; source: string }>();
  for (const statement of children(root)) {
    const def = statement.name === 'DecoratedStatement' ? statement.getChild('FunctionDefinition') : statement;
    if (def?.name === 'FunctionDefinition') {
      defs.set(read(def.getChild('VariableName') ?? fail(), code), { definition: def, source: read(statement, code).trimEnd() });
    }
  }
  return { root, defs };
}

function imports(root: SyntaxNode, code: string) {
  const result = new Map<string, string>();
  for (const statement of root.getChildren('ImportStatement')) {
    const text = read(statement, code).replace(/#[^\n]*/g, '').replace(/[()\n]/g, ' ');
    const from = /^from\s+([\w.]+)\s+import\s+(.+)$/.exec(text.trim());
    if (!from) continue;
    for (const raw of from[2].split(',')) {
      const match = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(raw.trim());
      if (match) result.set(match[2] ?? match[1], from[1] + (from[1].endsWith('.') ? '' : '.') + match[1]);
    }
  }
  return result;
}

function moduleFile(module: string, path: string, src: string) {
  const relative = module.match(/^\.+/)?.[0].length ?? 0;
  const base = relative ? path.split('/').slice(0, -relative).join('/') : src;
  return base + '/' + module.slice(relative).split('.').join('/') + '.py';
}

// Interpret only a literal native node list. Real Kedro handles factory calls,
// conditionals, namespaces and composed registries via the registry file.
export async function readPipeline(tree: SourceTree, path: string, src: string): Promise<SourceNode[]> {
  const code = await tree.read(path);
  const { root, defs } = definitions(code);
  const bindings = imports(root, code);
  const resolveName = (value: string) => {
    const [head, ...tail] = value.split('.');
    return [bindings.get(head) ?? head, ...tail].join('.');
  };
  const factory = defs.get('create_pipeline')?.definition ?? fail();
  const statements = children(factory.getChild('Body') ?? fail()).filter(n =>
    n.name !== ':' && n.name !== 'Comment' && !(n.name === 'ExpressionStatement' && n.firstChild?.name === 'String'));
  if (statements.length !== 1 || statements[0].name !== 'ReturnStatement') return fail();
  const pipeline = statements[0].getChild('CallExpression') ?? fail();
  const constructor = resolveName(read(pipeline.firstChild ?? fail(), code));
  if (!/^kedro\.pipeline(?:\.(?:modular_pipeline|pipeline))?\.(?:pipeline|Pipeline)$/.test(constructor)) return fail();
  const pipelineArgs = callArguments(pipeline, code, ['nodes']);
  if (pipelineArgs.size !== 1) return fail();
  const list = pipelineArgs.get('nodes') ?? fail();
  if (list.name !== 'ArrayExpression') return fail();
  const modules = new Map<string, ReturnType<typeof definitions>>();
  const nodes: SourceNode[] = [];
  for (const call of items(list)) {
    if (call.name !== 'CallExpression') return fail();
    if (!/^kedro\.pipeline(?:\.node)?\.(?:Node|node)$/.test(resolveName(read(call.firstChild ?? fail(), code)))) return fail();
    const fields = callArguments(call, code, ['func', 'inputs', 'outputs']);
    if (fields.has('namespace')) return fail();
    const func = read(fields.get('func') ?? fail(), code);
    const qualified = resolveName(func);
    const dot = qualified.lastIndexOf('.');
    const fn = qualified.slice(dot + 1);
    let source = defs.get(func)?.source;
    if (!source && dot >= 0) {
      const module = qualified.slice(0, dot);
      const file = moduleFile(module, path, src);
      if (tree.paths.includes(file)) {
        if (!modules.has(file)) modules.set(file, definitions(await tree.read(file)));
        source = modules.get(file)?.defs.get(fn)?.source;
      }
    }
    if (!source) return fail();
    const name = fields.get('name');
    nodes.push({
      name: name ? literal(name, code) : fn, functionCode: source,
      inputs: ports(fields.get('inputs') ?? fail(), code), outputs: ports(fields.get('outputs') ?? fail(), code),
      tags: [],
    });
  }
  return nodes;
}
