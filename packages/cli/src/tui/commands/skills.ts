import { isValidSkillName } from '@momonga/protocol';
import type { SkillView } from '@momonga/protocol';
import type { TemplateKind } from '../file-templates.ts';
import { SkillInvocationError, skillTask } from '../../run/skill-invocation.ts';
import type { SkillInvocation } from '../../run/skill-invocation.ts';
import { commandWords } from '../command-words.ts';
import { chooseThen } from '../flow-step.ts';
import type { SlashCommand, SlashContext } from '../slash.ts';
import { runShellArgv } from './shell-commands.ts';

export type SkillCommands = { commands: SlashCommand[]; shadowed: string[] };

export const skillCommands = (skills: readonly SkillView[], taken: ReadonlySet<string>): SkillCommands => {
  const commands: SlashCommand[] = [];
  const shadowed: string[] = [];
  for (const skill of skills) {
    if (taken.has(skill.name)) {
      shadowed.push(skill.name);
      continue;
    }
    commands.push({
      name: skill.name,
      usage: '<task>',
      description: skill.description,
      run: async (args, context) => {
        let invocation: SkillInvocation;
        try {
          invocation = skillTask(skill.name, args);
        } catch (error) {
          if (!(error instanceof SkillInvocationError)) throw error;
          context.info(error.message);
          return;
        }
        await context.startRun(invocation.input, { skill: skill.name });
      },
    });
  }
  return { commands, shadowed };
};

export const SKILLS_TITLE = 'Skills';
export const CREATE_FROM_TEMPLATE_ROW = 'Create from a template';
export const OPEN_IN_EDITOR_ROW = 'Open in $EDITOR';
export const TEMPLATE_NAME_TITLE = 'Name (lowercase letters, digits and single hyphens)';

export type ListedFile = { name: string; scope: string; location: string };

export const editorUnsetText = (file: string): string => `Set $VISUAL or $EDITOR to open ${file} from here.`;

export const openInEditor = async (context: SlashContext, file: string): Promise<void> => {
  if ((await context.externalEditor.open(file)).kind === 'unset') context.info(editorUnsetText(file));
};

export const existsAlreadyText = (file: string, command: string): string => `${file} exists already; open it from /${command}`;

const namedProblem = (text: string): string | undefined => (isValidSkillName(text) ? undefined : `invalid name ${JSON.stringify(text)}`);

const createFile = async (context: SlashContext, kind: TemplateKind, command: string): Promise<void> => {
  const name = await context.overlays.promptText({ title: TEMPLATE_NAME_TITLE, validate: namedProblem });
  if (name === undefined) return;
  context.overlays.closeScreen();
  const created = await context.backend.createFromTemplate(kind, name);
  if (created.kind === 'exists') {
    context.info(existsAlreadyText(created.file, command));
    return;
  }
  await openInEditor(context, created.file);
};

const openFile = async (context: SlashContext, file: ListedFile): Promise<void> => {
  const choice = await context.overlays.choose({ title: file.name, lines: [file.location], rows: [{ label: OPEN_IN_EDITOR_ROW }], decideOn: 'enter', escape: 'back', filter: false });
  if (choice === undefined) return;
  context.overlays.closeScreen();
  await openInEditor(context, file.location);
};

export type ListedBuiltIn = { name: string; label: string; chosen: (context: SlashContext) => void };

export const listTemplateFiles = async (
  context: SlashContext,
  spec: { title: string; kind: TemplateKind; command: string; builtIns: readonly ListedBuiltIn[]; files: readonly ListedFile[]; warnings: readonly string[] },
): Promise<void> => {
  await chooseThen(
    context.overlays.choose,
    () => ({
      title: spec.title,
      lines: [...spec.warnings],
      rows: [
        ...spec.builtIns.map((builtIn) => ({ label: `${builtIn.name}  ${builtIn.label}` })),
        ...spec.files.map((file) => ({ label: `${file.name}  ${file.scope}  ${file.location}` })),
        { label: CREATE_FROM_TEMPLATE_ROW },
      ],
      decideOn: 'enter',
      escape: 'back',
      filter: false,
    }),
    async (choice) => {
      const builtIn = spec.builtIns[choice.index];
      if (builtIn !== undefined) {
        builtIn.chosen(context);
        return;
      }
      const file = spec.files[choice.index - spec.builtIns.length];
      if (file === undefined) await createFile(context, spec.kind, spec.command);
      else await openFile(context, file);
    },
  );
};

const SKILLS_USAGE = 'usage: /skills | /skills inspect [name] [--json] | /skills evolve <name> [run-id] [--description <text>] [--user] [--dry-run] [--json]';

export const skillsCommand: SlashCommand = {
  name: 'skills',
  otherNames: ['skill'],
  usage: '[inspect [name] [--json] | evolve <name> [run-id] [--description <text>] [--user] [--dry-run] [--json]]',
  description: 'list the skill files, inspect policy contracts, or evolve a Z3-verified skill from a completed run',
  standalone: true,
  subcommands: [
    { name: 'inspect', usage: '[name] [--json]', description: 'show skill policy contracts, security settings, and narrowing notes of this folder' },
    { name: 'evolve', usage: '<name> [run-id] [--description <text>] [--user] [--dry-run] [--json]', description: 'distill a completed run into a least-privilege skill after Z3 VIGIL/SkillGuard verification' },
  ],
  run: async (args, context) => {
    const trimmed = args.trim();
    if (trimmed === '') {
      const { skills, warnings } = await context.backend.skills();
      await listTemplateFiles(context, { title: SKILLS_TITLE, kind: 'skill', command: 'skills', builtIns: [], files: skills, warnings });
      return;
    }
    const parsed = commandWords(trimmed);
    if (parsed.kind === 'refused') {
      context.info(`/skills was not run: ${parsed.reason}`);
      return;
    }
    if (parsed.words[0] === 'inspect' || parsed.words[0] === 'evolve') {
      runShellArgv('skills', ['skill', ...parsed.words], context);
      return;
    }
    context.info(SKILLS_USAGE);
  },
};
