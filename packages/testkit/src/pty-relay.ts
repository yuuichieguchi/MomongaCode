import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from '@momonga/foundation';
import { execFileSync } from './child-process.ts';

const REPOSITORY = path.resolve(import.meta.dirname, '..', '..', '..');
const BUILD_SCRIPT = path.join(REPOSITORY, 'scripts', 'pty-relay.ts');
const SOURCE = path.join(REPOSITORY, 'native', 'pty-relay', 'relay.c');
const BUILT = path.join(REPOSITORY, '.cache', 'pty-relay-host');
const WORK_NAME_BYTES = 8;

const builtFromSource = (): string => {
  const relay = path.join(BUILT, sha256Hex(fs.readFileSync(SOURCE)).slice(0, 16), 'momonga-pty-relay');
  if (fs.existsSync(relay)) return relay;
  const work = path.join(BUILT, `work-${randomBytes(WORK_NAME_BYTES).toString('hex')}`);
  try {
    const binary = execFileSync(process.execPath, [BUILD_SCRIPT, '--work-dir', work, '--compiler', 'host'], { encoding: 'utf8' }).trim();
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
