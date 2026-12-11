import ast
import functools
import importlib.util
import inspect
from pathlib import Path
import tempfile
import unittest

from companion.inspect_project import inspect_project
from companion.registry import resolve_registry, RegistryError

FACTORY = '''from kedro.pipeline import Pipeline, node, pipeline
from functools import partial, update_wrapper
from inspect import signature
from .nodes import train, predict

def build(preparation, splitting, namespace, stages):
    transforms = preparation.to_outputs('prepared').from_inputs('raw')
    transforms = pipeline(transforms, parameters={'frequency': 'model.frequency'})
    result = {}
    for stage in stages:
        if stage != 'inference':
            fit = partial(train, stage=stage)
            fit.__signature__ = signature(fit)
            update_wrapper(fit, train)
            workflow = splitting + Pipeline([node(fit, 'split', 'model', name='fit')])
        else:
            workflow = Pipeline([node(predict, 'prepared', 'prediction', name='predict')])
        result[stage] = pipeline(transforms + workflow, namespace=f'{namespace}.{stage}',
                                parameters={p for p in (transforms + workflow).inputs() if p.startswith('params:')}, tags={stage})
    return result
'''
FILES = {
    'pyproject.toml': '[tool.kedro]\npackage_name="demo"\nproject_name="Registry test"',
    'src/demo/__init__.py': '',
    'src/demo/settings.py': "raise RuntimeError('settings must never execute')\nSTAGES = ('training', 'inference', 'adaptation')\n",
    'src/demo/nodes.py': "def load(): return []\ndef prepare(data, frequency): return data\ndef split(data): return data\ndef train(data, stage='training'): raise RuntimeError('training must never execute')\ndef predict(data): return data\n",
    'src/demo/prepare.py': "from kedro.pipeline import Pipeline, node\nfrom .nodes import load, prepare, predict\ndef create_pipeline():\n    return Pipeline([node(load, None, 'raw', name='load'), node(prepare, ['raw', 'params:frequency'], 'prepared', name='prepare'), node(predict, 'prepared', 'preview', name='preview')])",
    'src/demo/ml.py': "from kedro.pipeline import Pipeline, node\nfrom .nodes import split\ndef create_pipeline():\n    return Pipeline([node(split, 'prepared', 'split', name='split')])",
    'src/demo/factory.py': FACTORY,
    'src/demo/pipeline_registry.py': """from kedro.pipeline import Pipeline
from . import prepare, ml
from .factory import build
from .settings import STAGES
def register_pipelines():
    preparation = prepare.create_pipeline()
    splitting = ml.create_pipeline()
    variants = build(preparation, splitting, 'sensor', STAGES)
    return {'prepare': preparation, 'ml': splitting, 'all': sum(variants.values(), Pipeline([])),
            '__default__': variants['training'], **variants}
""",
}


@unittest.skipUnless(importlib.util.find_spec('kedro'), 'Install companion/requirements.txt for registry tests')
class RegistryTests(unittest.TestCase):
    def test_composed_registry_matches_real_kedro_factory(self):
        from kedro.pipeline import Pipeline, node, pipeline
        # Execute only this test's known fixture to obtain an independent Kedro oracle.
        scope = dict(Pipeline=Pipeline, node=node, pipeline=pipeline, partial=functools.partial,
                     update_wrapper=functools.update_wrapper, signature=inspect.signature)
        exec(FILES['src/demo/nodes.py'], scope)
        def factory(code):
            tree = ast.parse(code)
            tree.body = [statement for statement in tree.body if not isinstance(statement, ast.ImportFrom)]
            exec(compile(tree, '<test fixture>', 'exec'), scope)
        factory(FILES['src/demo/prepare.py'])
        preparation = scope['create_pipeline']()
        factory(FILES['src/demo/ml.py'])
        splitting = scope['create_pipeline']()
        factory(FACTORY)
        expected = scope['build'](preparation, splitting, 'sensor', ('training', 'inference', 'adaptation'))
        result = resolve_registry(FILES)
        graphs = {item['name']: item['nodes'] for item in result['pipelines']}
        self.assertEqual(set(graphs), {'prepare', 'ml', 'all', '__default__', 'training', 'inference', 'adaptation'})
        self.assertEqual(graphs['__default__'], graphs['training'])
        self.assertEqual(len(graphs['all']), sum(len(graphs[stage]) for stage in expected))
        for stage, graph in expected.items():
            actual = [{key: entry[key] for key in ('name', 'inputs', 'outputs', 'tags', 'namespace')} for entry in graphs[stage]]
            reference = [dict(name=item.name, inputs=item.inputs, outputs=item.outputs, tags=sorted(item.tags), namespace=item.namespace) for item in graph.nodes]
            self.assertEqual(actual, reference)
        training = graphs['training']
        self.assertEqual(training[-1]['boundArguments'], {'args': [], 'kwargs': {'stage': 'training'}})
        self.assertIn('params:model.frequency', training[0]['inputs'])
        self.assertEqual(training[0]['functionRef'], 'demo.nodes:prepare')
        self.assertEqual(inspect_project(FILES)['registry'], result)

    def test_registry_aliases_shared_nodes_and_empty_pipelines(self):
        registry = "from kedro.pipeline import Pipeline\nfrom .prepare import create_pipeline\ndef register_pipelines():\n    p = create_pipeline()\n    return {'__default__': p + p, 'empty': Pipeline([])}"
        result = resolve_registry({**FILES, 'src/demo/pipeline_registry.py': registry})
        self.assertEqual([len(item['nodes']) for item in result['pipelines']], [3, 0])

    def test_unsupported_factory_fails_without_executing_side_effects(self):
        with tempfile.TemporaryDirectory() as root:
            marker = Path(root) / 'must-not-exist'
            registry = f"def register_pipelines():\n    open({str(marker)!r}, 'w').write('unsafe')\n    return {{}}"
            source = {**FILES, 'src/demo/pipeline_registry.py': registry}
            with self.assertRaisesRegex(RegistryError, 'Unknown name open'): resolve_registry(source)
            self.assertFalse(marker.exists())
            result = inspect_project(source)
            self.assertNotIn('registry', result)
            self.assertIn('runtime', result['registry_error'])

    def test_bounds_recursive_factories_and_rejects_bad_graphs(self):
        for body, message in [
            ('return register_pipelines()', 'recursion limit'),
            ("return {'bad': 2}", 'named Kedro Pipeline'),
            ('while True: pass', 'Unsupported statement While'),
        ]:
            source = {**FILES, 'src/demo/pipeline_registry.py': f'def register_pipelines():\n    {body}'}
            with self.subTest(body=body), self.assertRaisesRegex(RegistryError, message): resolve_registry(source)

    def test_flat_layout_and_empty_default_registry(self):
        files = {path.removeprefix('src/'): code for path, code in FILES.items()}
        files['pyproject.toml'] += '\nsource_dir=""'
        self.assertEqual(len(resolve_registry(files)['pipelines']), 7)

    def test_standard_find_pipelines_registry(self):
        files = {**FILES, 'src/demo/pipeline_registry.py': "from kedro.framework.project import find_pipelines\ndef register_pipelines():\n    pipelines = find_pipelines()\n    pipelines['__default__'] = sum(pipelines.values())\n    return pipelines"}
        files['src/demo/pipelines/weather/__init__.py'] = 'from .pipeline import create_pipeline'
        files['src/demo/pipelines/weather/pipeline.py'] = FILES['src/demo/ml.py'].replace('from .nodes', 'from ...nodes')
        result = resolve_registry(files)
        self.assertEqual([item['name'] for item in result['pipelines']], ['__default__', 'weather'])
        self.assertEqual(result['pipelines'][0]['nodes'], result['pipelines'][1]['nodes'])


if __name__ == '__main__': unittest.main()
