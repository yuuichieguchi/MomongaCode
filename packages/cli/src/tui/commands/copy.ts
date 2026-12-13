import type { PickRow } from '../picker.tsx';
import { copyMessage } from '../screen/clipboard.ts';
import { extractCodeBlocks } from '../screen/markdown.ts';
import type { ExtractedCodeBlock } from '../screen/markdown.ts';
import type { SlashCommand } from '../slash.ts';

export const NOTHING_TO_COPY = 'Nothing to copy: select text on the screen, or wait for an answer.';
export const COPY_PICKER_TITLE = 'Copy';
export const COPY_FULL_RESPONSE_LABEL = 'Full response';

const blockPickRow = (block: ExtractedCodeBlock): PickRow => {
  const tag = block.language === '' ? 'code' : block.language;
  const lines = block.code.split('\n');
  const label = lines.length > 1 ? `${tag} (${lines.length} lines)` : tag;
  const preview = (lines.find((line) => line.trim() !== '') ?? lines[0] ?? '').trim();
  return { label, ...(preview === '' ? {} : { value: preview }) };
};

export const copyCommand: SlashCommand = {
  name: 'copy',
  needsSession: false,
  description: 'copy the selected text, a code block, or the last answer to the clipboard',
  run: async (_args, context) => {
    const selected = context.clipboard.selected();
    if (selected?.kind === 'too-large') {
      context.toast(copyMessage({ kind: 'too-large', bytes: selected.bytes, through: 'any' }));
      return;
    }
    if (selected !== undefined) {
      if (selected.text === '') {
        context.info(NOTHING_TO_COPY);
        return;
      }
      context.toast(copyMessage(await context.backend.copyToClipboard(selected.text)));
      return;
    }
    const answer = context.clipboard.lastAnswer();
    if (answer === undefined || answer === '') {
      context.info(NOTHING_TO_COPY);
      return;
    }
    const blocks = extractCodeBlocks(answer);
    if (blocks.length === 0) {
      context.toast(copyMessage(await context.backend.copyToClipboard(answer)));
      return;
    }
    const rows: PickRow[] = [...blocks.map(blockPickRow), { label: COPY_FULL_RESPONSE_LABEL }];
    const choice = await context.overlays.choose({ title: COPY_PICKER_TITLE, rows, decideOn: 'enter', escape: 'back' });
    if (choice === undefined) return;
    context.overlays.closeScreen();
    const chosenText = choice.index < blocks.length ? blocks[choice.index]?.code : answer;
    if (chosenText === undefined || chosenText === '') return;
    context.toast(copyMessage(await context.backend.copyToClipboard(chosenText)));
  },
};
