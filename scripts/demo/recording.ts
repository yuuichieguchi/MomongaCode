import type { DemoSceneSpec } from './steps.ts';

export type CellSpan = {
  readonly text: string;
  readonly fg: string;
  readonly bg: string;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly inverse: boolean;
};

export type TerminalSnapshot = {
  readonly tMs: number;
  readonly lines: readonly (readonly CellSpan[])[];
  readonly cursor: { readonly x: number; readonly y: number; readonly visible: boolean };
};

export type CellPoint = { readonly col: number; readonly row: number };

export type CellRect = { readonly col: number; readonly row: number; readonly cols: number; readonly rows: number };

export type RecordedSegment =
  | { readonly kind: 'hold'; readonly startMs: number; readonly endMs: number }
  | { readonly kind: 'key'; readonly startMs: number; readonly endMs: number }
  | { readonly kind: 'wait'; readonly startMs: number; readonly endMs: number; readonly maxMs: number }
  | { readonly kind: 'type'; readonly startMs: number; readonly endMs: number; readonly focus: CellRect; readonly zoom: number }
  | { readonly kind: 'focus'; readonly startMs: number; readonly endMs: number; readonly focus: CellRect; readonly zoom: number }
  | { readonly kind: 'click'; readonly startMs: number; readonly pressMs: number; readonly endMs: number; readonly from: CellPoint; readonly to: CellPoint; readonly zoom: number };

export type BrowserSnapshot = {
  readonly tMs: number;
  readonly imagePath: string;
};

export type BrowserMeta = {
  readonly surface: 'webui-desktop' | 'webui-mobile';
  readonly viewport: { readonly width: number; readonly height: number };
  readonly displayUrl: string;
  readonly lanUrl?: string;
};

export type RecordedScene = {
  readonly spec: DemoSceneSpec;
  readonly endedAtMs: number;
  readonly segments: readonly RecordedSegment[];
  readonly snapshots: readonly TerminalSnapshot[];
  readonly browser?: BrowserMeta;
  readonly browserSnapshots?: readonly BrowserSnapshot[];
};

export type DemoRecording = {
  readonly cols: number;
  readonly rows: number;
  readonly scenes: readonly RecordedScene[];
  readonly assetsDir?: string;
  readonly cleanup?: () => void;
};
