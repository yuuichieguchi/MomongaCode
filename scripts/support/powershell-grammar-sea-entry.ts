import { getRawAsset } from 'node:sea';
import { embeddedPowerShellGrammarBytes, loadPowerShellGrammar } from '../../packages/tools/src/powershell/grammar.ts';
import { PIPELINE, commandNamesOf } from '../../packages/tools/test/powershell/plain-tree.ts';

try {
  const grammar = await loadPowerShellGrammar(embeddedPowerShellGrammarBytes((name) => new Uint8Array(getRawAsset(name))));
  const pipeline = grammar.parse(PIPELINE);
  const broken = grammar.parse('if (');
  process.stdout.write(`${JSON.stringify({ ok: true, hasError: [pipeline.hasError, broken.hasError], names: commandNamesOf(PIPELINE, pipeline.root), nodeTypeCount: grammar.nodeTypes().length })}\n`);
} catch (error) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`);
  process.exitCode = 1;
}
