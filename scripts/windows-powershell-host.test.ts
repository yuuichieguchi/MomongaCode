import { spawnSync } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, nodeFileSystem, ruleEnforcementOf } from '@momonga/foundation';
import { EMPTY_GLOB_TABLE, askedBy, computeFileRules, decide, parseRule, settleGlobs } from '@momonga/policy';
import type { CommandSyntax, Decision, PolicyTool } from '@momonga/policy';
import { createPolicyFilesystem, installPowerShellAnalysis, loadPowerShellGrammar, powerShellProbeOn, powerShellShellOf } from '@momonga/tools';
import type { PowerShellEdition } from '@momonga/tools';
import { isWritableFor, testSecretLocations } from '@momonga/testkit';
import { powerShellDialect } from '../packages/policy/src/command-dialect.ts';
import { POWERSHELL_ALIASES } from '../packages/tools/src/powershell/aliases.ts';
import { commandNameOf } from '../packages/tools/src/powershell/names.ts';
import { installedPowerShellGrammarBytes } from './powershell-grammar-assets.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const WAIT_MS = 60_000;
const ROW_TIMEOUT_MS = 300_000;
const BASH_TOOL: PolicyTool = { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' };
const SYNTAX_OF: Readonly<Record<PowerShellEdition, CommandSyntax>> = { core: 'powershell-core', desktop: 'powershell-desktop' };
const DYNAMIC_NAME = '<dynamic>';
const EXPRESSION_PAYLOAD_NAMES: ReadonlySet<string> = new Set(['invoke-expression']);

type Found = { readonly edition: PowerShellEdition; readonly file: string };

const isFileOrLink = (candidate: string): boolean => {
  try {
    const stats = fs.lstatSync(candidate);
    return stats.isFile() || stats.isSymbolicLink();
  } catch {
    return false;
  }
};

const onPath = (names: readonly string[]): string | undefined => {
  for (const directory of (process.env['PATH'] ?? '').split(path.delimiter).filter((entry) => entry !== '')) {
    for (const name of names) {
      const candidate = path.join(directory, name);
      if (isFileOrLink(candidate)) return candidate;
    }
  }
  return undefined;
};

const foundEditions = (): Found[] => {
  const core = onPath(process.platform === 'win32' ? ['pwsh.exe'] : ['pwsh']);
  const desktop = process.platform === 'win32' ? onPath(['powershell.exe']) : undefined;
  return [...(core === undefined ? [] : [{ edition: 'core' as const, file: core }]), ...(desktop === undefined ? [] : [{ edition: 'desktop' as const, file: desktop }])];
};

const FOUND = foundEditions();

const runPowerShell = (file: string, script: string, env: NodeJS.ProcessEnv = process.env) => {
  const ran = spawnSync(file, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: WAIT_MS, windowsHide: true, env, maxBuffer: 64 * 1024 * 1024 });
  if (ran.error !== undefined) throw ran.error;
  if (ran.status === null) throw new Error(`${file} did not end within ${WAIT_MS} ms`);
  return { status: ran.status, stdout: Buffer.from(ran.stdout).toString('utf8'), stderr: Buffer.from(ran.stderr).toString('utf8') };
};

const linesOf = (text: string): string[] => {
  const lines = text.split(/\r?\n/);
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
};

const homeEnv = (root: string): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
  HOME: root,
  USERPROFILE: root,
  APPDATA: path.join(root, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(root, 'AppData', 'Local'),
});

const PARSER_SCRIPT = (input: string): string =>
  [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(input, 'utf8').toString('base64')}'))`,
    '$tokens = $null; $errors = $null',
    '$ast = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)',
    'if ($errors.Count -gt 0) { [Console]::Out.WriteLine("<parse-error>"); exit 0 }',
    '$commands = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] -and -not ($node.CommandElements[0] -is [System.Management.Automation.Language.ScriptBlockExpressionAst]) }, $true) | Sort-Object { $_.Extent.StartOffset }',
    'foreach ($command in $commands) {',
    '  $name = $command.GetCommandName()',
    '  $payload = ""',
    '  if ($command.CommandElements.Count -eq 2 -and $command.CommandElements[1] -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $payload = $command.CommandElements[1].Value }',
    '  $line = if ($null -eq $name) { "<dynamic>" } else { $name }',
    '  [Console]::Out.WriteLine(([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($line)) + " " + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($payload))))',
    '}',
  ].join('\n');

const realpathOrCode = (target: string): string => {
  try {
    return fs.realpathSync.native(target);
  } catch (error) {
    return `<${(error as NodeJS.ErrnoException).code ?? 'error'}>`;
  }
};

const fromBase64 = (text: string): string => Buffer.from(text, 'base64').toString('utf8');

const parserNamesOf = (found: Found, env: NodeJS.ProcessEnv, input: string, depth = 0): string[] => {
  const ran = runPowerShell(found.file, PARSER_SCRIPT(input), env);
  if (ran.status !== 0) throw new Error(`the PowerShell parser of ${found.file} failed on ${JSON.stringify(input)}: ${ran.stderr}`);
  const lines = linesOf(ran.stdout);
  if (lines[0] === '<parse-error>') return ['<parse-error>'];
  return lines.flatMap((line) => {
    const [rawName = '', rawPayload = ''] = line.split(' ');
    const raw = fromBase64(rawName);
    const name = raw === DYNAMIC_NAME ? DYNAMIC_NAME : commandNameOf(found.edition)(raw);
    const payload = fromBase64(rawPayload);
    return EXPRESSION_PAYLOAD_NAMES.has(name) && payload !== '' && depth < 4 ? [name, ...parserNamesOf(found, env, payload, depth + 1)] : [name];
  });
};

type ProductReading = { readonly kind: 'read'; readonly names: readonly string[] } | { readonly kind: 'asks' };

const productReadingOf = (edition: PowerShellEdition, input: string): ProductReading => {
  const reading = powerShellDialect().read(input, SYNTAX_OF[edition]);
  if (!('analysis' in reading)) return { kind: 'asks' };
  return {
    kind: 'read',
    names: reading.analysis.segments.filter((segment) => segment.words.length > 0).map((segment) => (segment.words[0]?.literal === true ? segment.words[0].value : DYNAMIC_NAME)),
  };
};

type CorpusRow = { readonly input: string; readonly productAsks?: true };

const GRAMMAR_CORPUS: readonly CorpusRow[] = [
  { input: 'Get-ChildItem | Where-Object { $_.Length -gt 1 } | Select-Object Name' },
  { input: 'gci -Recurse | sort Length | select -First 3' },
  { input: '& git status' },
  { input: "& 'C:\\Program Files\\Git\\bin\\git.exe' log" },
  { input: '& $cmd arg' },
  { input: '& { Remove-Item x; Get-Item y }' },
  { input: 'ForEach-Object -Process { Write-Output $_ }' },
  { input: "iex 'Remove-Item x'" },
  { input: "Invoke-Expression 'Get-Content a.txt; Get-Item b'" },
  { input: 'Get-Content a.txt > out.txt 2>&1' },
  { input: 'Write-Output (Get-Date) >> log.txt' },
  { input: 'Write-Output "$(Get-Location) and $(Get-Item x)"' },
  { input: '$p = @{ Path = "x" }; Get-Item @p' },
  { input: "Set-Content -Path x -Value @'\nline $notexpanded\n'@" },
  { input: 'Write-Output @"\n$(Get-Item x)\n"@' },
  { input: 'cmd.exe /c --% echo %PATH% & dir', productAsks: true },
  { input: 'Write-Output \u2018typographic\u2019', productAsks: true },
  { input: 'Write-Output \u201ctypographic\u201d', productAsks: true },
];

const mismatchOf = (found: Found, env: NodeJS.ProcessEnv, row: CorpusRow): string | undefined => {
  const parser = parserNamesOf(found, env, row.input);
  const product = productReadingOf(found.edition, row.input);
  if (row.productAsks === true) return product.kind === 'asks' ? undefined : `${JSON.stringify(row.input)}: the product read ${JSON.stringify(product)} where it should ask; PowerShell: ${JSON.stringify(parser)}`;
  if (product.kind === 'asks') return `${JSON.stringify(row.input)}: the product asks; PowerShell: ${JSON.stringify(parser)}`;
  return JSON.stringify(product.names) === JSON.stringify(parser) ? undefined : `${JSON.stringify(row.input)}: product ${JSON.stringify(product.names)}, PowerShell ${JSON.stringify(parser)}`;
};

describe.runIf(FOUND.length > 0)('PowerShell grammar fidelity on a host with PowerShell', () => {
  let root = '';
  let env: Record<string, string> = {};

  beforeAll(async () => {
    root = fs.realpathSync(createTempRoot());
    env = homeEnv(root);
    installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
  }, WAIT_MS);

  afterAll(async () => {
    await removeTempRoot(root);
  });

  it(
    'P4: for every edition found, the product reads the corpus with the command names PowerShell\'s own parser finds, in order; every mismatch is listed by input',
    () => {
      const mismatches = FOUND.flatMap((found) => GRAMMAR_CORPUS.map((row) => mismatchOf(found, env, row)).flatMap((mismatch) => (mismatch === undefined ? [] : [`${found.edition} (${found.file}) ${mismatch}`])));
      process.stdout.write(`P4 editions: ${FOUND.map((found) => `${found.edition}=${found.file}`).join(', ')}; mismatches: ${mismatches.length}\n`);
      expect(mismatches).toEqual([]);
    },
    ROW_TIMEOUT_MS,
  );
});

describe.runIf(process.platform === 'win32')('PowerShell itself on a Windows host', () => {
  let root = '';
  let env: Record<string, string> = {};

  beforeAll(() => {
    root = fs.realpathSync(createTempRoot());
    env = homeEnv(root);
    fs.mkdirSync(env['APPDATA'] as string, { recursive: true });
    fs.mkdirSync(env['LOCALAPPDATA'] as string, { recursive: true });
  });

  afterAll(async () => {
    await removeTempRoot(root);
  });

  const isStoreFolder = (file: string): boolean => file.toLowerCase().split(/[\\/]/).includes('windowsapps');

  const realpathOrSelf = (file: string): string => {
    try {
      return fs.realpathSync.native(file);
    } catch {
      return file;
    }
  };

  const shellOf = (place: 'sandboxed' | 'unsandboxed') => powerShellShellOf({ probe: powerShellProbeOn(nodeFileSystem), env: process.env }, place);

  const runThroughShell = async (script: string) => {
    const shell = await shellOf('unsandboxed');
    const [file = '', ...args] = await shell.argvOf(script, env);
    const ran = spawnSync(file, args, { timeout: WAIT_MS, windowsHide: true, cwd: root, env: shell.envOf(env) });
    if (ran.error !== undefined) throw ran.error;
    if (ran.status === null) throw new Error(`${file} did not end within ${WAIT_MS} ms`);
    return { file, args, status: ran.status, stdout: Buffer.from(ran.stdout), stderr: Buffer.from(ran.stderr) };
  };

  const programFilesPwshIsFile = (): boolean => {
    const programFiles = process.env['ProgramFiles'];
    if (programFiles === undefined) return false;
    try {
      return fs.lstatSync(path.win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe')).isFile();
    } catch {
      return false;
    }
  };

  const whereFindsPwsh = (): boolean => {
    const ran = spawnSync('where.exe', ['pwsh'], { timeout: WAIT_MS, windowsHide: true });
    if (ran.error !== undefined) throw ran.error;
    if (ran.status === null) throw new Error(`where.exe did not end within ${WAIT_MS} ms`);
    return ran.status === 0;
  };

  const EDITION_OF_FILE: Readonly<Record<string, string>> = { 'pwsh.exe': 'Core', 'powershell.exe': 'Desktop' };

  it('P1: in each place the chosen PowerShell runs from the product argv and reports the edition its file name names; sandboxed never chooses WindowsApps; a Program Files pwsh is preferred, and without any pwsh both places choose powershell.exe', async () => {
    const chosen: Record<string, string> = {};
    for (const place of ['unsandboxed', 'sandboxed'] as const) {
      const shell = await shellOf(place);
      const [file = '', ...args] = await shell.argvOf('[Console]::Out.Write($PSVersionTable.PSEdition)', env);
      expect(file).toBe(shell.description);
      const ran = spawnSync(file, args, { timeout: WAIT_MS, windowsHide: true, cwd: root, env: shell.envOf(env) });
      if (ran.error !== undefined) throw ran.error;
      if (ran.status === null) throw new Error(`${file} did not end within ${WAIT_MS} ms`);
      const name = path.win32.basename(file).toLowerCase();
      chosen[place] = name;
      expect({ place, status: ran.status, edition: Buffer.from(ran.stdout).toString('utf8').trim() }).toEqual({ place, status: 0, edition: EDITION_OF_FILE[name] ?? `<unexpected file ${name}>` });
      if (place === 'sandboxed') {
        expect(isStoreFolder(file)).toBe(false);
        expect(isStoreFolder(realpathOrSelf(file))).toBe(false);
      }
      process.stdout.write(`P1 ${place}: ${file}\n`);
    }
    if (programFilesPwshIsFile()) expect(chosen).toEqual({ unsandboxed: 'pwsh.exe', sandboxed: 'pwsh.exe' });
    if (!programFilesPwshIsFile() && !whereFindsPwsh()) expect(chosen).toEqual({ unsandboxed: 'powershell.exe', sandboxed: 'powershell.exe' });
  });

  it('P2: the resolved argv runs -NoProfile -NonInteractive, prints non-ASCII text as its exact UTF-8 bytes, returns exit 3 for exit 3, and a parse error is non-zero with a message on stderr', async () => {
    const printed = await runThroughShell("Write-Output 'é漢字'");
    expect(printed.args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive']));
    expect(printed.status).toBe(0);
    const withoutNewline = printed.stdout.subarray(0, printed.stdout.length - (printed.stdout.at(-2) === 0x0d ? 2 : 1));
    expect([...withoutNewline]).toEqual([...Buffer.from('é漢字', 'utf8')]);
    expect(printed.stdout.at(-1)).toBe(0x0a);
    expect((await runThroughShell('exit 3')).status).toBe(3);
    const broken = await runThroughShell('Write-Output (');
    expect(broken.status).not.toBe(0);
    expect(broken.stderr.toString('utf8').trim()).not.toBe('');
  });

  const SURVIVING_COMMANDS: readonly (readonly [command: string, lines: readonly string[]])[] = [
    ["Write-Output 'single ''quoted'' text'", ["single 'quoted' text"]],
    ['Write-Output "double ""quoted"" text"', ['double "quoted" text']],
    ["Write-Output 'a $dollar $env:PATH'", ['a $dollar $env:PATH']],
    ['Write-Output "tick`ttab"', ['tick\ttab']],
    ["Write-Output 'C:\\path\\with\\double\\\\'", ['C:\\path\\with\\double\\\\']],
    ["Write-Output '\"\\\"quoted backslash\\\"'", ['"\\"quoted backslash\\"']],
    ["Write-Output '%PATH% ^caret & ampersand | pipe < >'", ['%PATH% ^caret & ampersand | pipe < >']],
    ["Write-Output 'é 漢字 Ω'", ['é 漢字 Ω']],
    ["Write-Output 'line one'\nWrite-Output 'line two'", ['line one', 'line two']],
    ["Write-Output ('trailing backslash\\')", ['trailing backslash\\']],
  ];

  it('P3: commands with quotes, $, backticks, backslashes, %, ^, &, unicode and newlines reach PowerShell intact and print the expected text', async () => {
    const wrong: string[] = [];
    for (const [command, lines] of SURVIVING_COMMANDS) {
      const ran = await runThroughShell(command);
      const printed = linesOf(ran.stdout.toString('utf8'));
      if (ran.status !== 0 || JSON.stringify(printed) !== JSON.stringify(lines)) wrong.push(`${JSON.stringify(command)}: exit ${ran.status}, printed ${JSON.stringify(printed)}, stderr ${JSON.stringify(ran.stderr.toString('utf8'))}`);
    }
    expect(wrong).toEqual([]);
  });

  const ALIAS_LISTING = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Alias | ForEach-Object { [Console]::Out.WriteLine(\"$($_.Name)`t$($_.Definition)\") }";

  const withoutExe = (definition: string): string => {
    const lower = definition.toLowerCase();
    return lower.endsWith('.exe') ? lower.slice(0, -'.exe'.length) : lower;
  };

  const aliasesOf = (found: Found, prelude: string): Record<string, string> => {
    const ran = runPowerShell(found.file, `${prelude}${ALIAS_LISTING}`, env);
    if (ran.status !== 0) throw new Error(`Get-Alias failed in ${found.file}: ${ran.stderr}`);
    return Object.fromEntries(linesOf(ran.stdout).map((line) => line.split('\t')).map(([name = '', definition = '']) => [name.toLowerCase(), withoutExe(definition)]));
  };

  it('P5: for every edition present, every alias of a fresh -NoProfile session is in the product table with its definition, and every table alias is reported with its definition once the modules exporting it are imported', () => {
    expect(FOUND.length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const found of FOUND) {
      const table = Object.fromEntries(Object.entries(POWERSHELL_ALIASES[found.edition]).map(([name, definition]) => [name.toLowerCase(), withoutExe(definition)]));
      for (const [name, definition] of Object.entries(aliasesOf(found, ''))) {
        if (table[name] !== definition) wrong.push(`${found.edition}: fresh session has ${name} -> ${definition}, table has ${table[name] ?? '<absent>'}`);
      }
      const names = Object.keys(table).join(',').replaceAll("'", "''");
      const importing = `$names = '${names}' -split ','; Get-Module -ListAvailable | Where-Object { $_.ExportedAliases.Count -gt 0 -and @($_.ExportedAliases.Keys | Where-Object { $names -contains $_ }).Count -gt 0 } | Import-Module -ErrorAction SilentlyContinue; `;
      const imported = aliasesOf(found, importing);
      for (const [name, definition] of Object.entries(table)) {
        const reported = imported[name];
        if (reported === undefined) wrong.push(`${found.edition}: table alias ${name} -> ${definition} is exported by no installed module`);
        else if (reported !== definition) wrong.push(`${found.edition}: table has ${name} -> ${definition}, PowerShell reports ${reported}`);
      }
    }
    expect(wrong).toEqual([]);
  }, ROW_TIMEOUT_MS);

  it('P6: the trailing-dot, trailing-space and 8.3 forms of a denied file are reported with their realpath and decision; the canonical form is denied', async () => {
    const folder = path.join(root, 'p6-equivalent-path-forms');
    fs.mkdirSync(folder);
    const secret = path.join(folder, 'secret.txt');
    fs.writeFileSync(secret, 'secret');
    const anyPowerShell = FOUND[0];
    if (anyPowerShell === undefined) throw new Error('no PowerShell was found on PATH');
    const shortName = runPowerShell(anyPowerShell.file, `[Console]::Out.Write((New-Object -ComObject Scripting.FileSystemObject).GetFile('${secret.replaceAll("'", "''")}').ShortPath)`, env);
    expect(shortName.status).toBe(0);
    const forms: readonly (readonly [string, string])[] = [
      ['canonical', secret],
      ['trailing dot', `${secret}.`],
      ['trailing space', `${secret} `],
      ['8.3 short name', shortName.stdout.trim()],
    ];
    installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
    const home = path.join(root, 'p6-home');
    fs.mkdirSync(home);
    const signal = AbortSignal.timeout(WAIT_MS);
    const host = createPolicyFilesystem();
    const rules = [parseRule('Read(/secret.txt)', { effect: 'deny', origin: 'user', source: 'user-settings', settingsRoot: folder, home, cwd: folder })];
    const fileRules = await computeFileRules(rules, [folder], null, ruleEnforcementOf('none'), askedBy(host, signal));
    const decisionOf = async (target: string): Promise<Decision> =>
      decide({
        tool: BASH_TOOL,
        subject: { kind: 'command', tool: 'Bash', command: `Get-Content -LiteralPath '${target.replaceAll("'", "''")}'`, syntax: 'powershell-core' },
        mode: 'manual',
        rules,
        roots: [folder],
        secretLocations: testSecretLocations(home),
        home,
        cwd: folder,
        fileRules,
        protectedSet: EMPTY_PROTECTED_SET,
        fs: settleGlobs(host, EMPTY_GLOB_TABLE, signal),
        searchPath: process.env['PATH'],
        isWritable: isWritableFor([folder]),
      });
    const report: { form: string; target: string; realpath: string; kind: string; source: string }[] = [];
    for (const [form, target] of forms) {
      const realpath = realpathOrCode(target);
      const decision = await decisionOf(target);
      report.push({ form, target, realpath, kind: decision.kind, source: decision.source });
    }
    process.stdout.write(`P6 ${JSON.stringify(report, null, 2)}\n`);
    expect(report[0]).toMatchObject({ form: 'canonical', kind: 'deny', source: 'rule' });
  });
});
