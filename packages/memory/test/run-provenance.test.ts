import { describe, expect, it } from 'vitest';
import { authorityTrustOf, createRunProvenanceFold, isVerifiedSuccess } from '@momonga/memory';
import type { RunEvent } from '@momonga/protocol';
import { check, journal, standing, write } from './verdict-journal.ts';

const baseEvent = (seq: number): Pick<RunEvent, 'id' | 'runId' | 'sessionId' | 'seq' | 'step' | 'leaseToken' | 'createdAt'> => ({
  id: seq,
  runId: 'run-1',
  sessionId: 'sess-1',
  seq,
  step: 1,
  leaseToken: 0,
  createdAt: 1_800_000_000_000 + seq,
});

describe('run provenance fold (TMA-NM)', () => {
  it('stays trusted_run for clean local project activity', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    fold.add({ ...baseEvent(1), type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Read', kind: 'read', title: 'Read src/a.ts' });
    fold.add({
      ...baseEvent(2),
      type: 'tool.completed',
      callId: 'c1',
      status: 'completed',
      output: 'ok',
      files: [{ path: '/work/app/src/a.ts', access: 'read', sha256: 'a'.repeat(64) }],
    });
    expect(fold.finish()).toEqual({ authority: 'trusted_run', sources: [], reason: null });
  });

  it('taints on MCP tool completion, network command, outside-project read, tainted memory recall, and untrusted folder', () => {
    const fold = createRunProvenanceFold({
      project: '/work/app',
      trusted: true,
      platform: 'linux',
      isMcpTool: (name) => name.startsWith('mcp__'),
      isNetworkCall: (name) => name === 'WebFetch',
      memoryTrustOf: (id) => (id === 'mem-tainted' ? 'tainted' : 'trusted'),
    });
    fold.add({ ...baseEvent(1), type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'mcp__docs__search', kind: 'other', title: 'mcp' });
    fold.add({ ...baseEvent(2), type: 'tool.completed', callId: 'c1', status: 'completed', output: 'from mcp' });
    fold.add({ ...baseEvent(3), type: 'tool.call', callId: 'c2', providerCallId: 'c2', name: 'WebFetch', kind: 'other', title: 'fetch' });
    fold.add({ ...baseEvent(4), type: 'tool.completed', callId: 'c2', status: 'completed', output: 'html' });
    fold.add({ ...baseEvent(5), type: 'tool.call', callId: 'c3', providerCallId: 'c3', name: 'Read', kind: 'read', title: 'outside' });
    fold.add({
      ...baseEvent(6),
      type: 'tool.completed',
      callId: 'c3',
      status: 'completed',
      output: 'etc',
      files: [{ path: '/etc/hosts', access: 'read', sha256: 'b'.repeat(64) }],
    });
    fold.add({
      ...baseEvent(7),
      type: 'context.memories_loaded',
      memories: [{ id: 'mem-tainted', status: 'unbound' }],
    });
    const result = fold.finish();
    expect(result.authority).toBe('tainted');
    expect(result.sources).toEqual(['mcp', 'network_command', 'outside_project_read', 'tainted_memory']);
    expect(result.reason).toContain('mcp (mcp__docs__search)');

    const untrustedFold = createRunProvenanceFold({ project: null, trusted: false, platform: 'linux' });
    expect(untrustedFold.finish()).toEqual({ authority: 'tainted', sources: ['untrusted_folder'], reason: 'untrusted_folder' });
  });

  it('ignores denied tool calls and classifies authorityTrustOf', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    fold.add({ ...baseEvent(1), type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'mcp__x__y', kind: 'other', title: 'mcp' });
    fold.add({
      ...baseEvent(2),
      type: 'tool.completed',
      callId: 'c1',
      status: 'failed',
      output: 'denied',
      denial: { source: 'rule', reason: 'blocked' },
    });
    expect(fold.finish()).toEqual({ authority: 'trusted_run', sources: [], reason: null });
    expect(authorityTrustOf('untrusted', 'trusted_run')).toBe('untrusted');
    expect(authorityTrustOf('trusted', 'tainted')).toBe('tainted');
    expect(authorityTrustOf('trusted', 'person')).toBe('trusted');
  });

  it('does not self-taint with network_command on outbound writes like GitPush or PullRequestCreate', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    const outboundTools = ['GitPush', 'PullRequestCreate', 'PullRequestMerge', 'PullRequestComment', 'IssueComment'] as const;
    let seq = 1;
    for (const tool of outboundTools) {
      const callId = `out-${seq}`;
      fold.add({ ...baseEvent(seq++), type: 'tool.call', callId, providerCallId: callId, name: tool, kind: 'other', title: tool });
      fold.add({ ...baseEvent(seq++), type: 'tool.completed', callId, status: 'completed', output: 'ok' });
    }
    expect(fold.finish()).toEqual({ authority: 'trusted_run', sources: [], reason: null });

    fold.add({ ...baseEvent(seq++), type: 'tool.call', callId: 'in-1', providerCallId: 'in-1', name: 'GitFetch', kind: 'other', title: 'GitFetch' });
    fold.add({ ...baseEvent(seq++), type: 'tool.completed', callId: 'in-1', status: 'completed', output: 'fetched' });
    expect(fold.finish().sources).toEqual(['network_command']);
  });
});

describe('isVerifiedSuccess with PoEM ledger', () => {
  it('fails closed when ledger is tampered or key_missing and accepts when ledger matches passing checks', () => {
    const events = journal([standing('npm test')], [write('src/a.ts'), check('npm test')]);
    const checkEvent = events.find((event) => event.type === 'verification.completed')!;

    expect(
      isVerifiedSuccess({
        status: 'COMPLETED',
        events,
        commands: ['npm test'],
        manifests: [],
        ledger: {
          status: 'valid',
          passingChecks: [{ conditionId: 'c:npm test', command: 'npm test', eventSeq: checkEvent.seq, ledgerSeq: 2, ledgerMac: 'aa'.repeat(32) }],
        },
      }),
    ).toBe(true);

    expect(
      isVerifiedSuccess({
        status: 'COMPLETED',
        events,
        commands: ['npm test'],
        manifests: [],
        ledger: {
          status: 'tampered',
          passingChecks: [],
        },
      }),
    ).toBe(false);

    expect(
      isVerifiedSuccess({
        status: 'COMPLETED',
        events,
        commands: ['npm test'],
        manifests: [],
        ledger: {
          status: 'valid',
          passingChecks: [],
        },
      }),
    ).toBe(false);
  });
});
