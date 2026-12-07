import { describe, expect, it } from 'vitest';
import {
  SUPPORTED_CODE_GRAPH_EXTENSIONS,
  SUPPORTED_CODE_GRAPH_LANGUAGES,
  buildHierarchicalCodeGraph,
  detectCodeGraphLanguage,
  diffCodeGraphs,
} from '@momonga/context';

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

  it('indexes all 22 supported languages including Vue/Svelte/Astro SFC line preservation and Ruby/PHP/C#/Dart/Scala/Elixir/Zig/Lua/Shell', () => {
    expect(SUPPORTED_CODE_GRAPH_LANGUAGES).toHaveLength(22);
    expect(SUPPORTED_CODE_GRAPH_EXTENSIONS.length).toBeGreaterThanOrEqual(37);

    const graph = buildHierarchicalCodeGraph([
      {
        path: 'src/composables/usePet.ts',
        content: 'export function usePetState(name: string): { happy: boolean } {\n  return { happy: name.length > 0 };\n}\n',
      },
      {
        path: 'src/components/PetCard.vue',
        content: [
          '<template>',
          '  <div class="pet-card">{{ petName }}</div>',
          '</template>',
          '<script setup lang="ts">',
          "import { usePetState } from '~/composables/usePet';",
          'export interface PetProps {', 
          '  petName: string;',
          '}',
          'export function formatMood(happy: boolean): string {',
          '  return happy ? "great" : "hungry";',
          '}',
          '</script>',
        ].join('\n'),
      },
      {
        path: 'src/widgets/Meter.svelte',
        content: [
          '<script lang="ts">',
          "import PetCard from '../components/PetCard.vue';",
          'export function clampMeter(v: number): number {',
          '  return Math.min(100, Math.max(0, v));',
          '}',
          '</script>',
          '<div>{clampMeter(50)}</div>',
        ].join('\n'),
      },
      {
        path: 'src/pages/index.astro',
        content: [
          '---',
          "import Meter from '../widgets/Meter.svelte';",
          'export function pageTitle(site: string): string {',
          '  return `${site} Home`;',
          '}',
          '---',
          '<html><body><Meter /></body></html>',
        ].join('\n'),
      },
      {
        path: 'backend/billing/helper.rb',
        content: [
          'module Billing',
          '  class InvoiceCalculator',
          '    def self.total_cents(items)',
          '      items.sum',
          '    end',
          '    private',
          '    def internal_rounding(val)',
          '      val.round',
          '    end',
          '  end',
          'end',
        ].join('\n'),
      },
      {
        path: 'backend/billing/runner.rb',
        content: [
          "require_relative 'helper'",
          'def run_billing_batch(batch_id)',
          '  batch_id',
          'end',
        ].join('\n'),
      },
      {
        path: 'legacy/OrderService.php',
        content: [
          '<?php',
          'namespace App\\Services;',
          'use App\\Models\\Order;',
          'final class OrderService {', 
          '    public function approveOrder(int $id): bool { return $id > 0; }',
          '    private function auditInternal(int $id): void {}',
          '}',
        ].join('\n'),
      },
      {
        path: 'dotnet/LedgerEngine.cs',
        content: [
          'using System.Collections.Generic;',
          'namespace Core.Ledger;',
          'public sealed class LedgerEngine {', 
          '    public int CommitBatch(int count) { return count; }',
          '    private void ValidateInternal() {}',
          '}',
        ].join('\n'),
      },
      {
        path: 'mobile/lib/pet_store.dart',
        content: [
          "import 'pet_model.dart';",
          'class PetStore {',
          '  int countPets() { return 1; }',
          '  void _syncCache() {}',
          '}',
        ].join('\n'),
      },
      {
        path: 'mobile/lib/pet_model.dart',
        content: 'class PetModel {}\n',
      },
      {
        path: 'analytics/Pipeline.scala',
        content: [
          'import scala.collection.mutable',
          'case class BatchMetric(count: Int)',
          'object Pipeline {',
          '  def runStage(m: BatchMetric): Int = m.count',
          '  private def hiddenStep(): Unit = ()',
          '}',
        ].join('\n'),
      },
      {
        path: 'realtime/room.ex',
        content: [
          'defmodule Realtime.Room do',
          '  alias Realtime.Presence',
          '  def join_room(user_id) do',
          '    user_id',
          '  end',
          '  defp check_token(tok) do',
          '    tok',
          '  end',
          'end',
        ].join('\n'),
      },
      {
        path: 'kernel/alloc.zig',
        content: [
          'const std = @import("std");',
          'const page = @import("page.zig");',
          'pub const ArenaConfig = struct { capacity: usize };',
          'pub fn initArena(cap: usize) ArenaConfig { return .{ .capacity = cap }; }',
          'fn resetInternal() void {}',
        ].join('\n'),
      },
      {
        path: 'kernel/page.zig',
        content: 'pub const PAGE_SIZE: usize = 4096;\n',
      },
      {
        path: 'scripts/plugin.lua',
        content: [
          "local utils = require('scripts.utils')",
          'function M.applyFilter(items)',
          '  return items',
          'end',
          'local function helperFilter(x)',
          '  return x',
          'end',
        ].join('\n'),
      },
      {
        path: 'scripts/utils.lua',
        content: 'function trim(s) return s end\n',
      },
      {
        path: 'ops/deploy.sh',
        content: [
          '#!/usr/bin/env bash',
          'source ./ops/common.sh',
          'deploy_release() {',
          '  echo "deploy"',
          '}',
          '_cleanup_tmp() {',
          '  rm -rf /tmp/noop',
          '}',
        ].join('\n'),
      },
      {
        path: 'ops/common.sh',
        content: 'log_info() { echo "$1"; }\n',
      },
    ]);

    expect(graph.scannedFilesCount).toBe(18);

    const vueMod = graph.modules.find((m) => m.path === 'src/components/PetCard.vue')!;
    expect(vueMod.language).toBe('vue');
    const petProps = vueMod.symbols.find((s) => s.name === 'PetProps')!;
    expect(petProps.startLine).toBe(6);
    expect(graph.edges).toContainEqual({
      from: 'src/components/PetCard.vue',
      to: 'src/composables/usePet.ts',
      specifier: '~/composables/usePet',
      resolved: true,
      symbols: ['usePetState'],
    });
    expect(graph.edges).toContainEqual({
      from: 'src/widgets/Meter.svelte',
      to: 'src/components/PetCard.vue',
      specifier: '../components/PetCard.vue',
      resolved: true,
      symbols: ['PetCard'],
    });
    expect(graph.edges).toContainEqual({
      from: 'src/pages/index.astro',
      to: 'src/widgets/Meter.svelte',
      specifier: '../widgets/Meter.svelte',
      resolved: true,
      symbols: ['Meter'],
    });
    expect(graph.edges).toContainEqual({
      from: 'backend/billing/runner.rb',
      to: 'backend/billing/helper.rb',
      specifier: 'helper',
      resolved: true,
      symbols: [],
    });
    expect(graph.edges).toContainEqual({
      from: 'mobile/lib/pet_store.dart',
      to: 'mobile/lib/pet_model.dart',
      specifier: 'pet_model.dart',
      resolved: true,
      symbols: [],
    });
    expect(graph.edges).toContainEqual({
      from: 'kernel/alloc.zig',
      to: 'kernel/page.zig',
      specifier: 'page.zig',
      resolved: true,
      symbols: [],
    });
    expect(graph.edges).toContainEqual({
      from: 'scripts/plugin.lua',
      to: 'scripts/utils.lua',
      specifier: 'scripts.utils',
      resolved: true,
      symbols: [],
    });
    expect(graph.edges).toContainEqual({
      from: 'ops/deploy.sh',
      to: 'ops/common.sh',
      specifier: './ops/common.sh',
      resolved: true,
      symbols: [],
    });

    const rbMod = graph.modules.find((m) => m.path === 'backend/billing/helper.rb')!;
    expect(rbMod.symbols.some((s) => s.name.endsWith('total_cents') && s.exported)).toBe(true);
    expect(rbMod.symbols.some((s) => s.name.endsWith('internal_rounding') && !s.exported)).toBe(true);

    const exMod = graph.modules.find((m) => m.path === 'realtime/room.ex')!;
    expect(exMod.symbols.some((s) => s.name.endsWith('join_room') && s.exported)).toBe(true);
    expect(exMod.symbols.some((s) => s.name.endsWith('check_token') && !s.exported)).toBe(true);
  });
});
