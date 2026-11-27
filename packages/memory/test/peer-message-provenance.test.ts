import { describe, expect, it } from 'vitest';
import { createRunProvenanceFold } from '@momonga/memory';
import type { PeerSenderMetadata, RunEvent } from '@momonga/protocol';

const userMessageEvent = (peerSender?: PeerSenderMetadata): RunEvent => ({
  id: 1,
  runId: 'run-1',
  sessionId: 'sess-receiver',
  seq: 1,
  step: 0,
  leaseToken: 0,
  createdAt: 1_800_000_000_000,
  type: 'user.message',
  text: 'hello from peer',
  ...(peerSender === undefined ? {} : { peerSender }),
});

describe('peer_message run provenance taint', () => {
  it('stays trusted_run when sender is untainted, trusted, and in the same folder', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    fold.add(userMessageEvent({ sessionId: 's-peer', name: 'peer', cwd: '/work/app', tainted: false, trusted: true }));
    expect(fold.finish()).toEqual({ authority: 'trusted_run', sources: [], reason: null });
  });

  it('taints with peer_message when sender run was tainted', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    fold.add(userMessageEvent({ sessionId: 's-peer', name: null, cwd: '/work/app', tainted: true, trusted: true }));
    const verdict = fold.finish();
    expect(verdict.authority).toBe('tainted');
    expect(verdict.sources).toEqual(['peer_message']);
    expect(verdict.reason).toContain('peer_message (s-peer)');
  });

  it('taints with peer_message when sender folder is untrusted', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    fold.add(userMessageEvent({ sessionId: 's-peer', name: null, cwd: '/work/app', tainted: false, trusted: false }));
    expect(fold.finish()).toMatchObject({ authority: 'tainted', sources: ['peer_message'] });
  });

  it('taints with peer_message when sender folder differs from receiver folder', () => {
    const fold = createRunProvenanceFold({ project: '/work/app', trusted: true, platform: 'linux' });
    fold.add(userMessageEvent({ sessionId: 's-other', name: 'other', cwd: '/work/other', tainted: false, trusted: true }));
    expect(fold.finish()).toMatchObject({ authority: 'tainted', sources: ['peer_message'] });
  });
});
