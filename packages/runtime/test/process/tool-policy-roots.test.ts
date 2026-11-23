import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakePolicyFilesystem, testProbes, NEVER_CANCELLED, testPaths, testKernelLock, testSecretLocations } from '@momonga/testkit';
import { ConfigError, parseRule } from '@momonga/config';
import type { PermissionRule } from '@momonga/config';
import { computeFileRules, decide } from '@momonga/policy';
import type { DecideInput } from '@momonga/policy';
import * as runtime from '@momonga/runtime';
import { ruleEnforcementOf } from '@momonga/foundation';
import { buildSeatbeltProfile, nodeFilesystemPort, planBubblewrap } from '@momonga/sandbox';
import type { SandboxPolicy } from '@momonga/sandbox';
import { createPolicyFilesystem } from '@momonga/tools';
import { intendedAccess, mxcFactsOf } from '../../../sandbox/src/mxc-plan.ts';
import { bubblewrapMountsOf, disagreementsOf, factPathsOf, lastCoveringAccess, modelAccess, realTreeProbes } from '../../../sandbox/test/mxc-reference.ts';
import { createSession, makeDir, makeLogger, makeTempHome, openStore } from './helpers.ts';

const RUNNING_AS_ROOT = process.getuid?.() === 0;

const setup = async () => {
  const temp = await makeTempHome();
  const { store, clock } = openStore(temp);
  const states = runtime.createSessionStates({ clock, store, logger: makeLogger(), releaseScratch: () => undefined });
  const policyFor = runtime.createPolicyFor({ lock: testKernelLock(), paths: temp.paths, home: temp.home, sessionStates: states, fs: fakePolicyFilesystem(), ruleEnforcement: 'exact-paths' });
  return { temp, store, policyFor };
};

const ruleOf = (cwd: string, home: string, text: string): PermissionRule =>
  parseRule(text, { effect: 'deny', origin: 'user', source: 'user-settings', settingsRoot: cwd, home, cwd });

type Built = { roots: readonly string[]; tmpDir: string; sandboxPolicy: SandboxPolicy & { fileRules: ReturnType<typeof computeFileRules> } };

describe('createPolicyFor roots and the file rules', () => {
  it('computes the file rules over policy.roots, which never contain the tmp dir', async () => {
    const { temp, store, policyFor } = await setup();
    const extra = makeDir(temp.root, 'extra');
    const session = createSession(store, temp.project, { additionalDirectories: [extra] });
    const rules = [ruleOf(temp.project, temp.home, 'Read(.env)')];
    const policy = (await policyFor(session, { signal: NEVER_CANCELLED, env: {}, rules } as Parameters<typeof policyFor>[1])) as unknown as Built;
    expect(policy.roots).toEqual([temp.project, extra]);
    expect(policy.roots).not.toContain(policy.tmpDir);
    expect(policy.sandboxPolicy.fileRules).toEqual(await computeFileRules(rules, [temp.project, extra], policy.tmpDir, 'exact-paths', testProbes()));
  });

  it('lets decide and the profile read the same entries for a rule with an additional directory', async () => {
    const { temp, store, policyFor } = await setup();
    const extra = makeDir(temp.root, 'extra');
    const session = createSession(store, temp.project, { additionalDirectories: [extra] });
    const rules = [ruleOf(temp.project, temp.home, 'Read(.env)')];
    const policy = (await policyFor(session, { signal: NEVER_CANCELLED, env: {}, rules } as Parameters<typeof policyFor>[1])) as unknown as Built;
    const target = path.join(extra, '.env');
    fs.writeFileSync(target, 'SECRET');
    const decision = await decide({
      tool: { name: 'Read', kind: 'read', sideEffect: 'read_only' },
      subject: { kind: 'path', tool: 'Read', paths: [target], access: 'read' },
      mode: 'bypassPermissions',
      rules,
      roots: [...policy.roots, policy.tmpDir],
      home: temp.home,
      secretLocations: testSecretLocations(temp.home),
      cwd: temp.project,
      fileRules: policy.sandboxPolicy.fileRules,
      protectedSet: policy.sandboxPolicy.protectedSet,
      fs: fakePolicyFilesystem(),
      searchPath: undefined,
      isWritable: () => false,
    } as DecideInput);
    expect(decision).toMatchObject({ kind: 'deny', source: 'rule' });
    const profile = await buildSeatbeltProfile(policy.sandboxPolicy, { tmpDir: policy.tmpDir }, testPaths());
    const readDenies = Object.entries(profile.params).filter(([name]) => name.startsWith('FILE_DENY_READ_'));
    expect(readDenies.length).toBeGreaterThan(0);
    expect(readDenies.some(([, value]) => value.includes(extra) || value.includes(extra.replace(/[.*+?()[\]{}|^$\\]/g, '\\$&')))).toBe(true);
    expect(readDenies.some(([, value]) => value.includes(temp.project) || value.includes(temp.project.replace(/[.*+?()[\]{}|^$\\]/g, '\\$&')))).toBe(true);
  });

  it.skipIf(RUNNING_AS_ROOT)('fails policyFor for an unresolvable deny prefix, so decide is never reached', async () => {
    const { temp, store, policyFor } = await setup();
    const session = createSession(store, temp.project);
    const locked = path.join(temp.root, 'locked');
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      await expect(policyFor(session, { signal: NEVER_CANCELLED, env: {}, rules: [ruleOf(temp.project, temp.home, `Read(/${locked}/x/**)`)] } as Parameters<typeof policyFor>[1])).rejects.toBeInstanceOf(ConfigError);
    } finally {
      fs.chmodSync(locked, 0o700);
    }
  });
});

describe('createPolicyFor with a cwd spelled through a symlink (pin)', () => {
  it('gives canonical roots to policy.roots and to the file rules', async () => {
    const { temp, store, policyFor } = await setup();
    const link = path.join(temp.root, 'project-link');
    fs.symlinkSync(temp.project, link);
    const session = createSession(store, link);
    const rules = [ruleOf(link, temp.home, 'Read(.env)')];
    const policy = (await policyFor(session, { signal: NEVER_CANCELLED, env: {}, rules } as Parameters<typeof policyFor>[1])) as unknown as Built;
    expect(policy.roots).toEqual([fs.realpathSync(temp.project)]);
    expect(policy.sandboxPolicy.fileRules.fingerprint).toBe((await computeFileRules(rules, policy.roots, policy.tmpDir, 'exact-paths', testProbes())).fingerprint);
    expect(policy.sandboxPolicy.fileRules.entries.map((entry) => entry.anchorDirectory)).toEqual([fs.realpathSync(temp.project)]);
  });
});

describe('the Windows sandbox layout of a policy the runtime builds is the layout of bubblewrap', () => {
  const productSetup = async () => {
    const temp = await makeTempHome();
    const { store, clock } = openStore(temp);
    const states = runtime.createSessionStates({ clock, store, logger: makeLogger(), releaseScratch: () => undefined });
    const policyFor = runtime.createPolicyFor({ lock: testKernelLock(), paths: temp.paths, home: temp.home, sessionStates: states, fs: createPolicyFilesystem(), ruleEnforcement: ruleEnforcementOf('bubblewrap') });
    return { temp, store, policyFor };
  };

  const below = (target: string, bases: readonly string[]): boolean => bases.some((base) => target === base || target.startsWith(`${base}${path.sep}`));

  it('agrees at every path of the throwaway home and workspace', async () => {
    const { temp, store, policyFor } = await productSetup();
    for (const entry of ['.git/hooks', '.git/objects/pack', '.git/refs/heads', 'vendor/lib/.git/objects', 'vendor/lib/.git/refs', 'src']) makeDir(temp.project, entry);
    for (const entry of ['.git/HEAD', '.git/config', 'vendor/lib/.git/HEAD', 'vendor/lib/.git/config', '.env', 'src/main.ts', '.envrc']) fs.writeFileSync(path.join(temp.project, entry), '');
    makeDir(temp.home, '.ssh');
    fs.writeFileSync(path.join(temp.home, '.npmrc'), '');
    const session = createSession(store, temp.project);
    const rules = [ruleOf(temp.project, temp.home, 'Read(.env)'), ruleOf(temp.project, temp.home, 'Edit(src/**)')];
    const built = (await policyFor(session, { signal: NEVER_CANCELLED, env: {}, rules } as Parameters<typeof policyFor>[1])) as unknown as Built;
    const policy = built.sandboxPolicy;
    const bases = [fs.realpathSync(temp.root), fs.realpathSync(temp.home)];

    expect(
      [...policy.writableRoots, ...policy.writeDenied, ...policy.writeDeniedLiterals, ...policy.readDenied, ...(policy.readAllowed ?? []), built.tmpDir].filter(
        (entry) => !below(fs.existsSync(entry) ? fs.realpathSync(entry) : entry, bases),
      ),
    ).toEqual([]);

    const port = nodeFilesystemPort(testKernelLock());
    const mounts = bubblewrapMountsOf(await planBubblewrap(policy, { tmpDir: built.tmpDir }, NEVER_CANCELLED, port));
    const facts = await mxcFactsOf(policy, { tmpDir: built.tmpDir, readRoots: ['/'], protectedAreas: [] }, NEVER_CANCELLED, port, 'posix');
    const { probes } = realTreeProbes(bases, [...mounts.map((mount) => mount.path), ...factPathsOf(facts)]);

    expect(mounts.length).toBeGreaterThan(5);
    expect(disagreementsOf(probes, (probe) => lastCoveringAccess(mounts, probe, 'posix'), (probe) => modelAccess(facts, probe, 'posix'))).toEqual([]);
    expect(disagreementsOf(probes, (probe) => modelAccess(facts, probe, 'posix'), (probe) => intendedAccess(facts, probe, 'posix'))).toEqual([]);
  });
});
