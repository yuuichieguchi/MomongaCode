import { makeAnalysis, makeSegment, makeWord } from '@momonga/policy';
import type { CommandReading, Joint, ReaderPath, ReaderRedirect, Word, WordParts } from '@momonga/policy';
import { boundPathsOf } from './binding.ts';
import type { ArgumentElement, CommandArgument } from './binding.ts';
import type { PowerShellEdition } from './edition.ts';
import { PowerShellGrammarError } from './grammar.ts';
import type { PowerShellGrammar, PowerShellNode, PowerShellTree } from './grammar.ts';
import { identityOf } from './names.ts';
import { classifyPath } from './paths.ts';
import type { ClassifiedPath } from './paths.ts';

export const STRUCTURAL_NODE_TYPES: readonly string[] = [
  'program', 'statement_list', 'pipeline', 'pipeline_chain', 'pipeline_chain_tail', 'statement_block', 'script_block', 'script_block_body', 'script_block_expression', 'named_block',
  'named_block_list', 'if_statement', 'elseif_clauses', 'elseif_clause', 'else_clause', 'while_statement', 'while_condition', 'do_statement', 'for_statement', 'for_initializer',
  'for_condition', 'for_iterator', 'foreach_statement', 'switch_statement', 'switch_condition', 'switch_body', 'switch_clauses', 'switch_clause', 'switch_clause_condition', 'try_statement',
  'catch_clauses', 'catch_clause', 'finally_clause', 'trap_statement', 'function_statement', 'flow_control_statement', 'assignment_expression', 'left_assignment_expression', 'logical_expression',
  'bitwise_expression', 'comparison_expression', 'additive_expression', 'multiplicative_expression', 'format_expression', 'range_expression', 'array_literal_expression', 'unary_expression',
  'expression_with_unary_operator', 'logical_argument_expression', 'bitwise_argument_expression', 'comparison_argument_expression', 'additive_argument_expression',
  'multiplicative_argument_expression', 'format_argument_expression', 'range_argument_expression', 'argument_expression', 'argument_expression_list', 'argument_list', 'parenthesized_expression',
  'sub_expression', 'array_expression', 'hash_literal_expression', 'hash_literal_body', 'hash_entry', 'key_expression', 'invokation_expression', 'invokation_foreach_expression', 'member_access',
  'member_name', 'element_access', 'cast_expression', 'pre_increment_expression', 'pre_decrement_expression', 'post_increment_expression', 'post_decrement_expression', 'string_literal',
  'expandable_string_literal', 'expandable_here_string_literal', 'param_block', 'parameter_list', 'script_parameter', 'script_parameter_default', 'function_parameter_declaration', 'attribute_list',
  'attribute', 'attribute_arguments', 'attribute_argument', 'command', 'command_elements', 'command_name_expr', 'path_command_name', 'redirections', 'redirection', 'redirected_file_name',
  'label_expression',
];

export const WORD_NODE_TYPES: readonly string[] = [
  'command_name', 'generic_token', 'command_parameter', 'verbatim_string_characters', 'verbatim_here_string_characters', 'variable', 'braced_variable', 'integer_literal',
  'decimal_integer_literal', 'hexadecimal_integer_literal', 'real_literal', 'path_command_name_token',
];

export const IGNORED_NODE_TYPES: readonly string[] = [
  'comment', 'empty_statement', 'command_argument_sep', 'background_operator', 'assignement_operator', 'comparison_operator', 'format_operator', 'file_redirection_operator',
  'merging_redirection_operator', 'command_invokation_operator', 'simple_name', 'type_literal', 'type_spec', 'type_name', 'type_identifier', 'array_type_name', 'generic_type_name',
  'generic_type_arguments', 'dimension', 'attribute_name', 'function_name', 'block_name', 'label', 'foreach_parameter', 'switch_parameters', 'switch_parameter', 'catch_type_list',
  'enum_statement', 'enum_member',
];

export const UNHANDLED_NODE_TYPES: readonly string[] = [
  'stop_parsing', 'verbatim_command_argument', 'class_statement', 'class_property_definition', 'class_method_definition', 'class_method_parameter_list', 'class_method_parameter',
  'class_attribute', 'data_statement', 'data_name', 'data_commands_allowed', 'data_commands_list', 'data_command', 'inlinescript_statement', 'parallel_statement', 'sequence_statement',
  'switch_filename',
];

const DESCENDED: ReadonlySet<string> = new Set([...STRUCTURAL_NODE_TYPES, ...WORD_NODE_TYPES]);
const IGNORED: ReadonlySet<string> = new Set(IGNORED_NODE_TYPES);

const UNWRAPPED: ReadonlySet<string> = new Set([
  'array_literal_expression', 'unary_expression', 'logical_expression', 'bitwise_expression', 'comparison_expression', 'additive_expression', 'multiplicative_expression', 'format_expression',
  'range_expression', 'logical_argument_expression', 'bitwise_argument_expression', 'comparison_argument_expression', 'additive_argument_expression', 'multiplicative_argument_expression',
  'format_argument_expression', 'range_argument_expression',
]);

const NUMBERS: ReadonlySet<string> = new Set(['integer_literal', 'real_literal']);
const SIGNS: ReadonlySet<string> = new Set(['-', '+']);
const BARE_NAME_TOKENS: ReadonlySet<string> = new Set(['command_name', 'path_command_name_token']);
const BARE_TOKENS: ReadonlySet<string> = new Set(['generic_token', 'command_parameter', ...BARE_NAME_TOKENS]);

const NON_ASCII = 'non-ASCII character';
const TOO_DEEP = 'nesting too deep';

const TYPOGRAPHIC = /[\u2013-\u2015\u2018-\u201e]/;
const GROUPING = /[(){}]/;
const ANGLE = /[<>]/;
const QUOTE = /['"]/;
const EXPANDING = /[$`]/;
const COMPACT_REDIRECTION = /^[*1-6]?(>>|>)([\s\S]*)$/;

const MAX_PAYLOAD_DEPTH = 8;
const ALTERED_BY_ARGUMENT_PASSING = /"|\\$/;
const INVOKE_EXPRESSION = 'invoke-expression';
const PAYLOAD_HOSTS: ReadonlySet<string> = new Set([INVOKE_EXPRESSION, 'pwsh', 'powershell', 'cmd']);
const PAYLOAD_EDITION: Readonly<Record<string, PowerShellEdition>> = { pwsh: 'core', powershell: 'desktop' };
const LOCATION_COMMANDS: ReadonlySet<string> = new Set(['set-location', 'push-location', 'pop-location']);
const DRIVE_LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const LOCATION_FUNCTIONS: ReadonlySet<string> = new Set(['cd..', 'cd/', 'cd~', ...[...DRIVE_LETTERS].map((letter) => `${letter}:`)]);
const SCRIPT_SUFFIX = '.ps1';
const CLI_SWITCHES: ReadonlySet<string> = new Set(['nologo', 'noprofile']);
const CLI_COMMAND: ReadonlySet<string> = new Set(['command', 'c']);
const CLI_COMMAND_LONG: ReadonlySet<string> = new Set(['command']);
const CLI_FILE = 'file';
const CLI_SHORT_FILE = 'f';
const STANDARD_INPUT = '-';
const CLI_PARAMETER_START = /^[\s\u0085/-]/;
const END_OF_PARAMETERS = '--';
const ARRAY_SEPARATOR = ',';
const DOT_SOURCE = '.';
const DEFERRING: ReadonlySet<string> = new Set(['function_statement', 'script_block_expression', 'trap_statement']);

type PowerShellReaderOptions = { readonly grammar: PowerShellGrammar; readonly commandName: (text: string) => string; readonly edition: PowerShellEdition };

type Refusal = { readonly refused: 'statement' };

const REFUSED_STATEMENT: Refusal = { refused: 'statement' };

type TokenClass = 'literal' | 'dynamic' | 'redirection' | Refusal;

type Chain = { readonly andOr: boolean; readonly background: boolean; readonly members: number[] };

type LevelSegment = {
  readonly text: string;
  readonly words: readonly Word[];
  readonly joint: Joint;
  readonly unanalysable: boolean;
  readonly nameIsStatic: boolean;
  readonly neverPrefix: boolean;
};

type PendingSegment = Omit<LevelSegment, 'joint'> & { readonly place: Chain | Joint };

type Channel = 'reads' | 'writes' | 'redirect';

type Candidate = { readonly at: number; readonly channel: Channel; readonly path: ClassifiedPath; readonly statement: number; readonly deferred: boolean };

type Level = { readonly segments: readonly LevelSegment[]; readonly candidates: readonly Candidate[]; readonly moved: ReadonlySet<number> };

type LevelReading = { readonly level: Level } | { readonly unsupported: string };

type Frame = {
  readonly node: PowerShellNode;
  readonly top: PowerShellNode | null;
  readonly topList: boolean;
  readonly backgrounded: boolean;
  readonly chain: Chain | null;
  readonly deferred: boolean;
  readonly leadStart: number | null;
};

type Item = { readonly node: PowerShellNode; readonly words: readonly WordParts[]; readonly redirection: boolean; readonly target: ArgumentElement | null };

type Group = { readonly items: Item[]; readonly afterColon: boolean; readonly commaBefore: boolean; readonly separatorInToken: boolean; readonly redirected: boolean };

type Built = {
  readonly words: readonly Word[];
  readonly nameIsStatic: boolean;
  readonly block: boolean;
  readonly args: readonly CommandArgument[];
  readonly redirects: readonly ArgumentElement[];
};

type PayloadForm = { readonly payload: string } | { readonly payload: null; readonly readable: boolean };

const UNREADABLE_PAYLOAD: PayloadForm = { payload: null, readable: false };
const NOTHING_TO_READ: PayloadForm = { payload: null, readable: true };

const namedChildrenOf = (node: PowerShellNode): PowerShellNode[] => node.children.filter((child) => child.named);

const quotesClose = (token: string): boolean => {
  let open: string | null = null;
  for (const character of token) {
    if (open === null) {
      if (character === "'" || character === '"') open = character;
    } else if (character === open) open = null;
  }
  return open === null;
};

const classOfBareToken = (token: string, asName: boolean): TokenClass => {
  if (token.includes('$(')) return REFUSED_STATEMENT;
  if (GROUPING.test(token)) return REFUSED_STATEMENT;
  if (ANGLE.test(token)) {
    if (asName) return REFUSED_STATEMENT;
    const compact = COMPACT_REDIRECTION.exec(token);
    const target = compact?.[2];
    return target !== undefined && target !== '' && !target.startsWith('&') ? 'redirection' : REFUSED_STATEMENT;
  }
  if (QUOTE.test(token)) return quotesClose(token) ? 'dynamic' : REFUSED_STATEMENT;
  if (EXPANDING.test(token)) return 'dynamic';
  return 'literal';
};

const isRefusal = (value: unknown): value is Refusal => typeof value === 'object' && value !== null && 'refused' in value;

const soleLiteralOf = (elements: readonly ArgumentElement[]): string | null => {
  const only = elements[0];
  return elements.length === 1 && only !== undefined && only.literal && only.value !== STANDARD_INPUT ? only.value : null;
};

const formDecidingLiteralOf = (elements: readonly ArgumentElement[]): string | null => {
  const value = soleLiteralOf(elements);
  return value === null || value === '' || ALTERED_BY_ARGUMENT_PASSING.test(value) ? null : value;
};

const isParameter = (arg: CommandArgument | undefined, names: ReadonlySet<string>): boolean => arg?.kind === 'parameter' && arg.colon === null && names.has(arg.name.toLowerCase());

const invokeExpressionPayloadOf = (args: readonly CommandArgument[]): PayloadForm => {
  const [first, second] = args;
  let payload: string | null = null;
  if (args.length === 1 && first?.kind === 'value') payload = soleLiteralOf(first.elements);
  if (args.length === 1 && first?.kind === 'parameter' && first.colon !== null && CLI_COMMAND_LONG.has(first.name.toLowerCase())) payload = soleLiteralOf(first.colon);
  if (args.length === 2 && isParameter(first, CLI_COMMAND_LONG) && second?.kind === 'value') payload = soleLiteralOf(second.elements);
  return payload === null ? UNREADABLE_PAYLOAD : { payload };
};

const cliPayloadOf = (identity: string, args: readonly CommandArgument[], edition: PowerShellEdition): PayloadForm => {
  let index = 0;
  while (isParameter(args[index], CLI_SWITCHES)) index += 1;
  const head = args[index];
  const next = args[index + 1];
  if (isParameter(head, CLI_COMMAND)) {
    if (PAYLOAD_EDITION[identity] !== edition || index + 2 !== args.length || next?.kind !== 'value') return UNREADABLE_PAYLOAD;
    const payload = formDecidingLiteralOf(next.elements);
    return payload === null ? UNREADABLE_PAYLOAD : { payload };
  }
  const fileNames: ReadonlySet<string> = new Set(identity === 'pwsh' ? [CLI_FILE, CLI_SHORT_FILE] : [CLI_FILE]);
  if (isParameter(head, fileNames)) return next?.kind === 'value' && formDecidingLiteralOf(next.elements) !== null ? NOTHING_TO_READ : UNREADABLE_PAYLOAD;
  if (identity === 'pwsh' && index === 0 && head?.kind === 'value') {
    const script = formDecidingLiteralOf(head.elements);
    return script !== null && !CLI_PARAMETER_START.test(script) ? NOTHING_TO_READ : UNREADABLE_PAYLOAD;
  }
  return UNREADABLE_PAYLOAD;
};

const payloadFormOf = (identity: string, args: readonly CommandArgument[], edition: PowerShellEdition): PayloadForm => {
  if (identity === INVOKE_EXPRESSION) return invokeExpressionPayloadOf(args);
  if (Object.hasOwn(PAYLOAD_EDITION, identity)) return cliPayloadOf(identity, args, edition);
  return UNREADABLE_PAYLOAD;
};

const locationFilterOf = (moved: ReadonlySet<number>): ((candidate: Candidate) => boolean) => {
  let earliest = Number.POSITIVE_INFINITY;
  for (const statement of moved) earliest = Math.min(earliest, statement);
  return (candidate) => !candidate.path.relative || moved.size === 0 || (!candidate.deferred && candidate.statement < earliest);
};

const hereStringBody = (slice: string): string => {
  const first = slice.indexOf('\n');
  const last = slice.lastIndexOf('\n');
  if (first === -1 || last <= first) return '';
  const body = slice.slice(first + 1, last);
  return body.endsWith('\r') ? body.slice(0, -1) : body;
};

const WHOLE_VERBATIM = /^'(?:[^']|'')*'$/;
const WHOLE_EXPANDABLE = /^"(?:[^"]|"")*"$/;

const verbatimValue = (text: string): string => text.slice(1, -1).replaceAll("''", "'");

const expandableValue = (text: string): string | null => (EXPANDING.test(text) ? null : text.slice(1, -1).replaceAll('""', '"'));

const leadStartOf = (parent: PowerShellNode, index: number): number | null => {
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const sibling = parent.children[earlier] as PowerShellNode;
    if (sibling.named && sibling.type !== 'comment') return sibling.start;
  }
  return null;
};

const bareTarget = (text: string): ArgumentElement | Refusal => {
  const tokenClass = ANGLE.test(text) ? REFUSED_STATEMENT : classOfBareToken(text, false);
  return isRefusal(tokenClass) ? tokenClass : { value: text, literal: tokenClass === 'literal' };
};

const quotedTarget = (text: string): ArgumentElement | Refusal => {
  if (WHOLE_VERBATIM.test(text)) return { value: verbatimValue(text), literal: true };
  const expanded = WHOLE_EXPANDABLE.test(text) ? expandableValue(text) : null;
  if (expanded !== null) return { value: expanded, literal: true };
  return bareTarget(text);
};

export const createPowerShellReader = ({ grammar, commandName, edition }: PowerShellReaderOptions): ((command: string) => CommandReading) => {
  const parsed = (command: string): PowerShellTree | null => {
    try {
      return grammar.parse(command);
    } catch (error) {
      if (error instanceof PowerShellGrammarError && error.reason === 'nesting-too-deep') return null;
      throw error;
    }
  };

  const readLevel = (command: string, depth: number): LevelReading => {
    const whole = command.trim();
    if (whole === '') return { level: { segments: [], candidates: [], moved: new Set() } };
    if (TYPOGRAPHIC.test(command)) return { unsupported: NON_ASCII };
    const tree = parsed(command);
    if (tree === null) return { unsupported: TOO_DEEP };

    const slice = (node: PowerShellNode): string => command.slice(node.start, node.end);
    const statementPart = (top: PowerShellNode | null): string => {
      const part = top === null ? '' : slice(top).trim();
      return part === '' ? whole : part;
    };

    const rootTopList = (frame: Frame, child: PowerShellNode): { top: PowerShellNode | null; topList: boolean } => {
      if (frame.topList) return { top: child, topList: false };
      return { top: frame.top, topList: frame.node === tree.root && tree.root.type === 'program' && child.type === 'statement_list' };
    };

    if (tree.hasError) {
      const scanned: Frame[] = [{ node: tree.root, top: null, topList: false, backgrounded: false, chain: null, deferred: false, leadStart: null }];
      for (let frame = scanned.pop(); frame !== undefined; frame = scanned.pop()) {
        const { node } = frame;
        if (node.type === 'ERROR' || node.missing) return { unsupported: node === tree.root ? whole : statementPart(frame.top) };
        for (let index = node.children.length - 1; index >= 0; index -= 1) {
          const child = node.children[index] as PowerShellNode;
          scanned.push({ node: child, ...rootTopList(frame, child), backgrounded: false, chain: null, deferred: false, leadStart: null });
        }
      }
      return { unsupported: whole };
    }

    const stringWord = (node: PowerShellNode): WordParts => {
      const inner = namedChildrenOf(node)[0];
      const source = slice(node);
      if (inner === undefined) return { value: source, literal: false, plain: false };
      const text = slice(inner);
      switch (inner.type) {
        case 'verbatim_string_characters':
          return { value: verbatimValue(text), literal: true, plain: false };
        case 'expandable_string_literal': {
          const value = expandableValue(text);
          return value === null ? { value: source, literal: false, plain: false } : { value, literal: true, plain: false };
        }
        case 'verbatim_here_string_characters':
          return { value: hereStringBody(text), literal: true, plain: false };
        case 'expandable_here_string_literal':
          return EXPANDING.test(text) ? { value: source, literal: false, plain: false } : { value: hereStringBody(text), literal: true, plain: false };
        default:
          return { value: source, literal: false, plain: false };
      }
    };

    const unwrapped = (node: PowerShellNode): PowerShellNode => {
      let current = node;
      for (let only = namedChildrenOf(current); UNWRAPPED.has(current.type) && only.length === 1; only = namedChildrenOf(current)) current = only[0] as PowerShellNode;
      return current;
    };

    const isSignedNumber = (node: PowerShellNode): boolean => {
      if (node.type !== 'expression_with_unary_operator') return false;
      const sign = node.children[0];
      const operands = namedChildrenOf(node);
      const operand = operands[0];
      return sign !== undefined && !sign.named && SIGNS.has(sign.type) && operands.length === 1 && operand !== undefined && NUMBERS.has(unwrapped(operand).type);
    };

    const valueWord = (node: PowerShellNode): WordParts => {
      const value = unwrapped(node);
      if (value.type === 'string_literal') return stringWord(value);
      if (NUMBERS.has(value.type) || isSignedNumber(value)) return { value: slice(value), literal: true, plain: true };
      return { value: slice(value), literal: false, plain: false };
    };

    const expressionWords = (node: PowerShellNode): WordParts[] => {
      const value = unwrapped(node);
      const elements = namedChildrenOf(value);
      if (value.type === 'array_literal_expression' && elements.length > 1) return elements.map(valueWord);
      return [valueWord(value)];
    };

    const fileTargetOf = (redirection: PowerShellNode): ArgumentElement | Refusal | null => {
      if (!redirection.children.some((child) => child.type === 'file_redirection_operator')) return null;
      const name = redirection.children.find((child) => child.type === 'redirected_file_name');
      const values = name === undefined ? [] : namedChildrenOf(name).filter((child) => child.type !== 'command_argument_sep');
      const only = values[0];
      if (values.length !== 1 || only === undefined) return { value: '', literal: false };
      if (only.type === 'generic_token') return bareTarget(slice(only));
      const words = expressionWords(only);
      const word = words[0];
      return words.length === 1 && word !== undefined ? { value: word.value, literal: word.literal } : { value: slice(only), literal: false };
    };

    const elementItem = (node: PowerShellNode): Item | Refusal => {
      if (node.type === 'generic_token' || node.type === 'command_parameter') {
        const token = slice(node);
        const tokenClass = classOfBareToken(token, false);
        if (isRefusal(tokenClass)) return tokenClass;
        if (tokenClass === 'redirection') {
          const target = quotedTarget(COMPACT_REDIRECTION.exec(token)?.[2] as string);
          return isRefusal(target) ? target : { node, words: [], redirection: true, target };
        }
        return { node, words: [{ value: token, literal: tokenClass === 'literal', plain: true }], redirection: false, target: null };
      }
      if (node.type === 'redirection') {
        const target = fileTargetOf(node);
        return isRefusal(target) ? target : { node, words: [], redirection: true, target };
      }
      return { node, words: expressionWords(node), redirection: false, target: null };
    };

    const nameItem = (commandNode: PowerShellNode): { item: Item; nameIsStatic: boolean; block: boolean } | Refusal => {
      const nameNode = commandNode.children.find((child) => child.field === 'command_name');
      if (nameNode === undefined) return REFUSED_STATEMENT;
      const dynamicName = { item: { node: nameNode, words: [{ value: slice(nameNode), literal: false, plain: false }], redirection: false, target: null }, nameIsStatic: false, block: false };
      const named = nameNode.type === 'command_name_expr' ? namedChildrenOf(nameNode) : [nameNode];
      const inner = named.length === 1 ? named[0] : undefined;
      if (inner === undefined) return dynamicName;
      if (inner.type === 'command_name') {
        const tokenClass = classOfBareToken(slice(inner), true);
        if (isRefusal(tokenClass)) return tokenClass;
        if (tokenClass !== 'literal') return dynamicName;
        return { item: { node: nameNode, words: [{ value: commandName(slice(inner)), literal: true, plain: true }], redirection: false, target: null }, nameIsStatic: true, block: false };
      }
      if (inner.type === 'script_block_expression' && nameNode.type === 'command_name_expr') return { ...dynamicName, block: true };
      if (inner.type === 'string_literal') {
        const word = stringWord(inner);
        if (!word.literal) return dynamicName;
        return { item: { node: nameNode, words: [{ value: commandName(word.value), literal: true, plain: false }], redirection: false, target: null }, nameIsStatic: true, block: false };
      }
      return dynamicName;
    };

    const holdsColon = (separator: PowerShellNode): boolean => separator.children.some((token) => !token.named && token.type === ':');

    const groupWords = (group: readonly Item[]): WordParts[] | Refusal => {
      const first = group[0];
      const last = group[group.length - 1];
      if (first === undefined || last === undefined) return REFUSED_STATEMENT;
      if (group.length === 1) return [...first.words];
      if (group.some((item) => item.redirection)) return REFUSED_STATEMENT;
      return [{ value: command.slice(first.node.start, last.node.end), literal: false, plain: false }];
    };

    const elementsOf = (group: Group, words: readonly WordParts[]): ArgumentElement[] =>
      words.map((word, index) => {
        const separated = index === 0 && group.separatorInToken;
        return { value: separated ? word.value.slice(ARRAY_SEPARATOR.length) : word.value, literal: word.literal };
      });

    const argumentsOf = (groups: readonly Group[], wordsOfGroups: readonly (readonly WordParts[])[]): { args: CommandArgument[]; redirects: ArgumentElement[] } => {
      const args: CommandArgument[] = [];
      const redirects: ArgumentElement[] = [];
      let ended = false;
      let joinedRedirect: number | null = null;
      groups.forEach((group, index) => {
        if (index === 0) return;
        const first = group.items[0] as Item;
        if (group.redirected) {
          const joined = joinedRedirect === null ? undefined : redirects[joinedRedirect];
          if (joinedRedirect !== null && joined !== undefined) redirects[joinedRedirect] = { value: joined.value, literal: false };
          return;
        }
        if (first.redirection) {
          joinedRedirect = first.target === null ? null : redirects.length;
          if (first.target !== null) redirects.push(first.target);
          return;
        }
        const elements = elementsOf(group, wordsOfGroups[index] as readonly WordParts[]);
        const last = args[args.length - 1];
        if (group.afterColon) {
          if (last?.kind === 'parameter' && last.colon === null) args[args.length - 1] = { ...last, colon: elements };
          else if (last?.kind === 'value') last.elements.splice(0, last.elements.length, { value: `${last.elements.map((element) => element.value).join(ARRAY_SEPARATOR)}:`, literal: false });
          return;
        }
        if (group.commaBefore && last?.kind === 'value') {
          last.elements.push(...elements);
          return;
        }
        if (group.commaBefore && last?.kind === 'parameter' && last.colon !== null) {
          args[args.length - 1] = { ...last, colon: [...last.colon, ...elements] };
          return;
        }
        if (!ended && group.items.length === 1 && first.node.type === 'command_parameter') {
          const token = slice(first.node);
          if (token === END_OF_PARAMETERS) {
            ended = true;
            args.push({ kind: 'end' });
          } else args.push({ kind: 'parameter', name: token.slice(1), colon: null });
          return;
        }
        args.push({ kind: 'value', elements });
      });
      return { args, redirects };
    };

    const buildCommand = (commandNode: PowerShellNode): Built | Refusal => {
      const name = nameItem(commandNode);
      if (isRefusal(name)) return name;
      const elementsNode = commandNode.children.find((child) => child.field === 'command_elements');
      let lastGroup: Group = { items: [name.item], afterColon: false, commaBefore: false, separatorInToken: false, redirected: false };
      const groups = [lastGroup];
      let previous: Item = name.item;
      let colonInGap = false;
      let commaInGap = false;
      for (const child of elementsNode === undefined ? [] : elementsNode.children) {
        if (child.type === 'comment') continue;
        if (child.type === ARRAY_SEPARATOR) {
          commaInGap = true;
          continue;
        }
        if (child.type === 'command_argument_sep') {
          colonInGap ||= holdsColon(child);
          continue;
        }
        if (!child.named) return REFUSED_STATEMENT;
        const item = elementItem(child);
        if (isRefusal(item)) return item;
        const gap = command.slice(previous.node.end, item.node.start);
        if (colonInGap) {
          if (gap !== ':' || previous.node.type !== 'command_parameter') return REFUSED_STATEMENT;
          lastGroup = { items: [item], afterColon: true, commaBefore: false, separatorInToken: false, redirected: false };
          groups.push(lastGroup);
        } else if (gap === '') lastGroup.items.push(item);
        else {
          const separatorInToken = item.node.type === 'generic_token' && slice(item.node).startsWith(ARRAY_SEPARATOR);
          const commaBefore = commaInGap || separatorInToken;
          const redirected = commaBefore && (lastGroup.redirected || (lastGroup.items[0] as Item).redirection);
          lastGroup = { items: [item], afterColon: false, commaBefore, separatorInToken, redirected };
          groups.push(lastGroup);
        }
        colonInGap = false;
        commaInGap = false;
        previous = item;
      }
      if (colonInGap) return REFUSED_STATEMENT;
      const parts: WordParts[] = [];
      const wordsOfGroups: WordParts[][] = [];
      for (const group of groups) {
        const words = groupWords(group.items);
        if (isRefusal(words)) return words;
        wordsOfGroups.push(words);
        if (group.redirected) continue;
        if (group.afterColon) {
          const parameter = parts.pop();
          const value = words[0];
          if (parameter === undefined || value === undefined || words.length !== 1) return REFUSED_STATEMENT;
          parts.push({ value: `${parameter.value}:${value.value}`, literal: parameter.literal && value.literal, plain: parameter.plain && value.plain });
        } else parts.push(...words);
      }
      const nameIsStatic = name.nameIsStatic && (groups[0]?.items.length ?? 0) === 1;
      return { words: parts.map(makeWord), nameIsStatic, block: name.block, ...argumentsOf(groups, wordsOfGroups) };
    };

    const segments: PendingSegment[] = [];
    const candidates: Candidate[] = [];
    const moved = new Set<number>();

    const statementOf = (frame: Frame): number => (frame.top === null ? -1 : frame.top.start);

    const propose = (at: number, channel: Channel, element: ArgumentElement, wildcards: boolean, frame: Frame): void => {
      if (!element.literal) return;
      const path = classifyPath(element.value, wildcards);
      if (path !== null) candidates.push({ at, channel, path, statement: statementOf(frame), deferred: frame.deferred });
    };

    const readPayload = (identity: string, built: Built, frame: Frame): Level | null => {
      const form = payloadFormOf(identity, built.args, edition);
      if (form.payload === null) return form.readable ? { segments: [], candidates: [], moved: new Set() } : null;
      if (depth + 1 > MAX_PAYLOAD_DEPTH) return null;
      const inner = readLevel(form.payload, depth + 1);
      if ('unsupported' in inner) return null;
      if (identity === INVOKE_EXPRESSION) return inner.level;
      const kept = inner.level.candidates.filter(locationFilterOf(inner.level.moved));
      return { ...inner.level, candidates: kept.map((candidate) => ({ ...candidate, statement: statementOf(frame), deferred: frame.deferred })), moved: new Set() };
    };

    const pushCommand = (node: PowerShellNode, built: Built, frame: Frame, chain: Chain): void => {
      const at = segments.length;
      chain.members.push(at);
      const statement = statementOf(frame);
      const nameWord = built.words[0];
      const identity = built.nameIsStatic && nameWord !== undefined ? identityOf(nameWord.value) : null;
      const host = identity !== null && PAYLOAD_HOSTS.has(identity);
      const payload = host ? readPayload(identity, built, frame) : null;
      const unreadable = host && payload === null;
      segments.push({ text: slice(node).trim(), words: built.words, nameIsStatic: built.nameIsStatic, unanalysable: !built.nameIsStatic || unreadable, neverPrefix: host, place: chain });
      for (const target of built.redirects) propose(at, 'redirect', target, true, frame);
      if (!built.nameIsStatic || (nameWord !== undefined && LOCATION_FUNCTIONS.has(nameWord.value.toLowerCase())) || (identity !== null && (LOCATION_COMMANDS.has(identity) || identity.endsWith(SCRIPT_SUFFIX)))) moved.add(statement);
      if (unreadable && identity === INVOKE_EXPRESSION) moved.add(statement);
      if (payload !== null) {
        const offset = segments.length;
        for (const segment of payload.segments) segments.push({ ...segment, place: segment.joint });
        for (const candidate of payload.candidates) {
          candidates.push(identity === INVOKE_EXPRESSION ? { ...candidate, at: candidate.at + offset, statement, deferred: candidate.deferred || frame.deferred } : { ...candidate, at: candidate.at + offset });
        }
        if (payload.moved.size > 0) moved.add(statement);
      }
      if (identity === null) return;
      const bound = boundPathsOf(edition, identity, built.args);
      if (bound === null) return;
      for (const { element, wildcards } of bound.paths) propose(at, bound.effect, element, wildcards, frame);
    };

    const pushWordless = (text: string, targets: readonly ArgumentElement[], frame: Frame, chain: Chain): void => {
      if (targets.length === 0) return;
      const at = segments.length;
      chain.members.push(at);
      segments.push({ text, words: [], nameIsStatic: false, unanalysable: false, neverPrefix: true, place: chain });
      for (const target of targets) propose(at, 'redirect', target, true, frame);
    };

    const fileTargetsOf = (redirections: PowerShellNode): ArgumentElement[] | Refusal => {
      const targets: ArgumentElement[] = [];
      for (const child of redirections.children) {
        if (child.type !== 'redirection') continue;
        const target = fileTargetOf(child);
        if (isRefusal(target)) return target;
        if (target !== null) targets.push(target);
      }
      return targets;
    };

    const pending: Frame[] = [{ node: tree.root, top: null, topList: false, backgrounded: false, chain: null, deferred: false, leadStart: null }];
    for (let frame = pending.pop(); frame !== undefined; frame = pending.pop()) {
      const { node } = frame;
      if (!node.named) continue;
      if (IGNORED.has(node.type)) continue;
      if (!DESCENDED.has(node.type)) return { unsupported: statementPart(frame.top) };
      if (BARE_TOKENS.has(node.type)) {
        const tokenClass = classOfBareToken(slice(node), BARE_NAME_TOKENS.has(node.type));
        if (isRefusal(tokenClass)) return { unsupported: statementPart(frame.top) };
      }
      if (node.type === 'function_statement' && node.children.some((child) => !child.named && child.type === 'workflow')) return { unsupported: statementPart(frame.top) };
      if (node.type === 'redirection' && node.children.some((child) => child.type === 'file_redirection_operator' && slice(child).includes('<'))) return { unsupported: statementPart(frame.top) };
      let chain = frame.chain;
      const opensChains = node.type === 'pipeline' && chain === null;
      if (node.type === 'command') {
        const built = buildCommand(node);
        if (isRefusal(built)) return { unsupported: statementPart(frame.top) };
        if (!built.block && node.children.some((child) => child.type === 'command_invokation_operator' && slice(child) === DOT_SOURCE)) moved.add(statementOf(frame));
        if (chain === null) chain = { andOr: false, background: false, members: [] };
        if (built.block) pushWordless(slice(node).trim(), built.redirects, frame, chain);
        else pushCommand(node, built, frame, chain);
      }
      if (node.type === 'redirections') {
        if (chain === null) chain = { andOr: false, background: false, members: [] };
        const targets = fileTargetsOf(node);
        if (isRefusal(targets)) return { unsupported: statementPart(frame.top) };
        pushWordless(command.slice(frame.leadStart ?? node.start, node.end).trim(), targets, frame, chain);
      }
      const listed = node.type === 'statement_list';
      const deferred = frame.deferred || DEFERRING.has(node.type);
      let following: PowerShellNode | undefined;
      let lastChainMet = false;
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        const child = node.children[index] as PowerShellNode;
        const placement = rootTopList(frame, child);
        const backgrounded = following?.type === 'background_operator';
        let childChain = listed ? null : chain;
        if (opensChains && child.type === 'pipeline_chain') {
          childChain = { andOr: following?.type === 'pipeline_chain_tail', background: frame.backgrounded && !lastChainMet, members: [] };
          lastChainMet = true;
        }
        const leadStart = child.type === 'redirections' ? leadStartOf(node, index) : null;
        pending.push({ node: child, ...placement, backgrounded, chain: childChain, deferred, leadStart });
        if (child.named && child.type !== 'comment') following = child;
      }
    }

    const jointOf = (index: number, place: Chain | Joint): Joint => {
      if (typeof place === 'string') return place;
      if (place.members[place.members.length - 1] !== index) return 'pipe';
      if (place.andOr) return 'and-or';
      if (place.background) return 'background';
      return 'terminator';
    };

    return {
      level: {
        segments: segments.map(({ place, ...segment }, index) => ({ ...segment, joint: jointOf(index, place) })),
        candidates,
        moved,
      },
    };
  };

  return (command: string): CommandReading => {
    const reading = readLevel(command, 0);
    if ('unsupported' in reading) return reading;
    const { segments, candidates, moved } = reading.level;
    const reads: ReaderPath[][] = segments.map(() => []);
    const writes: ReaderPath[][] = segments.map(() => []);
    const redirects: ReaderRedirect[] = [];
    const located = locationFilterOf(moved);
    for (const candidate of candidates) {
      if (!located(candidate)) continue;
      if (candidate.channel === 'redirect') redirects.push({ target: candidate.path.target, at: candidate.at });
      else (candidate.channel === 'reads' ? reads : writes)[candidate.at]?.push(candidate.path.target);
    }
    return {
      analysis: makeAnalysis(
        segments.map((segment, index) =>
          makeSegment({
            text: segment.text,
            words: segment.words,
            joint: segment.joint,
            unanalysable: segment.unanalysable,
            nameIsStatic: segment.nameIsStatic,
            neverPrefix: segment.neverPrefix,
            reads: reads[index] as ReaderPath[],
            writes: writes[index] as ReaderPath[],
          }),
        ),
        redirects,
      ),
    };
  };
};
