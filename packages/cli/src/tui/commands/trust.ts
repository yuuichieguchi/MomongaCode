import { chooseThen } from '../flow-step.ts';
import { askTrustItems } from '../project-items.ts';
import { APPLIES_NEXT_SESSION } from '../settings-screen.tsx';
import type { SlashCommand, SlashContext } from '../slash.ts';
import { NOT_DECIDED, TRUST_ACTIONS, TRUST_ROW, TRUST_TITLE, trustShown } from './permissions.ts';
import { shellFormOf } from './shell-commands.ts';

const shellForm = shellFormOf('trust');

export const reviewWaitingItemsLabel = (count: number): string => `Review items waiting for approval (${count})`;

const reviewItems = async (context: SlashContext): Promise<string | undefined> => {
  const pending = await context.backend.trustItems();
  for (const reason of pending.refused) context.info(`refused: ${reason}`);
  if (pending.items.length === 0) return undefined;
  const approved = await askTrustItems(pending.items, context.overlays.choose);
  if (approved.length === 0) return undefined;
  await context.backend.approveProjectItems(approved);
  return `Approved ${approved.length} item${approved.length === 1 ? '' : 's'}  ${APPLIES_NEXT_SESSION}`;
};

export const trustCommand: SlashCommand = {
  name: 'trust',
  ...(shellForm.usage === undefined ? {} : { usage: shellForm.usage }),
  description: 'show and change the trust of this folder and review items waiting for approval, or decide any folder',
  standalone: true,
  needsSession: false,
  run: async (args, context) => {
    if (args.trim() !== '') {
      await shellForm.run(args, context);
      return;
    }
    const trust = await context.backend.trust();
    const pending = trust.decision === 'trusted' ? await context.backend.trustItems() : { items: [], refused: [] };
    const rows = [
      ...TRUST_ACTIONS.map((action) => ({ label: action.label })),
      ...(pending.items.length > 0 ? [{ label: reviewWaitingItemsLabel(pending.items.length) }] : []),
    ];
    const acted = await chooseThen(
      context.overlays.choose,
      () => ({
        title: TRUST_TITLE,
        lines: [`${trust.path}: ${trustShown(trust)}`, ...pending.refused.map((reason) => `refused: ${reason}`)],
        rows,
        initial: Math.max(0, TRUST_ACTIONS.findIndex((action) => action.decision === trust.decision)),
        decideOn: 'enter',
        escape: 'back',
        filter: false,
      }),
      async (choice): Promise<string | undefined> => {
        if (choice.index === TRUST_ACTIONS.length) {
          return reviewItems(context);
        }
        const action = TRUST_ACTIONS[choice.index];
        if (action === undefined) return undefined;
        if (action.decision === null) await context.backend.clearTrust();
        else await context.backend.decideTrust(action.decision);
        const decidedLine = `${TRUST_ROW}: ${action.decision ?? NOT_DECIDED}  ${APPLIES_NEXT_SESSION}`;
        if (action.decision === 'trusted') {
          const reviewed = await reviewItems(context);
          return reviewed === undefined ? decidedLine : `${decidedLine}\n${reviewed}`;
        }
        return decidedLine;
      },
    );
    if (acted?.value !== undefined) context.info(acted.value);
  },
};
