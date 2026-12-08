export type ClipboardWriter = (text: string) => Promise<void>;

export type CopyClock = {
  schedule(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  cancel(timer: ReturnType<typeof setTimeout>): void;
};

export type CopyTarget = {
  show(): void;
  setDone(done: boolean): void;
  setStatus(text: string): void;
  onClick(listener: () => void): void;
  code(): string;
};

export type HeadingClick = {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
};

export type HeadingAnchorTarget = {
  setDone(done: boolean): void;
  setStatus(text: string): void;
  onClick(listener: (click: HeadingClick) => void): void;
  url(): string;
};

export const COPIED_SHOWN_MS = 2000;

export const clipboardWriter = (clipboard: { writeText?: unknown } | null | undefined): ClipboardWriter | undefined => {
  if (clipboard === null || clipboard === undefined || typeof clipboard.writeText !== 'function') return undefined;
  const write = clipboard.writeText as (text: string) => Promise<void>;
  return (text: string) => write.call(clipboard, text);
};

const DEFAULT_CLOCK: CopyClock = {
  schedule: (callback, ms) => setTimeout(callback, ms),
  cancel: (timer) => clearTimeout(timer),
};

export const wireCopyButtons = (
  targets: readonly CopyTarget[],
  write: ClipboardWriter | undefined,
  copiedLabel: string,
  report: (error: unknown) => void,
  clock: CopyClock = DEFAULT_CLOCK,
  onCopied?: () => void,
): void => {
  if (write === undefined) return;
  for (const target of targets) {
    target.show();
    let restore: ReturnType<typeof setTimeout> | undefined;
    const showCopied = (): void => {
      target.setDone(true);
      target.setStatus(copiedLabel);
      onCopied?.();
      if (restore !== undefined) clock.cancel(restore);
      restore = clock.schedule(() => {
        restore = undefined;
        target.setDone(false);
        target.setStatus('');
      }, COPIED_SHOWN_MS);
    };
    target.onClick(() => {
      try {
        write(target.code()).then(showCopied, report);
      } catch (error) {
        report(error);
      }
    });
  }
};

const isPlainPrimaryClick = (click: HeadingClick): boolean =>
  click.button === 0 && !click.metaKey && !click.ctrlKey && !click.shiftKey && !click.altKey;

export const wireHeadingAnchors = (
  targets: readonly HeadingAnchorTarget[],
  write: ClipboardWriter | undefined,
  copiedLabel: string,
  clock: CopyClock = DEFAULT_CLOCK,
  onCopied?: () => void,
): void => {
  if (write === undefined) return;
  for (const target of targets) {
    let restore: ReturnType<typeof setTimeout> | undefined;
    const showCopied = (): void => {
      target.setDone(true);
      target.setStatus(copiedLabel);
      onCopied?.();
      if (restore !== undefined) clock.cancel(restore);
      restore = clock.schedule(() => {
        restore = undefined;
        target.setDone(false);
        target.setStatus('');
      }, COPIED_SHOWN_MS);
    };
    target.onClick((click) => {
      if (!isPlainPrimaryClick(click)) return;
      try {
        write(target.url()).then(showCopied, () => {});
      } catch {
        // Leave native anchor navigation undisturbed when clipboard access is refused.
      }
    });
  }
};
