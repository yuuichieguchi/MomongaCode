import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { releaseTargetOf, sha256Hex } from '@momonga/foundation';
import type { ReleaseTargetName } from '@momonga/foundation';
import { execFileSync } from './child-process.ts';

const REPOSITORY = path.resolve(import.meta.dirname, '..', '..', '..');
const BUILD_SCRIPT = path.join(REPOSITORY, 'scripts', 'pty-relay.ts');
const SOURCE = path.join(REPOSITORY, 'native', 'pty-relay', 'relay.c');
const BUILT = path.join(REPOSITORY, '.cache', 'pty-relay-host');
const WORK_NAME_BYTES = 8;

export const ptyRelayCachePath = (source: Uint8Array, target: ReleaseTargetName): string => path.join(BUILT, target, sha256Hex(source).slice(0, 16), 'momonga-pty-relay');

const built = (work: string): string => execFileSync(process.execPath, [BUILD_SCRIPT, '--work-dir', work, '--compiler', 'host'], { encoding: 'utf8' }).trim();

const builtFromSource = (): string => {
  const target = releaseTargetOf(process.platform, process.arch);
  const work = path.join(BUILT, `work-${randomBytes(WORK_NAME_BYTES).toString('hex')}`);
  if (target === undefined) {
    try {
      return built(work);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  const relay = ptyRelayCachePath(fs.readFileSync(SOURCE), target);
  if (fs.existsSync(relay)) return relay;
  try {
    const binary = built(work);
    fs.mkdirSync(path.dirname(relay), { recursive: true });
    fs.renameSync(binary, relay);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return relay;
};

export const hostBuiltPtyRelay = (): (() => string) => {
  let built: string | undefined;
  return () => {
    built ??= builtFromSource();
    return built;
  };
};
