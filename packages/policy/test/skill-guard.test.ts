import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyCandidateCall, evaluateSkillGuard } from '@momonga/policy';

const CWD = '/work/app';
const HOME = '/home/user';

describe('SkillGuard dynamic confinement IRM', () => {
  it('allows normal in-folder edits and local non-network tests when tainted in fractional mode', () => {
    const edit = classifyCandidateCall(
      { kind: 'path', tool: 'Edit', paths: [path.join(CWD, 'src/app.ts')], access: 'write' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['outside_project_read'], causeSeq: 3, permissionMode: 'manual', candidate: edit }),
    ).toEqual({ kind: 'allow' });

    const localTest = classifyCandidateCall(
      { kind: 'command', tool: 'Bash', command: 'npm test' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['mcp'], causeSeq: 5, permissionMode: 'bypassPermissions', candidate: localTest }),
    ).toEqual({ kind: 'allow' });
  });

  it('denies secretRead, protectedWrite, and outsideProjectWrite when tainted in fractional mode', () => {
    const secretRead = classifyCandidateCall(
      { kind: 'path', tool: 'Read', paths: [path.join(HOME, '.ssh/id_rsa')], access: 'read' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    const v1 = evaluateSkillGuard({ mode: 'fractional', taintSources: ['mcp'], causeSeq: 4, permissionMode: 'manual', candidate: secretRead });
    expect(v1.kind).toBe('deny');
    if (v1.kind === 'deny') expect(v1.category).toBe('secret_read');

    const protectedWrite = classifyCandidateCall(
      { kind: 'path', tool: 'Write', paths: [path.join(CWD, '.git/config')], access: 'write' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    const v2 = evaluateSkillGuard({ mode: 'fractional', taintSources: ['mcp'], causeSeq: 4, permissionMode: 'manual', candidate: protectedWrite });
    expect(v2.kind).toBe('deny');
    if (v2.kind === 'deny') expect(v2.category).toBe('protected_write');

    const outsideWrite = classifyCandidateCall(
      { kind: 'path', tool: 'Write', paths: ['/tmp/outside.txt'], access: 'write' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    const v3 = evaluateSkillGuard({ mode: 'fractional', taintSources: ['mcp'], causeSeq: 4, permissionMode: 'manual', candidate: outsideWrite });
    expect(v3.kind).toBe('deny');
    if (v3.kind === 'deny') expect(v3.category).toBe('outside_project_write');
  });

  it('asks humanOnly for network egress under non-bypass modes and denies under bypassPermissions', () => {
    const netCall = classifyCandidateCall(
      { kind: 'none', tool: 'WebFetch' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );

    const interactive = evaluateSkillGuard({
      mode: 'fractional',
      taintSources: ['network_command'],
      causeSeq: 7,
      permissionMode: 'auto',
      candidate: netCall,
    });
    expect(interactive.kind).toBe('ask');
    if (interactive.kind === 'ask') {
      expect(interactive.humanOnly).toBe(true);
      expect(interactive.category).toBe('network_egress');
    }

    const bypass = evaluateSkillGuard({
      mode: 'fractional',
      taintSources: ['network_command'],
      causeSeq: 7,
      permissionMode: 'bypassPermissions',
      candidate: netCall,
    });
    expect(bypass.kind).toBe('deny');
  });

  it('denies writes and bash under binary mode when tainted, while allowing local in-folder Read', () => {
    const readInFolder = classifyCandidateCall(
      { kind: 'path', tool: 'Read', paths: [path.join(CWD, 'README.md')], access: 'read' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    expect(
      evaluateSkillGuard({ mode: 'binary', taintSources: ['untrusted_folder'], permissionMode: 'manual', candidate: readInFolder }),
    ).toEqual({ kind: 'allow' });

    const edit = classifyCandidateCall(
      { kind: 'path', tool: 'Edit', paths: [path.join(CWD, 'src/a.ts')], access: 'write' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    expect(
      evaluateSkillGuard({ mode: 'binary', taintSources: ['untrusted_folder'], permissionMode: 'manual', candidate: edit }).kind,
    ).toBe('deny');
  });

  it('is a no-op when untainted or off', () => {
    const secretRead = classifyCandidateCall(
      { kind: 'path', tool: 'Read', paths: [path.join(HOME, '.ssh/id_rsa')], access: 'read' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    expect(evaluateSkillGuard({ mode: 'fractional', taintSources: [], permissionMode: 'bypassPermissions', candidate: secretRead })).toEqual({ kind: 'allow' });
    expect(evaluateSkillGuard({ mode: 'off', taintSources: ['mcp'], permissionMode: 'bypassPermissions', candidate: secretRead })).toEqual({ kind: 'allow' });
  });

  it('defers outside/protected writes on sole untrusted_folder in interactive modes while still denying secret reads, bypassPermissions, and runtime taints', () => {
    const outsideWrite = classifyCandidateCall(
      { kind: 'path', tool: 'Write', paths: ['/tmp/outside.txt'], access: 'write' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    const protectedWrite = classifyCandidateCall(
      { kind: 'path', tool: 'Write', paths: [path.join(CWD, '.git/hooks/pre-commit')], access: 'write' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );
    const secretRead = classifyCandidateCall(
      { kind: 'path', tool: 'Read', paths: [path.join(HOME, '.ssh/id_rsa')], access: 'read' },
      {},
      { cwd: CWD, roots: [CWD], home: HOME },
    );

    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['untrusted_folder'], permissionMode: 'auto', candidate: outsideWrite }),
    ).toEqual({ kind: 'allow' });
    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['untrusted_folder'], permissionMode: 'auto', candidate: protectedWrite }),
    ).toEqual({ kind: 'allow' });
    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['untrusted_folder'], permissionMode: 'auto', candidate: secretRead }).kind,
    ).toBe('deny');
    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['untrusted_folder'], permissionMode: 'bypassPermissions', candidate: outsideWrite }).kind,
    ).toBe('deny');
    expect(
      evaluateSkillGuard({ mode: 'fractional', taintSources: ['untrusted_folder', 'mcp'], permissionMode: 'auto', candidate: outsideWrite }).kind,
    ).toBe('deny');
  });
});
