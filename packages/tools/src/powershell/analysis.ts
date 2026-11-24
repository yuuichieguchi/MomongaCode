import { makeAnalysis, makeSegment, makeWord } from '@momonga/policy';
import type { CommandReading, Joint, Word, WordParts } from '@momonga/policy';
import { PowerShellGrammarError } from './grammar.ts';
import type { PowerShellGrammar, PowerShellNode, PowerShellTree } from './grammar.ts';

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

type PowerShellReaderOptions = { readonly grammar: PowerShellGrammar; readonly commandName: (text: string) => string };

type Refusal = { readonly refused: 'statement' };

const REFUSED_STATEMENT: Refusal = { refused: 'statement' };

type TokenClass = 'literal' | 'dynamic' | 'redirection' | Refusal;

type Chain = { readonly andOr: boolean; readonly background: boolean; readonly members: number[] };

type PendingSegment = { readonly text: string; readonly words: readonly Word[]; readonly nameIsStatic: boolean; readonly chain: Chain };

type Frame = { readonly node: PowerShellNode; readonly top: PowerShellNode | null; readonly topList: boolean; readonly backgrounded: boolean; readonly chain: Chain | null };

type Item = { readonly node: PowerShellNode; readonly words: readonly WordParts[]; readonly redirection: boolean };

type Built = { readonly words: readonly Word[]; readonly nameIsStatic: boolean; readonly block: boolean };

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

const hereStringBody = (slice: string): string => {
  const first = slice.indexOf('\n');
  const last = slice.lastIndexOf('\n');
  if (first === -1 || last <= first) return '';
  const body = slice.slice(first + 1, last);
  return body.endsWith('\r') ? body.slice(0, -1) : body;
};

export const createPowerShellReader = ({ grammar, commandName }: PowerShellReaderOptions): ((command: string) => CommandReading) => {
  const parsed = (command: string): PowerShellTree | null => {
    try {
      return grammar.parse(command);
    } catch (error) {
      if (error instanceof PowerShellGrammarError && error.reason === 'nesting-too-deep') return null;
      throw error;
    }
  };

  return (command: string): CommandReading => {
    const whole = command.trim();
    if (whole === '') return { analysis: makeAnalysis([]) };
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
      const scanned: Frame[] = [{ node: tree.root, top: null, topList: false, backgrounded: false, chain: null }];
      for (let frame = scanned.pop(); frame !== undefined; frame = scanned.pop()) {
        const { node } = frame;
        if (node.type === 'ERROR' || node.missing) return { unsupported: node === tree.root ? whole : statementPart(frame.top) };
        for (let index = node.children.length - 1; index >= 0; index -= 1) {
          const child = node.children[index] as PowerShellNode;
          scanned.push({ node: child, ...rootTopList(frame, child), backgrounded: false, chain: null });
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
          return { value: text.slice(1, -1).replaceAll("''", "'"), literal: true, plain: false };
        case 'expandable_string_literal':
          return EXPANDING.test(text) ? { value: source, literal: false, plain: false } : { value: text.slice(1, -1).replaceAll('""', '"'), literal: true, plain: false };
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

    const elementItem = (node: PowerShellNode): Item | Refusal => {
      if (node.type === 'generic_token' || node.type === 'command_parameter') {
        const tokenClass = classOfBareToken(slice(node), false);
        if (isRefusal(tokenClass)) return tokenClass;
        if (tokenClass === 'redirection') return { node, words: [], redirection: true };
        return { node, words: [{ value: slice(node), literal: tokenClass === 'literal', plain: true }], redirection: false };
      }
      if (node.type === 'redirection') return { node, words: [], redirection: true };
      return { node, words: expressionWords(node), redirection: false };
    };

    const nameItem = (commandNode: PowerShellNode): { item: Item; nameIsStatic: boolean; block: boolean } | Refusal => {
      const nameNode = commandNode.children.find((child) => child.field === 'command_name');
      if (nameNode === undefined) return REFUSED_STATEMENT;
      const dynamicName = { item: { node: nameNode, words: [{ value: slice(nameNode), literal: false, plain: false }], redirection: false }, nameIsStatic: false, block: false };
      const named = nameNode.type === 'command_name_expr' ? namedChildrenOf(nameNode) : [nameNode];
      const inner = named.length === 1 ? named[0] : undefined;
      if (inner === undefined) return dynamicName;
      if (inner.type === 'command_name') {
        const tokenClass = classOfBareToken(slice(inner), true);
        if (isRefusal(tokenClass)) return tokenClass;
        if (tokenClass !== 'literal') return dynamicName;
        return { item: { node: nameNode, words: [{ value: commandName(slice(inner)), literal: true, plain: true }], redirection: false }, nameIsStatic: true, block: false };
      }
      if (inner.type === 'script_block_expression' && nameNode.type === 'command_name_expr') return { ...dynamicName, block: true };
      if (inner.type === 'string_literal') {
        const word = stringWord(inner);
        if (!word.literal) return dynamicName;
        return { item: { node: nameNode, words: [{ value: commandName(word.value), literal: true, plain: false }], redirection: false }, nameIsStatic: true, block: false };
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

    const buildCommand = (commandNode: PowerShellNode): Built | Refusal => {
      const name = nameItem(commandNode);
      if (isRefusal(name)) return name;
      const elementsNode = commandNode.children.find((child) => child.field === 'command_elements');
      let lastGroup: { items: Item[]; afterColon: boolean } = { items: [name.item], afterColon: false };
      const groups = [lastGroup];
      let previous: Item = name.item;
      let colonInGap = false;
      for (const child of elementsNode === undefined ? [] : elementsNode.children) {
        if (child.type === 'comment' || child.type === ',') continue;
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
          lastGroup = { items: [item], afterColon: true };
          groups.push(lastGroup);
        } else if (gap === '') lastGroup.items.push(item);
        else {
          lastGroup = { items: [item], afterColon: false };
          groups.push(lastGroup);
        }
        colonInGap = false;
        previous = item;
      }
      if (colonInGap) return REFUSED_STATEMENT;
      const parts: WordParts[] = [];
      for (const group of groups) {
        const words = groupWords(group.items);
        if (isRefusal(words)) return words;
        if (group.afterColon) {
          const parameter = parts.pop();
          const value = words[0];
          if (parameter === undefined || value === undefined || words.length !== 1) return REFUSED_STATEMENT;
          parts.push({ value: `${parameter.value}:${value.value}`, literal: parameter.literal && value.literal, plain: parameter.plain && value.plain });
        } else parts.push(...words);
      }
      const nameIsStatic = name.nameIsStatic && (groups[0]?.items.length ?? 0) === 1;
      return { words: parts.map(makeWord), nameIsStatic, block: name.block };
    };

    const segments: PendingSegment[] = [];
    const pending: Frame[] = [{ node: tree.root, top: null, topList: false, backgrounded: false, chain: null }];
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
        if (!built.block) {
          if (chain === null) chain = { andOr: false, background: false, members: [] };
          chain.members.push(segments.length);
          segments.push({ text: slice(node).trim(), words: built.words, nameIsStatic: built.nameIsStatic, chain });
        }
      }
      const listed = node.type === 'statement_list';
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
        pending.push({ node: child, ...placement, backgrounded, chain: childChain });
        if (child.named && child.type !== 'comment') following = child;
      }
    }

    const jointOf = (index: number, segment: PendingSegment): Joint => {
      const { chain } = segment;
      if (chain.members[chain.members.length - 1] !== index) return 'pipe';
      if (chain.andOr) return 'and-or';
      if (chain.background) return 'background';
      return 'terminator';
    };

    return {
      analysis: makeAnalysis(
        segments.map((segment, index) =>
          makeSegment({ text: segment.text, words: segment.words, joint: jointOf(index, segment), unanalysable: !segment.nameIsStatic, nameIsStatic: segment.nameIsStatic }),
        ),
      ),
    };
  };
};
