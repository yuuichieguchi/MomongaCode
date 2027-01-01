import type { CellPoint, RecordedScene, RecordedSegment } from './recording.ts';
import { MAX_ZOOM } from './steps.ts';

export type SurfaceRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export const STAGE_WIDTH = 1920;
export const STAGE_HEIGHT = 1080;
export const TERMINAL_LEFT = 77;
export const TERMINAL_TOP = 97;
export const TERMINAL_WIDTH = 1768;
export const TERMINAL_HEIGHT = 938;

export const TERMINAL_RECT: SurfaceRect = {
  left: TERMINAL_LEFT,
  top: TERMINAL_TOP,
  width: TERMINAL_WIDTH,
  height: TERMINAL_HEIGHT,
};
export const BROWSER_DESKTOP_RECT: SurfaceRect = {
  left: 77,
  top: 77,
  width: 1766,
  height: 910,
};
export const BROWSER_MOBILE_RECT: SurfaceRect = {
  left: 1152,
  top: 158,
  width: 432,
  height: 820,
};

export const surfaceRectOf = (surface?: 'terminal' | 'webui-desktop' | 'webui-mobile'): SurfaceRect => {
  if (surface === 'webui-desktop') return BROWSER_DESKTOP_RECT;
  if (surface === 'webui-mobile') return BROWSER_MOBILE_RECT;
  return TERMINAL_RECT;
};

export const LEAD_MS = 180;
export const SUSTAIN_MS = 420;
export const TYPE_SUSTAIN_MS = 120;
export const MERGE_GAP_MS = 700;
export const SETTLE_MS = 900;
export const SPRING_OMEGA = 9;
export const FIT_RATIO = 0.8;
export const SNAP_EPSILON = 0.004;

export const POINTER_FADE_IN_MS = 160;
export const POINTER_LINGER_MS = 1400;
export const POINTER_FADE_OUT_MS = 260;
export const RIPPLE_MS = 450;

export type Grid = { readonly cols: number; readonly rows: number };
export type FrameCamera = { readonly scale: number; readonly tx: number; readonly ty: number };
export type FramePointer = { readonly x: number; readonly y: number; readonly opacity: number; readonly ripple: number };
export type SceneTrack = { readonly frames: number; readonly snapshot: readonly number[]; readonly camera: readonly FrameCamera[]; readonly pointer: readonly FramePointer[] };

type TimedSegment = { readonly segment: RecordedSegment; readonly outStart: number; readonly outMs: number };
type CameraTarget = { readonly scale: number; readonly cx: number; readonly cy: number };
type TargetInterval = CameraTarget & { readonly start: number; readonly end: number };
type ClickTiming = { readonly outStart: number; readonly outPress: number; readonly outEnd: number; readonly from: CellPoint; readonly to: CellPoint };

const STAGE_CENTRE_X = STAGE_WIDTH / 2;
const STAGE_CENTRE_Y = STAGE_HEIGHT / 2;
const REST: CameraTarget = { scale: 1, cx: STAGE_CENTRE_X, cy: STAGE_CENTRE_Y };

const roundTo = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

const easeInOutCubic = (progress: number): number => (progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2);

const columnX = (col: number, grid: Grid, rect: SurfaceRect): number => rect.left + col * rect.width / grid.cols;
const rowY = (row: number, grid: Grid, rect: SurfaceRect): number => rect.top + row * rect.height / grid.rows;
const cellCentre = (cell: CellPoint, grid: Grid, rect: SurfaceRect): { readonly x: number; readonly y: number } => ({
  x: columnX(cell.col + 0.5, grid, rect),
  y: rowY(cell.row + 0.5, grid, rect),
});

const clampCentre = (scale: number, cx: number, cy: number): { readonly cx: number; readonly cy: number } => ({
  cx: clamp(cx, STAGE_WIDTH / (2 * scale), STAGE_WIDTH - STAGE_WIDTH / (2 * scale)),
  cy: clamp(cy, STAGE_HEIGHT / (2 * scale), STAGE_HEIGHT - STAGE_HEIGHT / (2 * scale)),
});

export const outputMsOf = (segment: RecordedSegment): number =>
  segment.kind === 'wait' ? Math.min(segment.endMs - segment.startMs, segment.maxMs) : segment.endMs - segment.startMs;

const timeSegments = (segments: readonly RecordedSegment[]): readonly TimedSegment[] => {
  let outStart = 0;
  return segments.map((segment) => {
    const outMs = outputMsOf(segment);
    const timed = { segment, outStart, outMs };
    outStart += outMs;
    return timed;
  });
};

const recordedMsAt = (timed: readonly TimedSegment[], totalMs: number, endedAtMs: number, t: number): number => {
  if (t >= totalMs) return endedAtMs;
  for (const { segment, outStart, outMs } of timed) {
    if (outMs === 0 || t >= outStart + outMs) continue;
    return segment.startMs + (t - outStart) / outMs * (segment.endMs - segment.startMs);
  }
  return endedAtMs;
};

const snapshotIndexAt = (scene: RecordedScene, recordedMs: number): number => {
  const list = scene.browserSnapshots !== undefined && scene.browserSnapshots.length > 0 ? scene.browserSnapshots : scene.snapshots;
  let found = 0;
  list.forEach((snapshot, index) => {
    if (snapshot.tMs <= recordedMs) found = index;
  });
  return found;
};

const targetOf = (segment: RecordedSegment, grid: Grid, rect: SurfaceRect): CameraTarget | undefined => {
  if (segment.kind === 'click') {
    if (segment.zoom <= 1) return undefined;
    const centre = cellCentre(segment.to, grid, rect);
    return { scale: segment.zoom, ...clampCentre(segment.zoom, centre.x, centre.y) };
  }
  if (segment.kind !== 'type' && segment.kind !== 'focus') return undefined;
  if (segment.zoom <= 1) return undefined;
  const { focus } = segment;
  const rectWidthPx = focus.cols * rect.width / grid.cols;
  const scale = rectWidthPx > FIT_RATIO * STAGE_WIDTH / segment.zoom ? Math.max(1, FIT_RATIO * STAGE_WIDTH / rectWidthPx) : segment.zoom;
  return { scale, ...clampCentre(scale, columnX(focus.col + focus.cols / 2, grid, rect), rowY(focus.row + focus.rows / 2, grid, rect)) };
};

const targetIntervals = (timed: readonly TimedSegment[], totalMs: number, grid: Grid, rect: SurfaceRect): readonly TargetInterval[] => {
  const limit = Math.max(0, totalMs - SETTLE_MS);
  const cut = timed.flatMap(({ segment, outStart, outMs }) => {
    const target = targetOf(segment, grid, rect);
    if (target === undefined) return [];
    const start = Math.max(0, outStart - LEAD_MS);
    const end = Math.min(limit, outStart + outMs + (segment.kind === 'type' ? TYPE_SUSTAIN_MS : SUSTAIN_MS));
    return end > start ? [{ ...target, start, end }] : [];
  });
  return cut.map((interval, index) => {
    const next = cut[index + 1];
    return next !== undefined && next.start <= interval.end + MERGE_GAP_MS ? { ...interval, end: next.start } : interval;
  });
};

const targetAt = (intervals: readonly TargetInterval[], t: number): CameraTarget =>
  intervals.find((interval) => t >= interval.start && t < interval.end) ?? REST;

type SpringValue = { readonly x: number; readonly v: number };

const springStep = (state: SpringValue, target: number, dt: number): SpringValue => {
  const d = state.x - target;
  const decay = Math.exp(-SPRING_OMEGA * dt);
  const inner = state.v + SPRING_OMEGA * d;
  return { x: target + (d + inner * dt) * decay, v: (state.v - SPRING_OMEGA * inner * dt) * decay };
};

const cameraFrame = (scale: number, cx: number, cy: number, target: CameraTarget): FrameCamera => {
  if (target.scale === 1 && Math.abs(scale - 1) < SNAP_EPSILON) return { scale: 1, tx: 0, ty: 0 };
  const clampedScale = clamp(scale, 1, MAX_ZOOM);
  const centre = clampCentre(clampedScale, cx, cy);
  const roundedScale = roundTo(clampedScale, 4);
  return { scale: roundedScale, tx: roundTo(STAGE_CENTRE_X - centre.cx * roundedScale, 2), ty: roundTo(STAGE_CENTRE_Y - centre.cy * roundedScale, 2) };
};

const cameraTrack = (intervals: readonly TargetInterval[], frameTimes: readonly number[], fps: number): readonly FrameCamera[] => {
  const dt = 1 / fps;
  let scale: SpringValue = { x: REST.scale, v: 0 };
  let cx: SpringValue = { x: REST.cx, v: 0 };
  let cy: SpringValue = { x: REST.cy, v: 0 };
  return frameTimes.map((t, frame) => {
    const target = targetAt(intervals, t);
    if (frame > 0) {
      scale = springStep(scale, target.scale, dt);
      cx = springStep(cx, target.cx, dt);
      cy = springStep(cy, target.cy, dt);
    }
    return cameraFrame(scale.x, cx.x, cy.x, target);
  });
};

const clickTimings = (timed: readonly TimedSegment[]): readonly ClickTiming[] =>
  timed.flatMap(({ segment, outStart, outMs }) =>
    segment.kind === 'click' ? [{ outStart, outPress: outStart + (segment.pressMs - segment.startMs), outEnd: outStart + outMs, from: segment.from, to: segment.to }] : [],
  );

const opacityAt = (clicks: readonly ClickTiming[], typeStarts: readonly number[], t: number): number => {
  let latest = -1;
  clicks.forEach((click, index) => {
    if (click.outStart <= t) latest = index;
  });
  const click = clicks[latest];
  if (click === undefined) return 0;
  const before = opacityAt(clicks.slice(0, latest), typeStarts, click.outStart);
  const typeAfter = typeStarts.find((start) => start >= click.outEnd);
  const hideStart = Math.min(click.outEnd + POINTER_LINGER_MS, typeAfter ?? Number.POSITIVE_INFINITY);
  const shownAt = (time: number): number => (before >= 1 ? 1 : Math.min(1, before + (1 - before) * (time - click.outStart) / POINTER_FADE_IN_MS));
  if (t < hideStart) return shownAt(t);
  const level = shownAt(hideStart);
  return Math.max(0, level * (1 - (t - hideStart) / POINTER_FADE_OUT_MS));
};

const pointerPositionAt = (
  first: ClickTiming,
  clicks: readonly ClickTiming[],
  t: number,
  grid: Grid,
  rect: SurfaceRect,
): { readonly x: number; readonly y: number } => {
  const current = [...clicks].reverse().find((click) => click.outStart <= t);
  if (current === undefined) return cellCentre(first.from, grid, rect);
  if (t >= current.outPress) return cellCentre(current.to, grid, rect);
  const from = cellCentre(current.from, grid, rect);
  const to = cellCentre(current.to, grid, rect);
  const eased = easeInOutCubic((t - current.outStart) / (current.outPress - current.outStart));
  return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
};

const rippleAt = (clicks: readonly ClickTiming[], t: number): number => {
  const current = [...clicks].reverse().find((click) => click.outStart <= t);
  if (current === undefined) return -1;
  const progress = (t - current.outPress) / RIPPLE_MS;
  return progress >= 0 && progress < 1 ? roundTo(progress, 3) : -1;
};

const pointerTrack = (timed: readonly TimedSegment[], frameTimes: readonly number[], grid: Grid, rect: SurfaceRect): readonly FramePointer[] => {
  const clicks = clickTimings(timed);
  const [first] = clicks;
  if (first === undefined) return frameTimes.map(() => ({ x: 0, y: 0, opacity: 0, ripple: -1 }));
  const typeStarts = timed.flatMap(({ segment, outStart }) => (segment.kind === 'type' ? [outStart] : []));
  return frameTimes.map((t) => {
    const position = pointerPositionAt(first, clicks, t, grid, rect);
    return { x: roundTo(position.x, 2), y: roundTo(position.y, 2), opacity: roundTo(opacityAt(clicks, typeStarts, t), 3), ripple: rippleAt(clicks, t) };
  });
};

export const buildSceneTrack = (scene: RecordedScene, grid: Grid, fps: number): SceneTrack => {
  const timed = timeSegments(scene.segments);
  const totalMs = timed.reduce((sum, { outMs }) => sum + outMs, 0);
  const frames = Math.max(1, Math.ceil(totalMs * fps / 1000));
  const frameTimes = Array.from({ length: frames }, (_, frame) => frame * 1000 / fps);
  const rect = surfaceRectOf(scene.browser?.surface ?? scene.spec.surface);
  return {
    frames,
    snapshot: frameTimes.map((t) => snapshotIndexAt(scene, recordedMsAt(timed, totalMs, scene.endedAtMs, t))),
    camera: cameraTrack(targetIntervals(timed, totalMs, grid, rect), frameTimes, fps),
    pointer: pointerTrack(timed, frameTimes, grid, rect),
  };
};
