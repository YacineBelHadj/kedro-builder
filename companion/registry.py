"""Resolve declarative registry composition without importing project code.

This is a bounded AST interpreter, not eval/exec. Only explicit graph operations
and a small set of pure Python operations are allowed. Kedro itself implements
node validation, graph selection, union, parameter mapping, and namespaces.
Unsupported Python requires a runtime snapshot from the project's environment.
"""
import ast
import functools
import inspect
import operator
import textwrap
import tomllib
from dataclasses import dataclass

from .inspect_project import MAX_SOURCE_BYTES, safe_path

HINT = 'Use a runtime registry snapshot from tools/inspect_project.py for unsupported dynamic Python.'


class RegistryError(ValueError):
    pass


@dataclass(frozen=True)
class Module:
    name: str


class Function:
    """An inert node callable: signature and source, never its implementation."""
    def __init__(self, module, definition, source):
        self.module, self.definition, self.source = module, definition, source
        self.__name__ = definition.name
        self.__qualname__ = definition.name
        self.__module__ = module
        arguments = definition.args
        positional = arguments.posonlyargs + arguments.args
        defaults = [inspect.Parameter.empty] * (len(positional) - len(arguments.defaults)) + [None] * len(arguments.defaults)
        parameters = [inspect.Parameter(arg.arg, inspect.Parameter.POSITIONAL_ONLY if i < len(arguments.posonlyargs)
                                        else inspect.Parameter.POSITIONAL_OR_KEYWORD, default=defaults[i])
                      for i, arg in enumerate(positional)]
        if arguments.vararg: parameters.append(inspect.Parameter(arguments.vararg.arg, inspect.Parameter.VAR_POSITIONAL))
        parameters += [inspect.Parameter(arg.arg, inspect.Parameter.KEYWORD_ONLY,
                                         default=inspect.Parameter.empty if default is None else None)
                       for arg, default in zip(arguments.kwonlyargs, arguments.kw_defaults)]
        if arguments.kwarg: parameters.append(inspect.Parameter(arguments.kwarg.arg, inspect.Parameter.VAR_KEYWORD))
        self._signature = inspect.Signature(parameters)

    @property
    def __signature__(self):
        return self._signature

    def __call__(self, *args, **kwargs):
        raise RegistryError('Node implementations cannot run during source inspection.')


class Returned(Exception):
    def __init__(self, value): self.value = value


class Resolver:
    def __init__(self, files, source_root, package):
        try:
            from kedro.pipeline import Pipeline, node, pipeline
        except ImportError as error:
            raise RegistryError('Install registry support in the companion environment: python -m pip install -r companion/requirements.txt') from error
        self.Pipeline = Pipeline
        self.files, self.root = files, source_root.rstrip('/')
        self.package = package
        self.modules, self.cache, self.resolving = {}, {}, set()
        self.steps, self.depth = 0, 0
        self.safe_calls = {
            'kedro.pipeline.Pipeline': Pipeline, 'kedro.pipeline.node': node,
            'kedro.pipeline.pipeline': pipeline,
            'functools.partial': functools.partial, 'functools.update_wrapper': functools.update_wrapper,
            'inspect.signature': inspect.signature,
            'kedro.framework.project.find_pipelines': self.find_pipelines,
        }
        self.builtins = {name: function for name, function in {
            'sum': sum, 'list': list, 'tuple': tuple, 'set': set, 'dict': dict,
            'len': len, 'sorted': sorted, 'enumerate': enumerate, 'zip': zip,
        }.items()}

    def find_pipelines(self, raise_errors=False, pipelines_to_find=None):
        # Fail visibly on unsupported factories instead of silently omitting graphs.
        result = {}
        requested = None if pipelines_to_find is None or '__default__' in pipelines_to_find else set(pipelines_to_find)
        if requested is None:
            module = self.package + '.pipeline'
            result['__default__'] = self.invoke(self.lookup(module, 'create_pipeline'), [], {}) if self.path(module) else self.Pipeline([])
        prefix = (self.root + '/' if self.root else '') + self.package.replace('.', '/') + '/pipelines/'
        names = {path[len(prefix):].split('/')[0] for path in self.files if path.startswith(prefix) and '/' in path[len(prefix):]}
        for name in sorted(names):
            if requested is not None and name not in requested: continue
            module = self.package + '.pipelines.' + name
            result[name] = self.invoke(self.lookup(module, 'create_pipeline'), [], {})
        if requested and requested - names: raise RegistryError('Requested pipelines were not found.')
        return result

    def tick(self):
        self.steps += 1
        if self.steps > 30000: raise RegistryError('Registry exceeds the source-inspection operation limit.')

    def path(self, module):
        prefix = (self.root + '/' if self.root else '') + module.replace('.', '/')
        for path in (prefix + '.py', prefix + '/__init__.py'):
            if path in self.files: return path
        return None

    def definitions(self, module):
        if module in self.modules: return self.modules[module]
        path = self.path(module)
        if not path: raise RegistryError(f'Cannot inspect external module {module}.')
        code = self.files[path]
        tree = ast.parse(code, filename=path)
        definitions = {}
        package = module.split('.') if path.endswith('/__init__.py') else module.split('.')[:-1]
        for statement in tree.body:
            if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
                start = min([statement.lineno] + [item.lineno for item in statement.decorator_list])
                source = textwrap.dedent('\n'.join(code.splitlines()[start - 1:statement.end_lineno]))
                definitions[statement.name] = Function(module, statement, source)
            elif isinstance(statement, ast.ImportFrom):
                base = package[:len(package) - statement.level + 1] if statement.level else []
                origin = '.'.join(base + ([statement.module] if statement.module else []))
                for alias in statement.names:
                    if alias.name == '*': raise RegistryError(f'{path}: wildcard imports need a runtime snapshot.')
                    definitions[alias.asname or alias.name] = ('import', origin, alias.name)
            elif isinstance(statement, ast.Import):
                for alias in statement.names:
                    definitions[alias.asname or alias.name.split('.')[0]] = Module(alias.name if alias.asname else alias.name.split('.')[0])
            elif isinstance(statement, ast.Assign):
                for target in statement.targets:
                    if isinstance(target, ast.Name): definitions[target.id] = ('value', statement.value)
            elif isinstance(statement, ast.AnnAssign) and isinstance(statement.target, ast.Name) and statement.value:
                definitions[statement.target.id] = ('value', statement.value)
            elif isinstance(statement, (ast.If, ast.For, ast.While, ast.Try, ast.With)):
                for child in ast.walk(statement):
                    if isinstance(child, ast.Name) and isinstance(child.ctx, ast.Store):
                        definitions[child.id] = ('unsupported', 'Module-level control flow needs a runtime snapshot.')
        # Module-level executable statements are not run; values are resolved lazily.
        self.modules[module] = definitions
        return definitions

    def lookup(self, module, name):
        qualified = f'{module}.{name}'
        if qualified in self.safe_calls: return self.safe_calls[qualified]
        if qualified in self.cache: return self.cache[qualified]
        if qualified in self.resolving: raise RegistryError(f'Circular registry binding: {qualified}')
        if not self.path(module):
            if self.path(qualified): return Module(qualified)
            raise RegistryError(f'Unsupported external binding {qualified}.')
        definitions = self.definitions(module)
        if name not in definitions:
            if self.path(qualified): return Module(qualified)
            raise RegistryError(f'Unknown registry binding {qualified}.')
        self.resolving.add(qualified)
        try:
            value = definitions[name]
            if isinstance(value, tuple):
                if value[0] == 'import': value = self.lookup(value[1], value[2])
                elif value[0] == 'unsupported': raise RegistryError(value[1])
                else: value = self.expression(value[1], {}, module)
            self.cache[qualified] = value
            return value
        finally: self.resolving.remove(qualified)

    def attribute(self, value, name):
        if isinstance(value, Module):
            if self.path(f'{value.name}.{name}'): return Module(f'{value.name}.{name}')
            return self.lookup(value.name, name)
        allowed = {dict: {'values', 'items', 'keys', 'get', 'update'}, list: {'append', 'extend'},
                   set: {'add', 'update'}, str: {'startswith', 'endswith'}}
        if isinstance(value, self.Pipeline) and name in {
            'inputs', 'outputs', 'all_inputs', 'all_outputs', 'datasets', 'nodes',
            'from_inputs', 'to_outputs', 'from_nodes', 'to_nodes', 'only_nodes',
            'only_nodes_with_tags', 'only_nodes_with_inputs', 'only_nodes_with_outputs',
        }: return getattr(value, name)
        if name in allowed.get(type(value), set()): return getattr(value, name)
        raise RegistryError(f'Unsupported attribute {name}.')

    def invoke(self, function, args, kwargs):
        self.tick()
        if isinstance(function, Function):
            if self.depth >= 40: raise RegistryError('Registry exceeds the factory recursion limit.')
            definition = function.definition
            if isinstance(definition, ast.AsyncFunctionDef) or definition.decorator_list:
                raise RegistryError(f'Decorated/async factory {function.__name__} needs a runtime snapshot.')
            bound = function.__signature__.bind(*args, **kwargs)
            local = dict(bound.arguments)
            positional = definition.args.posonlyargs + definition.args.args
            for argument, default in zip(positional[-len(definition.args.defaults):], definition.args.defaults):
                if argument.arg not in local: local[argument.arg] = self.expression(default, {}, function.module)
            for argument, default in zip(definition.args.kwonlyargs, definition.args.kw_defaults):
                if argument.arg not in local and default is not None: local[argument.arg] = self.expression(default, {}, function.module)
            if definition.args.vararg: local.setdefault(definition.args.vararg.arg, ())
            if definition.args.kwarg: local.setdefault(definition.args.kwarg.arg, {})
            self.depth += 1
            try:
                self.statements(definition.body, local, function.module)
            except Returned as result: return result.value
            finally: self.depth -= 1
            return None
        # Callables can only come from the explicit allowlist/attribute gate.
        if not callable(function): raise RegistryError('Unsupported registry call.')
        value = function(*args, **kwargs)
        owner = getattr(function, '__self__', None)
        if isinstance(owner, (list, dict, set)) and len(owner) > 5000: raise RegistryError('Registry collection limit exceeded.')
        if isinstance(value, (list, tuple, dict, set)) and len(value) > 5000: raise RegistryError('Registry collection limit exceeded.')
        if isinstance(value, self.Pipeline) and len(value.nodes) > 2000: raise RegistryError('Pipeline exceeds the 2000-node preview limit.')
        return value

    def assign(self, target, value, local, module):
        if isinstance(target, ast.Name): local[target.id] = value
        elif isinstance(target, (ast.Tuple, ast.List)):
            values = list(value)
            if len(values) != len(target.elts): raise RegistryError('Unpacking length mismatch.')
            for item, entry in zip(target.elts, values): self.assign(item, entry, local, module)
        elif isinstance(target, ast.Subscript):
            owner = self.expression(target.value, local, module)
            if not isinstance(owner, (dict, list)): raise RegistryError('Unsupported assignment target.')
            owner[self.expression(target.slice, local, module)] = value
        elif isinstance(target, ast.Attribute) and target.attr == '__signature__':
            owner = self.expression(target.value, local, module)
            if not isinstance(owner, functools.partial) or not isinstance(value, inspect.Signature):
                raise RegistryError('Only partial signature metadata can be assigned.')
            owner.__signature__ = value
        else: raise RegistryError('Unsupported registry assignment.')

    def statements(self, statements, local, module):
        for statement in statements:
            self.tick()
            try:
                if isinstance(statement, ast.Return): raise Returned(self.expression(statement.value, local, module))
                if isinstance(statement, ast.Assign):
                    value = self.expression(statement.value, local, module)
                    for target in statement.targets: self.assign(target, value, local, module)
                elif isinstance(statement, ast.AnnAssign): self.assign(statement.target, self.expression(statement.value, local, module), local, module)
                elif isinstance(statement, ast.Expr): self.expression(statement.value, local, module)
                elif isinstance(statement, ast.If): self.statements(statement.body if self.expression(statement.test, local, module) else statement.orelse, local, module)
                elif isinstance(statement, ast.For):
                    for value in self.expression(statement.iter, local, module):
                        self.tick()
                        self.assign(statement.target, value, local, module)
                        self.statements(statement.body, local, module)
                    self.statements(statement.orelse, local, module)
                elif isinstance(statement, ast.Pass): pass
                else: raise RegistryError(f'Unsupported statement {type(statement).__name__}.')
            except Returned: raise
            except (ValueError, TypeError, KeyError, AttributeError) as error:
                raise RegistryError(f'{self.path(module)}:{statement.lineno}: {error}') from error

    def expression(self, expression, local, module):
        self.tick()
        if expression is None: return None
        if isinstance(expression, ast.Constant): return expression.value
        if isinstance(expression, ast.Name):
            if expression.id in local: return local[expression.id]
            if expression.id in self.definitions(module): return self.lookup(module, expression.id)
            if expression.id in self.builtins: return self.builtins[expression.id]
            raise RegistryError(f'Unknown name {expression.id}.')
        if isinstance(expression, ast.Attribute): return self.attribute(self.expression(expression.value, local, module), expression.attr)
        if isinstance(expression, (ast.List, ast.Tuple, ast.Set)):
            values = []
            for item in expression.elts:
                if isinstance(item, ast.Starred): values.extend(self.expression(item.value, local, module))
                else: values.append(self.expression(item, local, module))
            return {ast.List: list, ast.Tuple: tuple, ast.Set: set}[type(expression)](values)
        if isinstance(expression, ast.Dict):
            values = {}
            for key, value in zip(expression.keys, expression.values):
                if key is None: values.update(self.expression(value, local, module))
                else: values[self.expression(key, local, module)] = self.expression(value, local, module)
            return values
        if isinstance(expression, ast.Subscript): return self.expression(expression.value, local, module)[self.expression(expression.slice, local, module)]
        if isinstance(expression, ast.Slice): return slice(*(self.expression(part, local, module) for part in (expression.lower, expression.upper, expression.step)))
        if isinstance(expression, ast.JoinedStr): return ''.join(str(self.expression(item.value, local, module)) if isinstance(item, ast.FormattedValue) else item.value for item in expression.values)
        if isinstance(expression, ast.Call):
            args, kwargs = [], {}
            for argument in expression.args:
                if isinstance(argument, ast.Starred): args.extend(self.expression(argument.value, local, module))
                else: args.append(self.expression(argument, local, module))
            for keyword in expression.keywords:
                value = self.expression(keyword.value, local, module)
                if keyword.arg is None: kwargs.update(value)
                else: kwargs[keyword.arg] = value
            return self.invoke(self.expression(expression.func, local, module), args, kwargs)
        if isinstance(expression, ast.BinOp):
            left, right = self.expression(expression.left, local, module), self.expression(expression.right, local, module)
            operation = {ast.Add: operator.add, ast.Sub: operator.sub, ast.BitOr: operator.or_, ast.BitAnd: operator.and_}.get(type(expression.op))
            if not operation: raise RegistryError('Unsupported registry operator.')
            if isinstance(left, (list, tuple, str)) and len(left) + len(right) > 5000: raise RegistryError('Registry collection limit exceeded.')
            return operation(left, right)
        if isinstance(expression, ast.Compare):
            left = self.expression(expression.left, local, module)
            operators = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt, ast.LtE: operator.le,
                         ast.Gt: operator.gt, ast.GtE: operator.ge, ast.In: lambda a, b: a in b, ast.NotIn: lambda a, b: a not in b,
                         ast.Is: operator.is_, ast.IsNot: operator.is_not}
            for operation, comparator in zip(expression.ops, expression.comparators):
                right = self.expression(comparator, local, module)
                if not operators[type(operation)](left, right): return False
                left = right
            return True
        if isinstance(expression, ast.UnaryOp):
            value = self.expression(expression.operand, local, module)
            if isinstance(expression.op, ast.Not): return not value
            if isinstance(expression.op, ast.USub): return -value
        if isinstance(expression, ast.IfExp): return self.expression(expression.body if self.expression(expression.test, local, module) else expression.orelse, local, module)
        if isinstance(expression, ast.BoolOp):
            value = None
            for item in expression.values:
                value = self.expression(item, local, module)
                if isinstance(expression.op, ast.And) and not value or isinstance(expression.op, ast.Or) and value: break
            return value
        if isinstance(expression, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            values = []
            def visit(index, scope):
                self.tick()
                if len(values) > 5000: raise RegistryError('Registry collection limit exceeded.')
                if index == len(expression.generators):
                    values.append((self.expression(expression.key, scope, module), self.expression(expression.value, scope, module))
                                  if isinstance(expression, ast.DictComp) else self.expression(expression.elt, scope, module))
                    return
                generator = expression.generators[index]
                if generator.is_async: raise RegistryError('Async comprehensions need a runtime snapshot.')
                for value in self.expression(generator.iter, scope, module):
                    nested = dict(scope)
                    self.assign(generator.target, value, nested, module)
                    if all(self.expression(test, nested, module) for test in generator.ifs): visit(index + 1, nested)
            visit(0, dict(local))
            return dict(values) if isinstance(expression, ast.DictComp) else set(values) if isinstance(expression, ast.SetComp) else values
        raise RegistryError(f'Unsupported expression {type(expression).__name__}.')


def resolve_registry(files):
    if not isinstance(files, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in files.items()):
        raise RegistryError('files must map relative paths to text')
    if sum(len(value.encode()) for value in files.values()) > MAX_SOURCE_BYTES: raise RegistryError('Source exceeds the 2 MB import limit')
    for path in files: safe_path(path)
    metadata = tomllib.loads(files.get('pyproject.toml', '')).get('tool', {}).get('kedro', {})
    package = metadata.get('package_name')
    if not package: raise RegistryError('This project has no tool.kedro.package_name.')
    root = metadata.get('source_dir', 'src').removeprefix('./').strip('/')
    if root: safe_path(root)
    resolver = Resolver(files, root, package)
    registry = resolver.invoke(resolver.lookup(package + '.pipeline_registry', 'register_pipelines'), [], {})
    if not isinstance(registry, dict) or not registry: raise RegistryError('register_pipelines() must return a non-empty dictionary.')
    pipelines = []
    for name, graph in registry.items():
        if not isinstance(name, str) or not isinstance(graph, resolver.Pipeline): raise RegistryError('Each registry entry must be a named Kedro Pipeline.')
        if len(graph.nodes) > 2000: raise RegistryError('Pipeline exceeds the 2000-node preview limit.')
        nodes = []
        for node in graph.nodes:
            function, bound = node.func, {}
            if isinstance(function, functools.partial):
                bound = {'args': list(function.args), 'kwargs': function.keywords or {}}
                function = function.func
            entry = dict(name=node.name, inputs=node.inputs, outputs=node.outputs, tags=sorted(node.tags), namespace=node.namespace)
            if isinstance(function, Function):
                entry.update(functionRef=f'{function.module}:{function.__name__}', functionCode=function.source)
            if bound: entry['boundArguments'] = bound
            nodes.append(entry)
        pipelines.append(dict(name=name, nodes=nodes))
    return dict(format='kedro-builder/v1', name=metadata.get('project_name', package), packageName=package,
                catalog={}, pipelines=pipelines, resolution='source')
