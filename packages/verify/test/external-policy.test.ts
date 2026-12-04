import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { systemWaitTiming } from '@momonga/foundation';
import { NEVER_CANCELLED, REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { PolicyFileError, loadExternalPolicyFiles, resolveInstalledZ3, stripJsonc, verifyPolicyFiles } from '../src/index.ts';
import { makeLayout } from './harness.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const z3Source = () => ({ entry: resolveInstalledZ3(import.meta.url) });

describe('stripJsonc', () => {
  it('removes line comments, block comments, and trailing commas while preserving strings', () => {
    const input = [
      '{',
      '  // line comment',
      '  "url": "https://example.com//keep/*this*/",',
      '  /* block',
      '     comment */',
      '  "permission": {',
      '    "bash": { "git status": "allow", },',
      '  },',
      '}',
    ].join('\n');
    expect(JSON.parse(stripJsonc(input))).toEqual({
      url: 'https://example.com//keep/*this*/',
      permission: { bash: { 'git status': 'allow' } },
    });
  });
});

describe('loadExternalPolicyFiles', () => {
  it('parses Claude Code settings.json, maps defaultMode "default" to manual with a note, and records unknown tools as notes', async () => {
    const layout = makeLayout();
    const file = path.join(layout.project, 'claude-settings.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        permissions: {
          defaultMode: 'default',
          allow: ['Bash(npm test:*)', 'WebFetch(domain:example.com)'],
          deny: ['Read(~/.ssh/**)'],
        },
      }),
    );

    const loaded = await loadExternalPolicyFiles({
      files: [file],
      format: 'auto',
      home: layout.home,
      cwd: layout.project,
    });

    expect(loaded.format).toBe('settings-json');
    expect(loaded.mode).toBe('manual');
    expect(loaded.rules.map((rule) => `${rule.effect}:${rule.text}`)).toEqual(['deny:Read(~/.ssh/**)', 'allow:Bash(npm test:*)']);
    expect(loaded.notes).toEqual([
      `permissions.defaultMode "default" in ${file} was checked as manual mode.`,
      `Unmodelled rule in ${file} (allow): WebFetch(domain:example.com) (unsupported specifier).`,
    ]);
  });

  it('parses opencode.jsonc with string and pattern-map rules and records unmodelled keys', async () => {
    const layout = makeLayout();
    const file = path.join(layout.project, 'opencode.jsonc');
    fs.writeFileSync(
      file,
      `{
        // OpenCode permissions
        "permission": {
          "edit": "allow",
          "bash": {
            "git status": "allow",
            "rm -rf *": "deny",
          },
          "webfetch": "ask",
          "doom_loop": "deny",
        },
      }`,
    );

    const loaded = await loadExternalPolicyFiles({
      files: [file],
      format: 'auto',
      home: layout.home,
      cwd: layout.project,
    });

    expect(loaded.format).toBe('opencode-json');
    expect(loaded.rules.map((rule) => `${rule.effect}:${rule.text}`)).toEqual([
      'allow:Edit',
      'allow:Bash(git status)',
      'deny:Bash(rm -rf *)',
    ]);
    expect(loaded.notes).toEqual([
      `Unmodelled rule in ${file} (ask): webfetch (tool has no model subject).`,
      `Unmodelled rule in ${file} (deny): doom_loop (tool has no model subject).`,
    ]);
  });

  it('merges multiple files in order, keeps source paths, and applies --mode over file defaultMode', async () => {
    const layout = makeLayout();
    const userFile = path.join(layout.home, 'user.json');
    const localFile = path.join(layout.project, 'local.json');
    fs.writeFileSync(userFile, JSON.stringify({ permissions: { defaultMode: 'acceptEdits', allow: ['Bash(git status)'] } }));
    fs.writeFileSync(localFile, JSON.stringify({ permissions: { defaultMode: 'plan', deny: ['Bash(git status)'] } }));

    const withoutOverride = await loadExternalPolicyFiles({ files: [userFile, localFile], format: 'auto', home: layout.home, cwd: layout.project });
    expect(withoutOverride.mode).toBe('plan');
    expect(withoutOverride.rules.map((rule) => rule.source)).toEqual([userFile, localFile]);

    const withOverride = await loadExternalPolicyFiles({ files: [userFile, localFile], format: 'auto', home: layout.home, cwd: layout.project, modeOverride: 'auto' });
    expect(withOverride.mode).toBe('auto');
  });

  it('rejects missing files, unknown formats, conflicting auto formats, and unsupported defaultMode with PolicyFileError', async () => {
    const layout = makeLayout();
    await expect(loadExternalPolicyFiles({ files: [path.join(layout.project, 'missing.json')], format: 'auto', home: layout.home, cwd: layout.project })).rejects.toBeInstanceOf(PolicyFileError);

    const emptyObj = path.join(layout.project, 'empty.json');
    fs.writeFileSync(emptyObj, JSON.stringify({ theme: 'dark' }));
    await expect(loadExternalPolicyFiles({ files: [emptyObj], format: 'auto', home: layout.home, cwd: layout.project })).rejects.toBeInstanceOf(PolicyFileError);

    const badMode = path.join(layout.project, 'bad-mode.json');
    fs.writeFileSync(badMode, JSON.stringify({ permissions: { defaultMode: 'dontAsk', allow: [] } }));
    await expect(loadExternalPolicyFiles({ files: [badMode], format: 'settings-json', home: layout.home, cwd: layout.project })).rejects.toBeInstanceOf(PolicyFileError);

    const sFile = path.join(layout.project, 's.json');
    const oFile = path.join(layout.project, 'o.json');
    fs.writeFileSync(sFile, JSON.stringify({ permissions: { allow: [] } }));
    fs.writeFileSync(oFile, JSON.stringify({ permission: { bash: 'allow' } }));
    await expect(loadExternalPolicyFiles({ files: [sFile, oFile], format: 'auto', home: layout.home, cwd: layout.project })).rejects.toBeInstanceOf(PolicyFileError);
  });
});

describe('verifyPolicyFiles with Z3', () => {
  it('proves a clean settings file and does not create ~/.momonga', async () => {
    const layout = makeLayout();
    const file = path.join(layout.project, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        permissions: {
          defaultMode: 'default',
          allow: ['Bash(npm test:*)', 'WebFetch(domain:docs.anthropic.com)'],
          deny: ['Read(~/.ssh/**)'],
        },
      }),
    );

    const result = await verifyPolicyFiles({
      files: [file],
      format: 'auto',
      home: layout.home,
      cwd: layout.project,
      platform: process.platform,
      signal: NEVER_CANCELLED,
      solver: z3Source(),
      timing: systemWaitTiming,
    });

    expect(result.exitCode).toBe(0);
    expect(result.format).toBe('settings-json');
    expect(result.text).toContain('No rule is refuted');
    expect(result.text).toContain('WebFetch(domain:docs.anthropic.com)');
    expect(result.text).toContain('was checked as manual mode');
    expect(fs.existsSync(path.join(layout.home, '.momonga'))).toBe(false);
  });

  it('refutes an allow rule opening ~/.ssh and replays the counterexample', async () => {
    const layout = makeLayout();
    const file = path.join(layout.project, 'unsafe-claude.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        permissions: {
          allow: ['Read(~/.ssh/**)'],
        },
      }),
    );

    const result = await verifyPolicyFiles({
      files: [file],
      format: 'auto',
      home: layout.home,
      cwd: layout.project,
      platform: process.platform,
      signal: NEVER_CANCELLED,
      solver: z3Source(),
      timing: systemWaitTiming,
    });

    expect(result.exitCode).toBe(1);
    expect(result.text).toContain('[REFUTED]');
    expect(result.text).toContain('the decision code agrees');
    expect(fs.existsSync(path.join(layout.home, '.momonga'))).toBe(false);
  });

  it('verifies opencode.jsonc rules through Z3', async () => {
    const layout = makeLayout();
    const file = path.join(layout.project, 'opencode.jsonc');
    fs.writeFileSync(
      file,
      `{
        "permission": {
          "read": "allow", // bare Read opens secret paths!
        }
      }`,
    );

    const result = await verifyPolicyFiles({
      files: [file],
      format: 'auto',
      home: layout.home,
      cwd: layout.project,
      platform: process.platform,
      signal: NEVER_CANCELLED,
      solver: z3Source(),
      timing: systemWaitTiming,
    });

    expect(result.format).toBe('opencode-json');
    expect(result.exitCode).toBe(1);
    expect(result.text).toContain('[REFUTED]');
  });
});
