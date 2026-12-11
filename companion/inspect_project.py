"""Discover Python callables using AST only: never import submitted modules."""
import ast
import keyword
from pathlib import PurePosixPath
import tomllib

MAX_SOURCE_BYTES = 2_000_000
IGNORED = {'.git', '.venv', 'venv', 'node_modules', '__pycache__', 'tests', 'test'}


def safe_path(value):
    path = PurePosixPath(value)
    if not value or '\\' in value or path.is_absolute() or any(part in ('..', '.') for part in value.split('/')):
        raise ValueError(f'Invalid relative path: {value}')
    if any(part.startswith('.') for part in path.parts):
        raise ValueError(f'Hidden paths are not imported: {value}')
    return path


def inspect_project(files, source_root='src'):
    if not isinstance(files, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in files.items()):
        raise ValueError('files must map relative paths to text')
    if sum(len(value.encode()) for value in files.values()) > MAX_SOURCE_BYTES:
        raise ValueError('Source exceeds the 2 MB import limit')
    root = source_root.strip('/')
    if root: safe_path(root)
    sources, components, diagnostics, dependencies = {}, [], [], []
    metadata = files.get('pyproject.toml')
    if metadata:
        try:
            dependencies = tomllib.loads(metadata).get('project', {}).get('dependencies', [])
            if not isinstance(dependencies, list) or not all(isinstance(item, str) for item in dependencies):
                dependencies = []
        except tomllib.TOMLDecodeError as error:
            diagnostics.append(f'pyproject.toml: {error}')
    for original, content in sorted(files.items()):
        path = safe_path(original)
        if any(part in IGNORED for part in path.parts): continue
        if root and not original.startswith(root + '/'): continue
        relative = original[len(root) + 1:] if root else original
        if not relative.endswith('.py'): continue
        parts = list(PurePosixPath(relative).with_suffix('').parts)
        if parts[-1] == '__init__': parts.pop()
        if not parts or any(not part.isidentifier() or keyword.iskeyword(part) for part in parts):
            diagnostics.append(f'{original}: not an importable module path; provide a Python wrapper.')
            continue
        sources[relative] = content
        try: tree = ast.parse(content, filename=original)
        except SyntaxError as error:
            diagnostics.append(f'{original}:{error.lineno}: {error.msg}')
            continue
        module = '.'.join(parts)
        declarations = []
        for item in tree.body:
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                declarations.append((item, item.name, False))
            elif isinstance(item, ast.ClassDef):
                for method in item.body:
                    if isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef)) and not method.name.startswith('_'):
                        is_static = any(isinstance(decorator, ast.Name) and decorator.id == 'staticmethod' for decorator in method.decorator_list)
                        declarations.append((method, f'{item.name}.{method.name}', not is_static))
        for function, name, needs_instance in declarations:
            if function.name.startswith('_'): continue
            positional = function.args.posonlyargs + function.args.args
            required_count = len(positional) - len(function.args.defaults)
            arguments = [dict(name=argument.arg, kind='positional_only' if index < len(function.args.posonlyargs) else 'positional', required=index < required_count) for index, argument in enumerate(positional)]
            arguments += [dict(name=argument.arg, kind='keyword_only', required=default is None) for argument, default in zip(function.args.kwonlyargs, function.args.kw_defaults)]
            reasons = []
            if needs_instance: reasons.append('Expose an instance/class method through a top-level function that constructs or loads its instance.')
            if isinstance(function, ast.AsyncFunctionDef): reasons.append('Expose async code through a synchronous wrapper.')
            if function.args.vararg or function.args.kwarg: reasons.append('Expose variadic arguments through a function with explicit parameters.')
            components.append(dict(reference=f'{module}:{name}', name=name, path=relative, line=function.lineno,
                                   documentation=ast.get_docstring(function) or '', signature=f'{name}({ast.unparse(function.args)})',
                                   arguments=arguments, supported=not reasons, reason=' '.join(reasons)))
    if not sources: diagnostics.append('No Python modules found. Check the source root (use an empty root for a flat project).')
    result = dict(files=sources, components=components, dependencies=dependencies, diagnostics=diagnostics)
    if metadata:
        try:
            kedro = tomllib.loads(metadata).get('tool', {}).get('kedro', {})
            if kedro.get('package_name'):
                from .registry import resolve_registry, HINT
                try: result['registry'] = resolve_registry(files)
                except (ValueError, TypeError, KeyError, SyntaxError, RecursionError) as error:
                    result['registry_error'] = f'{error} {HINT}'
        except tomllib.TOMLDecodeError:
            pass  # Already included in the discovery diagnostics.
    return result
