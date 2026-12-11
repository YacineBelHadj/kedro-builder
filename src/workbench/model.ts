import { z } from 'zod';
import { parseDocument, stringify } from 'yaml';
import { isPythonKeyword } from '../validation/inputValidation';
import { projectSchema } from '../infrastructure/openProject/model';

const identifier = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/).refine(value => !isPythonKeyword(value), 'Python keywords are not identifiers');
const datasetName = z.string().min(1).refine(value => !/[\n\r]/.test(value), 'Use a single-line dataset name');
export const ComponentSchema = z.object({
  reference: z.string(), name: z.string(), path: z.string(), line: z.number(),
  documentation: z.string(), signature: z.string(), supported: z.boolean(), reason: z.string(),
  arguments: z.array(z.object({ name: identifier, kind: z.enum(['positional_only', 'positional', 'keyword_only']), required: z.boolean() })),
});
export const BundleSchema = z.object({
  files: z.record(z.string(), z.string()),
  components: z.array(ComponentSchema),
  dependencies: z.array(z.string()),
  diagnostics: z.array(z.string()),
  registry: projectSchema.optional(), registry_error: z.string().optional(),
});
export type SourceBundle = z.infer<typeof BundleSchema>;
export type PythonComponent = z.infer<typeof ComponentSchema>;
export const NodeSchema = z.object({
  name: identifier,
  function: z.string(),
  inputs: z.record(identifier, datasetName).default({}),
  outputs: z.union([datasetName, z.array(datasetName).min(1), z.record(z.string(), datasetName), z.null()]).default(null),
  tags: z.array(z.string().min(1)).default([]),
}).strict();
export const ManifestSchema = z.object({
  version: z.literal(1),
  project: z.object({ name: z.string().min(1), package_name: identifier }).strict(),
  dependencies: z.array(z.string().min(1)).default([]),
  default_workflow: identifier,
  parameters: z.record(z.string(), z.unknown()).default({}),
  catalog: z.record(datasetName, z.record(z.string(), z.unknown())).default({}),
  tracking: z.object({ experiment: z.string().min(1), metrics: z.array(z.string()).default([]), artifacts: z.array(z.string()).default([]) }).strict().optional(),
  workflows: z.record(identifier, z.object({ tags: z.array(z.string()).default([]), nodes: z.array(NodeSchema).min(1, 'Add at least one component to this workflow') }).strict()),
}).strict();
export type Manifest = z.infer<typeof ManifestSchema>;
export type WorkflowNode = z.infer<typeof NodeSchema>;
export const outputNames = (node: WorkflowNode): string[] => typeof node.outputs === 'string' ? [node.outputs] : Object.values(node.outputs ?? {});

export function parseManifest(yaml: string): Manifest {
  const document = parseDocument(yaml, { uniqueKeys: true });
  if (document.errors.length) throw new Error(document.errors.map(error => error.message).join('\n'));
  const result = ManifestSchema.safeParse(document.toJS({ maxAliasCount: 0 }));
  if (!result.success) throw new Error(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('\n'));
  return result.data;
}

export function validateManifest(manifest: Manifest, bundle: SourceBundle): string[] {
  const errors: string[] = [];
  errors.push(...bundle.diagnostics.filter(message => /\.py:\d+:/.test(message)));
  const components = new Map(bundle.components.map(component => [component.reference, component]));
  if (!manifest.workflows[manifest.default_workflow]) errors.push('default_workflow must name a defined workflow.');
  if (Object.keys(bundle.files).some(path => path === `${manifest.project.package_name}.py` || path.startsWith(`${manifest.project.package_name}/`))) {
    errors.push('Choose a generated package_name that differs from the imported source packages.');
  }
  for (const [name, config] of Object.entries(manifest.catalog)) {
    if (typeof config.type !== 'string') errors.push(`Catalog entry ${name} needs a dataset type.`);
  }
  for (const [stage, workflow] of Object.entries(manifest.workflows)) {
    const producers = new Map<string, string>();
    const names = new Set<string>();
    for (const node of workflow.nodes) {
      if (names.has(node.name)) errors.push(`${stage}: duplicate node ${node.name}.`);
      names.add(node.name);
      const component = components.get(node.function);
      if (!component) errors.push(`${stage}.${node.name}: function ${node.function} was not discovered.`);
      else if (!component.supported) errors.push(`${stage}.${node.name}: ${component.reason}`);
      else {
        for (const argument of component.arguments) {
          if (argument.required && !node.inputs[argument.name]) errors.push(`${stage}.${node.name}: map required argument ${argument.name}.`);
        }
        for (const argument of Object.keys(node.inputs)) {
          if (!component.arguments.some(item => item.name === argument)) errors.push(`${stage}.${node.name}: unknown argument ${argument}.`);
        }
        // Omitting an earlier positional-only default would shift subsequent values.
        let omitted = false;
        for (const argument of component.arguments.filter(item => item.kind === 'positional_only')) {
          if (!node.inputs[argument.name]) omitted = true;
          else if (omitted) errors.push(`${stage}.${node.name}: map preceding positional-only arguments before ${argument.name}.`);
        }
      }
      for (const output of outputNames(node)) {
        if (output.startsWith('params:') || output === 'parameters') errors.push(`${stage}: parameters cannot be outputs.`);
        if (producers.has(output)) errors.push(`${stage}: multiple producers for ${output}.`);
        producers.set(output, node.name);
      }
    }
    const dependencies = new Map<string, Set<string>>();
    for (const node of workflow.nodes) {
      const parents = new Set<string>();
      for (const input of Object.values(node.inputs)) {
        const producer = producers.get(input);
        if (producer) parents.add(producer);
        else if (input.startsWith('params:')) {
          const value = input.slice(7).split('.').reduce<unknown>((current, key) => current && typeof current === 'object' && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined, manifest.parameters);
          if (value === undefined) errors.push(`${stage}.${node.name}: parameter ${input} is undefined.`);
        } else if (input !== 'parameters' && !manifest.catalog[input]) errors.push(`${stage}.${node.name}: external input ${input} needs a catalog entry.`);
      }
      dependencies.set(node.name, parents);
    }
    const visited = new Set<string>();
    while (visited.size < workflow.nodes.length) {
      const ready = workflow.nodes.filter(node => !visited.has(node.name) && [...(dependencies.get(node.name) ?? [])].every(parent => visited.has(parent)));
      if (!ready.length) { errors.push(`${stage}: graph contains a cycle.`); break; }
      ready.forEach(node => visited.add(node.name));
    }
  }
  return [...new Set(errors)];
}

export function emptyManifest(dependencies: string[] = []): string {
  return stringify({ version: 1, project: { name: 'Imported workflows', package_name: 'builder_workflows' }, dependencies, default_workflow: 'training', parameters: {}, catalog: {}, workflows: { training: { tags: ['training'], nodes: [] } } });
}

/** Add a discovered function without guessing its scientific role or outputs. */
export function addComponent(yaml: string, component: PythonComponent, stage: string): string {
  const document = parseDocument(yaml);
  if (document.errors.length) throw new Error('Fix the YAML syntax before adding a component.');
  const data = document.toJS({ maxAliasCount: 0 });
  if (!data?.workflows?.[stage]?.nodes || !Array.isArray(data.workflows[stage].nodes)) throw new Error('Select a workflow with a nodes list.');
  const nodes = data.workflows[stage].nodes;
  let name = component.name.replace(/\./g, '_');
  while (nodes.some((node: { name: string }) => node.name === name)) name += '_step';
  nodes.push({ name, function: component.reference, inputs: Object.fromEntries(component.arguments.filter(argument => argument.required).map(argument => [argument.name, argument.name])), outputs: `${name}_output`, tags: [] });
  return stringify(data);
}
