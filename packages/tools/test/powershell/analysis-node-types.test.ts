import { beforeAll, describe, expect, it } from 'vitest';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { IGNORED_NODE_TYPES, STRUCTURAL_NODE_TYPES, UNHANDLED_NODE_TYPES, WORD_NODE_TYPES, createPowerShellReader } from '../../src/powershell/analysis.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import type { PowerShellGrammar, PowerShellNode } from '../../src/powershell/grammar.ts';
import { commandNameOf } from '../../src/powershell/names.ts';

const words = (text: string): string[] => text.split(' ').sort();

const STRUCTURAL = words(
  'program statement_list pipeline pipeline_chain pipeline_chain_tail statement_block script_block script_block_body script_block_expression named_block named_block_list if_statement elseif_clauses elseif_clause else_clause while_statement while_condition do_statement for_statement for_initializer for_condition for_iterator foreach_statement switch_statement switch_condition switch_body switch_clauses switch_clause switch_clause_condition try_statement catch_clauses catch_clause finally_clause trap_statement function_statement flow_control_statement assignment_expression left_assignment_expression logical_expression bitwise_expression comparison_expression additive_expression multiplicative_expression format_expression range_expression array_literal_expression unary_expression expression_with_unary_operator logical_argument_expression bitwise_argument_expression comparison_argument_expression additive_argument_expression multiplicative_argument_expression format_argument_expression range_argument_expression argument_expression argument_expression_list argument_list parenthesized_expression sub_expression array_expression hash_literal_expression hash_literal_body hash_entry key_expression invokation_expression invokation_foreach_expression member_access member_name element_access cast_expression pre_increment_expression pre_decrement_expression post_increment_expression post_decrement_expression string_literal expandable_string_literal expandable_here_string_literal param_block parameter_list script_parameter script_parameter_default function_parameter_declaration attribute_list attribute attribute_arguments attribute_argument command command_elements command_name_expr path_command_name redirections redirection redirected_file_name label_expression',
);

const WORD = words('command_name generic_token command_parameter verbatim_string_characters verbatim_here_string_characters variable braced_variable integer_literal decimal_integer_literal hexadecimal_integer_literal real_literal path_command_name_token');

const IGNORED = words(
  'comment empty_statement command_argument_sep background_operator assignement_operator comparison_operator format_operator file_redirection_operator merging_redirection_operator command_invokation_operator simple_name type_literal type_spec type_name type_identifier array_type_name generic_type_name generic_type_arguments dimension attribute_name function_name block_name label foreach_parameter switch_parameters switch_parameter catch_type_list enum_statement enum_member',
);

const UNHANDLED = words(
  'stop_parsing verbatim_command_argument class_statement class_property_definition class_method_definition class_method_parameter_list class_method_parameter class_attribute data_statement data_name data_commands_allowed data_commands_list data_command inlinescript_statement parallel_statement sequence_statement switch_filename',
);

const node = (type: string, start: number, end: number, children: PowerShellNode[] = [], field: string | null = null, named = true): PowerShellNode => ({
  type,
  start,
  end,
  named,
  missing: false,
  field,
  children,
});

const stubGrammar = (root: PowerShellNode): PowerShellGrammar => ({
  parse: () => ({ root, hasError: false }),
  nodeTypes: () => [],
});

describe('the four node-type lists of the PowerShell reader', () => {
  let grammar: PowerShellGrammar;

  beforeAll(async () => {
    grammar = await loadPowerShellGrammar(installedPowerShellGrammarBytes());
  });

  it('(⑫B) hold exactly the types of design-report C.2: 95 structural, 12 word-forming, 29 ignored, 17 not handled', () => {
    expect([...STRUCTURAL_NODE_TYPES].sort()).toEqual(STRUCTURAL);
    expect([...WORD_NODE_TYPES].sort()).toEqual(WORD);
    expect([...IGNORED_NODE_TYPES].sort()).toEqual(IGNORED);
    expect([...UNHANDLED_NODE_TYPES].sort()).toEqual(UNHANDLED);
    expect([STRUCTURAL.length, WORD.length, IGNORED.length, UNHANDLED.length]).toEqual([95, 12, 29, 17]);
  });

  it('(⑫B) partition the 153 named node types of the grammar, each type in exactly one list', () => {
    const listed = [...STRUCTURAL_NODE_TYPES, ...WORD_NODE_TYPES, ...IGNORED_NODE_TYPES, ...UNHANDLED_NODE_TYPES];
    expect(grammar.nodeTypes()).toHaveLength(153);
    expect(listed).toHaveLength(153);
    expect(new Set(listed).size).toBe(153);
    expect([...listed].sort()).toEqual(grammar.nodeTypes());
  });

  it('(⑫B) a node type in no list makes the command not analysable, naming the trimmed top-level statement that holds the node', () => {
    const text = 'git push; zz ';
    const root = node('program', 0, 13, [
      node('statement_list', 0, 13, [
        node('pipeline', 0, 8, [
          node('pipeline_chain', 0, 8, [
            node('command', 0, 8, [
              node('command_name', 0, 3, [], 'command_name'),
              node('command_elements', 3, 8, [node('command_argument_sep', 3, 4, [node(' ', 3, 4, [], null, false)]), node('generic_token', 4, 8)], 'command_elements'),
            ]),
          ]),
        ]),
        node('empty_statement', 8, 9, [node(';', 8, 9, [], null, false)]),
        node('future_statement', 10, 13),
      ]),
    ]);
    const read = createPowerShellReader({ grammar: stubGrammar(root), commandName: commandNameOf('core'), edition: 'core' });
    expect(read(text)).toEqual({ unsupported: 'zz' });
  });

  it('(⑫B) a node type of the not-handled list that the real grammar never produced is not analysable, naming the top-level statement that holds the node', () => {
    const text = 'git --% x';
    const root = node('program', 0, 9, [
      node('statement_list', 0, 9, [
        node('pipeline', 0, 9, [
          node('pipeline_chain', 0, 9, [
            node('command', 0, 9, [
              node('command_name', 0, 3, [], 'command_name'),
              node('command_elements', 3, 9, [node('command_argument_sep', 3, 4, [node(' ', 3, 4, [], null, false)]), node('verbatim_command_argument', 4, 9)], 'command_elements'),
            ]),
          ]),
        ]),
      ]),
    ]);
    const read = createPowerShellReader({ grammar: stubGrammar(root), commandName: commandNameOf('core'), edition: 'core' });
    expect(read(text)).toEqual({ unsupported: 'git --% x' });
  });

  it('(⑫B) an anonymous child of a command element list other than a comma makes the command not analysable, naming the top-level statement that holds it', () => {
    const text = 'git a;b; c';
    const root = node('program', 0, 10, [
      node('statement_list', 0, 10, [
        node('pipeline', 0, 7, [
          node('pipeline_chain', 0, 7, [
            node('command', 0, 7, [
              node('command_name', 0, 3, [], 'command_name'),
              node(
                'command_elements',
                3,
                7,
                [node('command_argument_sep', 3, 4, [node(' ', 3, 4, [], null, false)]), node('generic_token', 4, 5), node(';', 5, 6, [], null, false), node('generic_token', 6, 7)],
                'command_elements',
              ),
            ]),
          ]),
        ]),
        node('empty_statement', 7, 8, [node(';', 7, 8, [], null, false)]),
        node('pipeline', 9, 10, [node('pipeline_chain', 9, 10, [node('command', 9, 10, [node('command_name', 9, 10, [], 'command_name')])])]),
      ]),
    ]);
    const read = createPowerShellReader({ grammar: stubGrammar(root), commandName: commandNameOf('core'), edition: 'core' });
    expect(read(text)).toEqual({ unsupported: 'git a;b' });
  });
});
