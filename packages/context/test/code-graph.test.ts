import { describe, expect, it } from 'vitest';
import { buildHierarchicalCodeGraph, detectCodeGraphLanguage, diffCodeGraphs } from '@momonga/context';

describe('hierarchical code graph and symbol delta engine', () => {
  it('extracts multi-language structural symbols, cross-module edges, and achieves strong token reduction', () => {
    const graph = buildHierarchicalCodeGraph([
      {
        path: 'src/math.ts',
        content: [
          'export interface Vector2 {',
          '  readonly x: number;',
          '  readonly y: number;',
          '}',
          '',
          'export function dotProduct(left: Vector2, right: Vector2): number {',
          '  const lx = left.x;',
          '  const ly = left.y;',
          '  const rx = right.x;',
          '  const ry = right.y;',
          '  return lx * rx + ly * ry;',
          '}',
          '',
          'const internalEpsilon = 1e-9;',
          'function normalizeHelper(v: number): number {',
          '  return Math.abs(v) < internalEpsilon ? 0 : v;',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/geometry.ts',
        content: [
          "import { dotProduct, type Vector2 } from './math.js';",
          '',
          'export class Ray {',
          '  origin: Vector2;',
          '  direction: Vector2;',
          '  constructor(origin: Vector2, direction: Vector2) {',
          '    this.origin = origin;',
          '    this.direction = direction;',
          '  }',
          '  project(point: Vector2): number {',
          '    const dx = point.x - this.origin.x;',
          '    const dy = point.y - this.origin.y;',
          '    return dotProduct({ x: dx, y: dy }, this.direction);',
          '  }',
          '  private validate(): boolean {',
          '    return Number.isFinite(this.origin.x) && Number.isFinite(this.origin.y);',
          '  }',
          '}',
        ].join('\n'),
      },
      {
        path: 'worker/engine.py',
        content: [
          'class PipelineRunner:',
          '    def execute(self, batch_size: int) -> int:',
          '        total = 0',
          '        for idx in range(batch_size):',
          '            total += idx * 2',
          '        return total',
          '',
          '    def _cleanup(self) -> None:',
          '        pass',
          '',
          'def boot_worker(seed: int) -> PipelineRunner:',
          '    return PipelineRunner()',
        ].join('\n'),
      },
      {
        path: 'native/core.rs',
        content: [
          'pub struct TensorShape {',
          '    pub dims: Vec<usize>,',
          '}',
          '',
          'impl TensorShape {',
          '    pub fn rank(&self) -> usize {',
          '        self.dims.len()',
          '    }',
          '    fn check_non_empty(&self) -> bool {',
          '        !self.dims.is_empty()',
          '    }',
          '}',
          '',
          'pub fn total_elements(shape: &TensorShape) -> usize {',
          '    shape.dims.iter().product()',
          '}',
        ].join('\n'),
      },
      {
        path: 'cmd/server.go',
        content: [
          'package main',
          '',
          'type ServerConfig struct {',
          '    Port int',
          '}',
          '',
          'func StartServer(cfg ServerConfig) error {',
          '    return nil',
          '}',
          '',
          'func internalHealth() bool {',
          '    return true',
          '}',
        ].join('\n'),
      },
    ]);

    expect(detectCodeGraphLanguage('src/math.ts')).toBe('typescript');
    expect(detectCodeGraphLanguage('worker/engine.py')).toBe('python');
    expect(detectCodeGraphLanguage('native/core.rs')).toBe('rust');
    expect(detectCodeGraphLanguage('cmd/server.go')).toBe('go');
    expect(detectCodeGraphLanguage('README.md')).toBeUndefined();

    expect(graph.scannedFilesCount).toBe(5);
    expect(graph.edges).toContainEqual({
      from: 'src/geometry.ts',
      to: 'src/math.ts',
      specifier: './math.js',
      resolved: true,
      symbols: ['Vector2', 'dotProduct'],
    });

    const mathMod = graph.modules.find((m) => m.path === 'src/math.ts')!;
    expect(mathMod.importers).toEqual(['src/geometry.ts']);
    expect(mathMod.symbols.map((s) => `${s.name}:${s.exported}`)).toEqual([
      'Vector2:true',
      'dotProduct:true',
      'internalEpsilon:false',
      'normalizeHelper:false',
    ]);

    const rustMod = graph.modules.find((m) => m.path === 'native/core.rs')!;
    expect(rustMod.symbols.map((s) => `${s.name}:${s.kind}:${s.exported}`)).toEqual([
      'TensorShape:struct:true',
      'TensorShape.rank:method:true',
      'TensorShape.check_non_empty:method:false',
      'total_elements:function:true',
    ]);

    const pyMod = graph.modules.find((m) => m.path === 'worker/engine.py')!;
    expect(pyMod.symbols.map((s) => `${s.name}:${s.kind}:${s.exported}`)).toEqual([
      'PipelineRunner:class:true',
      'PipelineRunner.execute:method:true',
      'PipelineRunner._cleanup:method:false',
      'boot_worker:function:true',
    ]);

    const goMod = graph.modules.find((m) => m.path === 'cmd/server.go')!;
    expect(goMod.symbols.map((s) => `${s.name}:${s.kind}:${s.exported}`)).toEqual([
      'ServerConfig:struct:true',
      'StartServer:function:true',
      'internalHealth:function:false',
    ]);

    expect(graph.skeleton).toContain('## src/geometry.ts');
    expect(graph.skeletonBytes).toBeGreaterThan(0);
  });

  it('distinguishes body-only edits from exported signature mutations during transitive reverse-importer invalidation', () => {
    const baseFiles = [
      {
        path: 'src/core.ts',
        content: [
          'export function computeScore(x: number): number {',
          '  return x * 2;',
          '}',
          'export function stableHelper(label: string): string {',
          '  return label.trim();',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/service.ts',
        content: [
          "import { computeScore } from './core.ts';",
          'export function evaluateUser(points: number): number {',
          '  return computeScore(points) + 10;',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/api.ts',
        content: [
          "import { evaluateUser } from './service.ts';",
          'export function handleRequest(points: number): string {',
          '  return String(evaluateUser(points));',
          '}',
        ].join('\n'),
      },
    ];
    const baseline = buildHierarchicalCodeGraph(baseFiles);

    const bodyOnlyEdit = buildHierarchicalCodeGraph([
      {
        path: 'src/core.ts',
        content: [
          'export function computeScore(x: number): number {',
          '  const clamped = Math.max(0, x);',
          '  return clamped * 3;',
          '}',
          'export function stableHelper(label: string): string {',
          '  return label.trim();',
          '}',
        ].join('\n'),
      },
      baseFiles[1]!,
      baseFiles[2]!,
    ]);

    const bodyDelta = diffCodeGraphs(baseline, bodyOnlyEdit, 'HEAD');
    expect(bodyDelta.modifiedModules).toEqual(['src/core.ts']);
    expect(bodyDelta.unchangedModulesCount).toBe(2);
    expect(bodyDelta.mutatedSymbols).toEqual([
      {
        modulePath: 'src/core.ts',
        symbolName: 'computeScore',
        kind: 'function',
        exported: true,
        change: 'body_changed',
      },
    ]);
    expect(bodyDelta.cachedSymbolsReusedCount).toBe(3);
    expect(bodyDelta.impactedModules).toEqual(['src/core.ts']);

    const signatureEdit = buildHierarchicalCodeGraph([
      {
        path: 'src/core.ts',
        content: [
          'export function computeScore(x: number, weight: number): number {',
          '  return x * weight;',
          '}',
          'export function stableHelper(label: string): string {',
          '  return label.trim();',
          '}',
        ].join('\n'),
      },
      baseFiles[1]!,
      baseFiles[2]!,
    ]);

    const sigDelta = diffCodeGraphs(baseline, signatureEdit, 'HEAD');
    expect(sigDelta.mutatedSymbols).toEqual([
      {
        modulePath: 'src/core.ts',
        symbolName: 'computeScore',
        kind: 'function',
        exported: true,
        change: 'signature_changed',
      },
    ]);
    expect(sigDelta.impactedModules).toEqual(['src/api.ts', 'src/core.ts', 'src/service.ts']);
  });
});
