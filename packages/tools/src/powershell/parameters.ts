import type { PowerShellEdition } from './edition.ts';

export type ParameterRow = {
  readonly names: readonly string[];
  readonly takesValue: boolean;
  readonly wildcards: boolean;
  readonly position: number | null;
  readonly path: boolean;
  readonly sets: readonly string[] | null;
};

export type PathEffect = 'reads' | 'writes';

export type CmdletParameters = { readonly effect: PathEffect; readonly parameters: readonly ParameterRow[] };

const SWITCH_TYPE = 'SwitchParameter';

const PATH_PARAMETERS: ReadonlySet<string> = new Set(['Path', 'LiteralPath', 'FilePath']);

const NAMED = null;

const ALL_SETS = null;

const row = (name: string, type: string, aliases: readonly string[], wildcards: boolean, position: number | null): ParameterRow => ({
  names: [name, ...aliases],
  takesValue: type !== SWITCH_TYPE,
  wildcards,
  position,
  path: PATH_PARAMETERS.has(name),
  sets: ALL_SETS,
});

const inSets = (sets: readonly string[], parameter: ParameterRow): ParameterRow => ({ ...parameter, sets });

export const COMMON_PARAMETERS: readonly ParameterRow[] = [
  row('Debug', 'SwitchParameter', ['db'], false, NAMED),
  row('ErrorAction', 'ActionPreference', ['ea'], false, NAMED),
  row('ErrorVariable', 'String', ['ev'], false, NAMED),
  row('InformationAction', 'ActionPreference', ['infa'], false, NAMED),
  row('InformationVariable', 'String', ['iv'], false, NAMED),
  row('OutBuffer', 'Int32', ['ob'], false, NAMED),
  row('OutVariable', 'String', ['ov'], false, NAMED),
  row('PipelineVariable', 'String', ['pv'], false, NAMED),
  row('ProgressAction', 'ActionPreference', ['proga'], false, NAMED),
  row('Verbose', 'SwitchParameter', ['vb'], false, NAMED),
  row('WarningAction', 'ActionPreference', ['wa'], false, NAMED),
  row('WarningVariable', 'String', ['wv'], false, NAMED),
];

const GET_CONTENT_CORE: readonly ParameterRow[] = [
  row('AsByteStream', 'SwitchParameter', [], false, NAMED),
  row('Credential', 'PSCredential', [], false, NAMED),
  row('Delimiter', 'String', [], false, NAMED),
  row('Encoding', 'Encoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Filter', 'String', [], true, NAMED),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Literal Path'], row('LiteralPath', 'String[]', ['PSPath', 'LP'], false, NAMED)),
  inSets(['Path'], row('Path', 'String[]', [], true, 0)),
  row('Raw', 'SwitchParameter', [], false, NAMED),
  row('ReadCount', 'Int64', [], false, NAMED),
  row('Stream', 'String', [], false, NAMED),
  row('Tail', 'Int32', ['Last'], false, NAMED),
  row('TotalCount', 'Int64', ['First', 'Head'], false, NAMED),
  row('Wait', 'SwitchParameter', [], false, NAMED),
];

const GET_CONTENT_DESKTOP: readonly ParameterRow[] = [
  row('Credential', 'PSCredential', [], false, NAMED),
  row('Delimiter', 'String', [], false, NAMED),
  row('Encoding', 'FileSystemCmdletProviderEncoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Filter', 'String', [], true, NAMED),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Literal Path'], row('LiteralPath', 'String[]', ['PSPath'], false, NAMED)),
  inSets(['Path'], row('Path', 'String[]', [], true, 0)),
  row('Raw', 'SwitchParameter', [], false, NAMED),
  row('ReadCount', 'Int64', [], false, NAMED),
  row('Stream', 'String', [], false, NAMED),
  row('Tail', 'Int32', ['Last'], false, NAMED),
  row('TotalCount', 'Int64', ['First', 'Head'], false, NAMED),
  row('UseTransaction', 'SwitchParameter', ['usetx'], false, NAMED),
  row('Wait', 'SwitchParameter', [], false, NAMED),
];

const SELECT_STRING_CORE: readonly ParameterRow[] = [
  row('AllMatches', 'SwitchParameter', [], false, NAMED),
  row('CaseSensitive', 'SwitchParameter', [], false, NAMED),
  row('Context', 'Int32[]', [], false, NAMED),
  row('Culture', 'String', [], false, NAMED),
  row('Encoding', 'Encoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Object', 'Object Raw'], row('InputObject', 'PSObject', [], false, NAMED)),
  row('List', 'SwitchParameter', [], false, NAMED),
  inSets(['Literal File Raw', 'Literal File'], row('LiteralPath', 'String[]', ['PSPath', 'LP'], false, NAMED)),
  row('NoEmphasis', 'SwitchParameter', [], false, NAMED),
  row('NotMatch', 'SwitchParameter', [], false, NAMED),
  inSets(['File', 'File Raw'], row('Path', 'String[]', [], true, 1)),
  row('Pattern', 'String[]', [], false, 0),
  inSets(['File', 'Object', 'Literal File'], row('Quiet', 'SwitchParameter', [], false, NAMED)),
  inSets(['Object Raw', 'File Raw', 'Literal File Raw'], row('Raw', 'SwitchParameter', [], false, NAMED)),
  row('SimpleMatch', 'SwitchParameter', [], false, NAMED),
];

const SELECT_STRING_DESKTOP: readonly ParameterRow[] = [
  row('AllMatches', 'SwitchParameter', [], false, NAMED),
  row('CaseSensitive', 'SwitchParameter', [], false, NAMED),
  row('Context', 'Int32[]', [], false, NAMED),
  row('Encoding', 'String', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Object'], row('InputObject', 'PSObject', [], false, NAMED)),
  row('List', 'SwitchParameter', [], false, NAMED),
  inSets(['Literal File'], row('LiteralPath', 'String[]', ['PSPath'], false, NAMED)),
  row('NotMatch', 'SwitchParameter', [], false, NAMED),
  inSets(['File'], row('Path', 'String[]', [], true, 1)),
  row('Pattern', 'String[]', [], false, 0),
  row('Quiet', 'SwitchParameter', [], false, NAMED),
  row('SimpleMatch', 'SwitchParameter', [], false, NAMED),
];

const SET_CONTENT_CORE: readonly ParameterRow[] = [
  row('AsByteStream', 'SwitchParameter', [], false, NAMED),
  row('Confirm', 'SwitchParameter', ['cf'], false, NAMED),
  row('Credential', 'PSCredential', [], false, NAMED),
  row('Encoding', 'Encoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Filter', 'String', [], true, NAMED),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Literal Path'], row('LiteralPath', 'String[]', ['PSPath', 'LP'], false, NAMED)),
  row('NoNewline', 'SwitchParameter', [], false, NAMED),
  row('PassThru', 'SwitchParameter', [], false, NAMED),
  inSets(['Path'], row('Path', 'String[]', [], true, 0)),
  row('Stream', 'String', [], false, NAMED),
  row('Value', 'Object[]', [], false, 1),
  row('WhatIf', 'SwitchParameter', ['wi'], false, NAMED),
];

const SET_CONTENT_DESKTOP: readonly ParameterRow[] = [
  row('Confirm', 'SwitchParameter', ['cf'], false, NAMED),
  row('Credential', 'PSCredential', [], false, NAMED),
  row('Encoding', 'FileSystemCmdletProviderEncoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Filter', 'String', [], true, NAMED),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Literal Path'], row('LiteralPath', 'String[]', ['PSPath'], false, NAMED)),
  row('NoNewline', 'SwitchParameter', [], false, NAMED),
  row('PassThru', 'SwitchParameter', [], false, NAMED),
  inSets(['Path'], row('Path', 'String[]', [], true, 0)),
  row('Stream', 'String', [], false, NAMED),
  row('UseTransaction', 'SwitchParameter', ['usetx'], false, NAMED),
  row('Value', 'Object[]', [], false, 1),
  row('WhatIf', 'SwitchParameter', ['wi'], false, NAMED),
];

const ADD_CONTENT_CORE: readonly ParameterRow[] = [
  row('AsByteStream', 'SwitchParameter', [], false, NAMED),
  row('Confirm', 'SwitchParameter', ['cf'], false, NAMED),
  row('Credential', 'PSCredential', [], false, NAMED),
  row('Encoding', 'Encoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Filter', 'String', [], true, NAMED),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Literal Path'], row('LiteralPath', 'String[]', ['PSPath', 'LP'], false, NAMED)),
  row('NoNewline', 'SwitchParameter', [], false, NAMED),
  row('PassThru', 'SwitchParameter', [], false, NAMED),
  inSets(['Path'], row('Path', 'String[]', [], true, 0)),
  row('Stream', 'String', [], false, NAMED),
  row('Value', 'Object[]', [], false, 1),
  row('WhatIf', 'SwitchParameter', ['wi'], false, NAMED),
];

const ADD_CONTENT_DESKTOP: readonly ParameterRow[] = [
  row('Confirm', 'SwitchParameter', ['cf'], false, NAMED),
  row('Credential', 'PSCredential', [], false, NAMED),
  row('Encoding', 'FileSystemCmdletProviderEncoding', [], false, NAMED),
  row('Exclude', 'String[]', [], true, NAMED),
  row('Filter', 'String', [], true, NAMED),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('Include', 'String[]', [], true, NAMED),
  inSets(['Literal Path'], row('LiteralPath', 'String[]', ['PSPath'], false, NAMED)),
  row('NoNewline', 'SwitchParameter', [], false, NAMED),
  row('PassThru', 'SwitchParameter', [], false, NAMED),
  inSets(['Path'], row('Path', 'String[]', [], true, 0)),
  row('Stream', 'String', [], false, NAMED),
  row('UseTransaction', 'SwitchParameter', ['usetx'], false, NAMED),
  row('Value', 'Object[]', [], false, 1),
  row('WhatIf', 'SwitchParameter', ['wi'], false, NAMED),
];

const OUT_FILE_CORE: readonly ParameterRow[] = [
  row('Append', 'SwitchParameter', [], false, NAMED),
  row('Confirm', 'SwitchParameter', ['cf'], false, NAMED),
  row('Encoding', 'Encoding', [], false, 1),
  inSets(['By Path'], row('FilePath', 'String', ['Path'], false, 0)),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('InputObject', 'PSObject', [], false, NAMED),
  inSets(['By Literal Path'], row('LiteralPath', 'String', ['PSPath', 'LP'], false, NAMED)),
  row('NoClobber', 'SwitchParameter', ['NoOverwrite'], false, NAMED),
  row('NoNewline', 'SwitchParameter', [], false, NAMED),
  row('WhatIf', 'SwitchParameter', ['wi'], false, NAMED),
  row('Width', 'Int32', [], false, NAMED),
];

const OUT_FILE_DESKTOP: readonly ParameterRow[] = [
  row('Append', 'SwitchParameter', [], false, NAMED),
  row('Confirm', 'SwitchParameter', ['cf'], false, NAMED),
  row('Encoding', 'String', [], false, 1),
  inSets(['By Path'], row('FilePath', 'String', [], false, 0)),
  row('Force', 'SwitchParameter', [], false, NAMED),
  row('InputObject', 'PSObject', [], false, NAMED),
  inSets(['By Literal Path'], row('LiteralPath', 'String', ['PSPath'], false, NAMED)),
  row('NoClobber', 'SwitchParameter', ['NoOverwrite'], false, NAMED),
  row('NoNewline', 'SwitchParameter', [], false, NAMED),
  row('WhatIf', 'SwitchParameter', ['wi'], false, NAMED),
  row('Width', 'Int32', [], false, NAMED),
];

const TEE_OBJECT_CORE: readonly ParameterRow[] = [
  inSets(['File'], row('Append', 'SwitchParameter', [], false, NAMED)),
  row('Encoding', 'Encoding', [], false, 1),
  inSets(['File'], row('FilePath', 'String', ['Path'], true, 0)),
  row('InputObject', 'PSObject', [], false, NAMED),
  inSets(['Literal File'], row('LiteralPath', 'String', ['PSPath', 'LP'], false, NAMED)),
  inSets(['Variable'], row('Variable', 'String', [], false, NAMED)),
];

const TEE_OBJECT_DESKTOP: readonly ParameterRow[] = [
  inSets(['File'], row('Append', 'SwitchParameter', [], false, NAMED)),
  inSets(['File'], row('FilePath', 'String', [], true, 0)),
  row('InputObject', 'PSObject', [], false, NAMED),
  inSets(['Literal File'], row('LiteralPath', 'String', ['PSPath'], false, NAMED)),
  inSets(['Variable'], row('Variable', 'String', [], false, NAMED)),
];

export const PATH_CMDLETS: Readonly<Record<PowerShellEdition, Readonly<Record<string, CmdletParameters>>>> = {
  core: {
    'get-content': { effect: 'reads', parameters: GET_CONTENT_CORE },
    'select-string': { effect: 'reads', parameters: SELECT_STRING_CORE },
    'set-content': { effect: 'writes', parameters: SET_CONTENT_CORE },
    'add-content': { effect: 'writes', parameters: ADD_CONTENT_CORE },
    'out-file': { effect: 'writes', parameters: OUT_FILE_CORE },
    'tee-object': { effect: 'writes', parameters: TEE_OBJECT_CORE },
  },
  desktop: {
    'get-content': { effect: 'reads', parameters: GET_CONTENT_DESKTOP },
    'select-string': { effect: 'reads', parameters: SELECT_STRING_DESKTOP },
    'set-content': { effect: 'writes', parameters: SET_CONTENT_DESKTOP },
    'add-content': { effect: 'writes', parameters: ADD_CONTENT_DESKTOP },
    'out-file': { effect: 'writes', parameters: OUT_FILE_DESKTOP },
    'tee-object': { effect: 'writes', parameters: TEE_OBJECT_DESKTOP },
  },
};
