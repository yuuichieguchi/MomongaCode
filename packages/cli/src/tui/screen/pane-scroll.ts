import type { Emulator } from '@momonga/terminal';

export type PaneView = { viewTop: number | 'bottom' };

const BOTTOM: PaneView = { viewTop: 'bottom' };

export const toBottom = (): PaneView => BOTTOM;

export const viewTopOf = (view: PaneView, emulator: Pick<Emulator, 'screenTop'>): number => (view.viewTop === 'bottom' ? emulator.screenTop() : Math.min(view.viewTop, emulator.screenTop()));

export const scrolledBy = (view: PaneView, emulator: Pick<Emulator, 'screenTop'>, lines: number): PaneView => {
  const bottom = emulator.screenTop();
  const top = Math.max(0, Math.min(viewTopOf(view, emulator) + lines, bottom));
  return top >= bottom ? BOTTOM : { viewTop: top };
};

export const afterTrim = (view: PaneView, lines: number): PaneView => (view.viewTop === 'bottom' ? view : { viewTop: Math.max(0, view.viewTop - lines) });
