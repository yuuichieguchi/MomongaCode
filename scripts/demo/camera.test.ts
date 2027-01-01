import { describe, expect, it } from 'vitest';
import {
  BROWSER_DESKTOP_RECT,
  BROWSER_MOBILE_RECT,
  FIT_RATIO,
  POINTER_FADE_OUT_MS,
  POINTER_LINGER_MS,
  RIPPLE_MS,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  SUSTAIN_MS,
  TERMINAL_HEIGHT,
  TERMINAL_LEFT,
  TERMINAL_RECT,
  TERMINAL_TOP,
  TERMINAL_WIDTH,
  TYPE_SUSTAIN_MS,
  buildSceneTrack,
  outputMsOf,
} from './camera.ts';
import type { FrameCamera, SceneTrack } from './camera.ts';
import type { CellPoint, CellRect, RecordedScene, RecordedSegment, TerminalSnapshot } from './recording.ts';
import { MAX_ZOOM } from './steps.ts';

const grid = { cols: 116, rows: 34 };
const fps = 30;

const snapshotAt = (tMs: number): TerminalSnapshot => ({ tMs, lines: [], cursor: { x: 0, y: 0, visible: true } });

const sceneOf = (segments: readonly RecordedSegment[], snapshotTimes: readonly number[] = [0]): RecordedScene => ({
  spec: { id: 's', badge: 'B', caption: 'C', steps: [{ do: 'hold', ms: 0 }] },
  endedAtMs: segments.at(-1)?.endMs ?? 0,
  segments,
  snapshots: snapshotTimes.map(snapshotAt),
});

const hold = (startMs: number, endMs: number): RecordedSegment => ({ kind: 'hold', startMs, endMs });
const key = (startMs: number, endMs: number): RecordedSegment => ({ kind: 'key', startMs, endMs });
const wait = (startMs: number, endMs: number, maxMs: number): RecordedSegment => ({ kind: 'wait', startMs, endMs, maxMs });
const type = (startMs: number, endMs: number, focus: CellRect, zoom = 1.55): RecordedSegment => ({ kind: 'type', startMs, endMs, focus, zoom });
const click = (startMs: number, pressMs: number, endMs: number, from: CellPoint, to: CellPoint, zoom = 1.7): RecordedSegment => ({ kind: 'click', startMs, pressMs, endMs, from, to, zoom });

const cellX = (col: number): number => TERMINAL_LEFT + (col + 0.5) * TERMINAL_WIDTH / grid.cols;
const cellY = (row: number): number => TERMINAL_TOP + (row + 0.5) * TERMINAL_HEIGHT / grid.rows;
const frameOf = (ms: number): number => Math.round(ms * fps / 1000);
const cameraAt = (track: SceneTrack, frame: number): FrameCamera => {
  const camera = track.camera[frame];
  if (camera === undefined) throw new Error(`no camera at frame ${frame}`);
  return camera;
};
const pointerAt = (track: SceneTrack, frame: number) => {
  const pointer = track.pointer[frame];
  if (pointer === undefined) throw new Error(`no pointer at frame ${frame}`);
  return pointer;
};
const atRest: FrameCamera = { scale: 1, tx: 0, ty: 0 };
const firstFallingFrame = (track: SceneTrack): number => track.camera.findIndex((camera, frame) => frame > 0 && camera.scale < cameraAt(track, frame - 1).scale);

const middleRect: CellRect = { col: 40, row: 15, cols: 20, rows: 1 };
const typingScene = sceneOf([hold(0, 1000), type(1000, 1800, middleRect), wait(1800, 2000, 700), hold(2000, 4500)]);
const cornerClickScene = sceneOf([hold(0, 1000), click(1000, 1620, 2100, { col: 20, row: 25 }, { col: 3, row: 31 }), hold(2100, 4100)]);
const wideTypingScene = sceneOf([hold(0, 1000), type(1000, 1800, { col: 3, row: 20, cols: 110, rows: 1 }), hold(1800, 4000)]);
const fairlyWideTypingScene = sceneOf([hold(0, 1000), type(1000, 1800, { col: 10, row: 20, cols: 80, rows: 1 }), hold(1800, 4000)]);
const closeZoomsScene = sceneOf([hold(0, 1000), type(1000, 1600, { col: 10, row: 5, cols: 10, rows: 1 }), hold(1600, 2300), type(2300, 2900, { col: 90, row: 28, cols: 10, rows: 1 }), hold(2900, 6000)]);
const distantZoomsScene = sceneOf([hold(0, 1000), type(1000, 1600, { col: 10, row: 5, cols: 10, rows: 1 }), hold(1600, 5000), type(5000, 5600, { col: 90, row: 28, cols: 10, rows: 1 }), hold(5600, 9000)]);
const typingAtTheEndScene = sceneOf([hold(0, 1000), type(1000, 2000, middleRect)]);
const clickFrom: CellPoint = { col: 80, row: 20 };
const clickTo: CellPoint = { col: 60, row: 10 };
const oneClickScene = sceneOf([hold(0, 1000), click(1000, 1600, 2100, clickFrom, clickTo), hold(2100, 5000)]);
const clickThenTypeScene = sceneOf([hold(0, 1000), click(1000, 1600, 2100, clickFrom, clickTo), hold(2100, 2500), type(2500, 3300, middleRect), hold(3300, 5000)]);
const focusScene = sceneOf([hold(0, 1000), { kind: 'focus', startMs: 1000, endMs: 2000, focus: middleRect, zoom: 1.45 }, hold(2000, 5000)]);
const clickAfterLongWaitScene = sceneOf([hold(0, 300), wait(300, 3300, 700), click(3300, 3900, 4400, clickFrom, clickTo), hold(4400, 5000)]);

describe('demo video time', () => {
  it('shortens a long wait to its limit so the viewer does not sit through it', () => {
    expect(outputMsOf(wait(300, 3300, 700))).toBe(700);
  });

  it('keeps a wait that is shorter than its limit as long as it was', () => {
    expect(outputMsOf(wait(100, 400, 700))).toBe(300);
  });

  it('shows holds, keys, typing, focus and clicks for as long as they took', () => {
    expect(outputMsOf(hold(0, 1234))).toBe(1234);
    expect(outputMsOf(key(500, 820))).toBe(320);
    expect(outputMsOf(type(1000, 1800, middleRect))).toBe(800);
    expect(outputMsOf({ kind: 'focus', startMs: 200, endMs: 1700, focus: middleRect, zoom: 1.45 })).toBe(1500);
    expect(outputMsOf(click(0, 620, 1100, clickFrom, clickTo))).toBe(1100);
  });

  it('gives a scene as many frames as its shortened length needs, rounded up', () => {
    const track = buildSceneTrack(sceneOf([hold(0, 1010), wait(1010, 2010, 400)]), grid, fps);
    expect(track.frames).toBe(Math.ceil(1410 * fps / 1000));
    expect(track.frames).toBe(43);
    expect(track.snapshot).toHaveLength(43);
    expect(track.camera).toHaveLength(43);
    expect(track.pointer).toHaveLength(43);
  });

  it('gives a scene with no time one still frame', () => {
    const track = buildSceneTrack(sceneOf([hold(0, 0)]), grid, fps);
    expect(track.frames).toBe(1);
    expect(track.snapshot).toEqual([0]);
    expect(track.camera).toEqual([atRest]);
    expect(track.pointer).toEqual([{ x: 0, y: 0, opacity: 0, ripple: -1 }]);
  });
});

describe('which screen each frame shows', () => {
  const scene = sceneOf([hold(0, 300), wait(300, 3300, 700), hold(3300, 3600)], [0, 200, 1000, 2000, 3000, 3400, 3500]);
  const track = buildSceneTrack(scene, grid, fps);

  it('plays the hold before a long wait at its real speed', () => {
    expect(track.frames).toBe(39);
    expect(track.snapshot[0]).toBe(0);
    expect(track.snapshot[frameOf(200)]).toBe(1);
    expect(track.snapshot[frameOf(300)]).toBe(1);
  });

  it('runs through a long wait faster than it was recorded', () => {
    expect(track.snapshot[frameOf(500)]).toBe(2);
    expect(track.snapshot[frameOf(800)]).toBe(3);
  });

  it('shows the screens recorded after the wait once the wait is over', () => {
    expect(track.snapshot[frameOf(1100)]).toBe(5);
  });

  it('ends on the last screen recorded before the scene ended', () => {
    expect(track.snapshot[track.frames - 1]).toBe(6);
  });
});

describe('camera at rest', () => {
  it('never moves when nothing is typed, focused or clicked', () => {
    const track = buildSceneTrack(sceneOf([hold(0, 1000), key(1000, 1440), wait(1440, 4000, 700), hold(4000, 5000)]), grid, fps);
    expect(track.camera).toHaveLength(track.frames);
    for (const camera of track.camera) expect(camera).toEqual(atRest);
  });
});

describe('camera zooms in on typing', () => {
  const track = buildSceneTrack(typingScene, grid, fps);
  const leadFrame = Math.ceil((1000 - 180) * fps / 1000);
  const typeEndFrame = frameOf(1800);
  const sustainEndFrame = Math.ceil((1800 + 120) * fps / 1000);

  it('starts with the whole screen in view', () => {
    expect(track.frames).toBe(135);
    expect(cameraAt(track, 0)).toEqual(atRest);
    expect(cameraAt(track, leadFrame - 1)).toEqual(atRest);
  });

  it('zooms in steadily from just before the typing begins', () => {
    for (let frame = leadFrame + 1; frame <= typeEndFrame; frame += 1) {
      expect(cameraAt(track, frame).scale).toBeGreaterThanOrEqual(cameraAt(track, frame - 1).scale);
    }
    expect(cameraAt(track, leadFrame + 3).scale).toBeGreaterThan(1);
  });

  it('has the typed text big and in the middle of the frame by the time typing ends', () => {
    const camera = cameraAt(track, typeEndFrame);
    expect(Math.abs(camera.scale - 1.55)).toBeLessThan(0.02);
    const centreX = TERMINAL_LEFT + (middleRect.col + middleRect.cols / 2) * TERMINAL_WIDTH / grid.cols;
    const centreY = TERMINAL_TOP + (middleRect.row + middleRect.rows / 2) * TERMINAL_HEIGHT / grid.rows;
    expect(Math.abs(centreX * camera.scale + camera.tx - STAGE_WIDTH / 2)).toBeLessThan(3);
    expect(Math.abs(centreY * camera.scale + camera.ty - STAGE_HEIGHT / 2)).toBeLessThan(3);
  });

  it('zooms back out after the typing has been on screen a while', () => {
    expect(cameraAt(track, sustainEndFrame + 12).scale).toBeLessThan(cameraAt(track, sustainEndFrame).scale);
  });

  it('ends on the whole screen exactly', () => {
    expect(cameraAt(track, track.frames - 1)).toEqual(atRest);
  });
});

describe('how long the camera holds after a zoom', () => {
  it('pulls back as soon as typing ends, after the short typing hold', () => {
    expect(TYPE_SUSTAIN_MS).toBe(120);
    expect(SUSTAIN_MS).toBe(420);
    const falling = firstFallingFrame(buildSceneTrack(typingScene, grid, fps));
    expect(Math.abs(falling - Math.ceil((1800 + 120) * fps / 1000))).toBeLessThanOrEqual(1);
  });

  it('holds on a click for the full hold before pulling back', () => {
    const falling = firstFallingFrame(buildSceneTrack(oneClickScene, grid, fps));
    expect(Math.abs(falling - Math.ceil((2100 + 420) * fps / 1000))).toBeLessThanOrEqual(1);
  });

  it('holds on a focus for the full hold before pulling back', () => {
    const falling = firstFallingFrame(buildSceneTrack(focusScene, grid, fps));
    expect(Math.abs(falling - Math.ceil((2000 + 420) * fps / 1000))).toBeLessThanOrEqual(1);
  });
});

describe('camera zooms in on a click near a corner', () => {
  const track = buildSceneTrack(cornerClickScene, grid, fps);

  it('zooms in at all', () => {
    expect(Math.max(...track.camera.map((camera) => camera.scale))).toBeGreaterThan(1.5);
  });

  it('never shows anything outside the stage', () => {
    const epsilon = 0.05;
    for (const camera of track.camera) {
      expect(camera.tx).toBeLessThanOrEqual(epsilon);
      expect(camera.ty).toBeLessThanOrEqual(epsilon);
      expect(camera.tx).toBeGreaterThanOrEqual(STAGE_WIDTH - STAGE_WIDTH * camera.scale - epsilon);
      expect(camera.ty).toBeGreaterThanOrEqual(STAGE_HEIGHT - STAGE_HEIGHT * camera.scale - epsilon);
    }
  });

  it('keeps the clicked cell inside the frame', () => {
    for (const camera of track.camera) {
      const x = cellX(3) * camera.scale + camera.tx;
      const y = cellY(31) * camera.scale + camera.ty;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(STAGE_WIDTH);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(STAGE_HEIGHT);
    }
  });
});

describe('camera fits wide typed text', () => {
  it('barely zooms on a line of text almost as wide as the screen', () => {
    const rectWidthPx = 110 * TERMINAL_WIDTH / grid.cols;
    const limit = Math.max(1, FIT_RATIO * STAGE_WIDTH / rectWidthPx) + 0.001;
    for (const camera of buildSceneTrack(wideTypingScene, grid, fps).camera) expect(camera.scale).toBeLessThanOrEqual(limit);
  });

  it('zooms only as far as a wide line still fits', () => {
    const rectWidthPx = 80 * TERMINAL_WIDTH / grid.cols;
    const fitted = Math.max(1, FIT_RATIO * STAGE_WIDTH / rectWidthPx);
    expect(fitted).toBeLessThan(1.55);
    const track = buildSceneTrack(fairlyWideTypingScene, grid, fps);
    for (const camera of track.camera) expect(camera.scale).toBeLessThanOrEqual(fitted + 0.001);
    expect(Math.abs(cameraAt(track, frameOf(1800)).scale - fitted)).toBeLessThan(0.02);
  });
});

describe('camera between two zooms', () => {
  it('pans from one to the other without zooming out when they come close together', () => {
    const track = buildSceneTrack(closeZoomsScene, grid, fps);
    for (let frame = frameOf(1600); frame <= frameOf(2300); frame += 1) expect(cameraAt(track, frame).scale).toBeGreaterThan(1.2);
  });

  it('shows the whole screen between two zooms far apart', () => {
    const track = buildSceneTrack(distantZoomsScene, grid, fps);
    expect(cameraAt(track, frameOf(1600)).scale).toBeGreaterThan(1.2);
    expect(cameraAt(track, frameOf(4000))).toEqual(atRest);
    expect(cameraAt(track, frameOf(5600)).scale).toBeGreaterThan(1.2);
  });
});

describe('camera at the end of a scene', () => {
  it('is back on the whole screen when typing runs to the very end', () => {
    const track = buildSceneTrack(typingAtTheEndScene, grid, fps);
    expect(Math.abs(cameraAt(track, track.frames - 1).scale - 1)).toBeLessThan(0.01);
  });
});

describe('camera limits', () => {
  it('never zooms past the maximum nor out past the whole screen', () => {
    const scenes = [typingScene, cornerClickScene, wideTypingScene, fairlyWideTypingScene, closeZoomsScene, distantZoomsScene, typingAtTheEndScene, oneClickScene, clickThenTypeScene, clickAfterLongWaitScene, focusScene];
    for (const scene of scenes) {
      for (const camera of buildSceneTrack(scene, grid, fps).camera) {
        expect(camera.scale).toBeLessThanOrEqual(MAX_ZOOM);
        expect(camera.scale).toBeGreaterThanOrEqual(1);
      }
    }
  });
});

describe('mouse pointer', () => {
  it('is never shown in a scene without clicks', () => {
    const track = buildSceneTrack(typingScene, grid, fps);
    expect(track.pointer).toHaveLength(track.frames);
    for (const pointer of track.pointer) expect(pointer).toEqual({ x: 0, y: 0, opacity: 0, ripple: -1 });
  });

  const track = buildSceneTrack(oneClickScene, grid, fps);
  const pressFrame = frameOf(1600);

  it('is hidden and waits where it starts before the click begins', () => {
    for (let frame = 0; frame < frameOf(1000); frame += 1) {
      const pointer = pointerAt(track, frame);
      expect(pointer.opacity).toBe(0);
      expect(pointer.x).toBeCloseTo(cellX(clickFrom.col), 2);
      expect(pointer.y).toBeCloseTo(cellY(clickFrom.row), 2);
      expect(pointer.ripple).toBe(-1);
    }
  });

  it('is half-way along its path half-way through the glide', () => {
    const pointer = pointerAt(track, frameOf(1300));
    expect(pointer.x).toBeCloseTo((cellX(clickFrom.col) + cellX(clickTo.col)) / 2, 2);
    expect(pointer.y).toBeCloseTo((cellY(clickFrom.row) + cellY(clickTo.row)) / 2, 2);
  });

  it('is on the clicked cell and fully visible when the button is pressed', () => {
    const pointer = pointerAt(track, pressFrame);
    expect(pointer.x).toBeCloseTo(cellX(clickTo.col), 2);
    expect(pointer.y).toBeCloseTo(cellY(clickTo.row), 2);
    expect(pointer.opacity).toBe(1);
  });

  it('shows a ripple only for a short while from the press', () => {
    expect(pointerAt(track, pressFrame - 1).ripple).toBe(-1);
    expect(pointerAt(track, pressFrame).ripple).toBe(0);
    expect(pointerAt(track, pressFrame + 1).ripple).toBeGreaterThan(0);
    expect(pointerAt(track, pressFrame + 1).ripple).toBeLessThan(0.1);
    expect(pointerAt(track, Math.ceil((1600 + RIPPLE_MS) * fps / 1000)).ripple).toBe(-1);
  });

  it('stays visible a while after the click and then fades away', () => {
    expect(pointerAt(track, Math.floor((2100 + POINTER_LINGER_MS) * fps / 1000) - 1).opacity).toBe(1);
    expect(pointerAt(track, Math.ceil((2100 + POINTER_LINGER_MS + POINTER_FADE_OUT_MS) * fps / 1000)).opacity).toBe(0);
    expect(pointerAt(track, track.frames - 1).opacity).toBe(0);
  });

  it('goes away sooner when typing starts after the click', () => {
    const typed = buildSceneTrack(clickThenTypeScene, grid, fps);
    expect(pointerAt(typed, frameOf(2400)).opacity).toBe(1);
    expect(pointerAt(typed, Math.ceil((2500 + POINTER_FADE_OUT_MS) * fps / 1000)).opacity).toBe(0);
    expect(pointerAt(track, Math.ceil((2500 + POINTER_FADE_OUT_MS) * fps / 1000)).opacity).toBe(1);
  });

  it('presses at the moment of the shortened video, not of the recording, after a long wait', () => {
    const shortened = buildSceneTrack(clickAfterLongWaitScene, grid, fps);
    const videoPressFrame = frameOf(300 + 700 + (3900 - 3300));
    expect(shortened.frames).toBe(81);
    expect(pointerAt(shortened, videoPressFrame - 1).ripple).toBe(-1);
    expect(pointerAt(shortened, videoPressFrame).ripple).toBe(0);
    expect(pointerAt(shortened, videoPressFrame).x).toBeCloseTo(cellX(clickTo.col), 2);
    expect(pointerAt(shortened, videoPressFrame).y).toBeCloseTo(cellY(clickTo.row), 2);
    expect(pointerAt(shortened, videoPressFrame).opacity).toBe(1);
  });
});

describe('surface-aware pointer and camera coordinates', () => {
  const normalizedPointToCell = (nx: number, ny: number): CellPoint => ({
    col: nx * grid.cols - 0.5,
    row: ny * grid.rows - 0.5,
  });

  const surfaceScene = (
    surface: 'terminal' | 'webui-desktop' | 'webui-mobile',
    segments: readonly RecordedSegment[],
    viaBrowserMeta = false,
  ): RecordedScene => ({
    spec: {
      id: `surface-${surface}`,
      badge: 'B',
      caption: 'C',
      ...(viaBrowserMeta ? {} : { surface }),
      steps: [{ do: 'hold', ms: 0 }],
    },
    endedAtMs: segments.at(-1)?.endMs ?? 0,
    segments,
    snapshots: [snapshotAt(0)],
    ...(viaBrowserMeta && surface !== 'terminal'
      ? { browser: { surface, viewport: { width: 1414, height: 730 }, displayUrl: 'http://127.0.0.1:3742/' } }
      : {}),
  });

  it('projects webui-desktop clicks and focus zoom onto BROWSER_DESKTOP_RECT', () => {
    const samples: readonly (readonly [number, number])[] = [
      [0.12, 0.04],
      [0.68, 0.58],
      [0.82, 0.92],
    ];
    for (const viaBrowserMeta of [false, true]) {
      for (const [nx, ny] of samples) {
        const to = normalizedPointToCell(nx, ny);
        const from = normalizedPointToCell(0.5, 0.5);
        const track = buildSceneTrack(
          surfaceScene('webui-desktop', [hold(0, 200), click(200, 600, 1000, from, to, 1.5), hold(1000, 3000)], viaBrowserMeta),
          grid,
          fps,
        );
        const expectedX = BROWSER_DESKTOP_RECT.left + nx * BROWSER_DESKTOP_RECT.width;
        const expectedY = BROWSER_DESKTOP_RECT.top + ny * BROWSER_DESKTOP_RECT.height;
        const pressPointer = pointerAt(track, frameOf(600));
        expect(Math.abs(pressPointer.x - expectedX)).toBeLessThan(0.1);
        expect(Math.abs(pressPointer.y - expectedY)).toBeLessThan(0.1);
      }
    }

    const focusNx = 0.5;
    const focusNy = 0.4;
    const focusRect: CellRect = {
      col: (focusNx - 0.05) * grid.cols,
      row: (focusNy - 0.05) * grid.rows,
      cols: 0.1 * grid.cols,
      rows: 0.1 * grid.rows,
    };
    const track = buildSceneTrack(
      surfaceScene('webui-desktop', [hold(0, 500), { kind: 'focus', startMs: 500, endMs: 2500, focus: focusRect, zoom: 1.5 }, hold(2500, 4500)]),
      grid,
      fps,
    );
    const cam = cameraAt(track, frameOf(2200));
    const cx = BROWSER_DESKTOP_RECT.left + focusNx * BROWSER_DESKTOP_RECT.width;
    const cy = BROWSER_DESKTOP_RECT.top + focusNy * BROWSER_DESKTOP_RECT.height;
    expect(Math.abs(cx * cam.scale + cam.tx - STAGE_WIDTH / 2)).toBeLessThan(3);
    expect(Math.abs(cy * cam.scale + cam.ty - STAGE_HEIGHT / 2)).toBeLessThan(3);
  });

  it('projects webui-mobile clicks onto BROWSER_MOBILE_RECT', () => {
    const nx = 0.35;
    const ny = 0.72;
    const track = buildSceneTrack(
      surfaceScene('webui-mobile', [hold(0, 200), click(200, 600, 1000, normalizedPointToCell(0.5, 0.5), normalizedPointToCell(nx, ny), 1), hold(1000, 2000)], true),
      grid,
      fps,
    );
    const pressPointer = pointerAt(track, frameOf(600));
    expect(Math.abs(pressPointer.x - (BROWSER_MOBILE_RECT.left + nx * BROWSER_MOBILE_RECT.width))).toBeLessThan(0.1);
    expect(Math.abs(pressPointer.y - (BROWSER_MOBILE_RECT.top + ny * BROWSER_MOBILE_RECT.height))).toBeLessThan(0.1);
  });

  it('keeps terminal clicks on TERMINAL_RECT', () => {
    const nx = 0.4;
    const ny = 0.6;
    const track = buildSceneTrack(
      surfaceScene('terminal', [hold(0, 200), click(200, 600, 1000, normalizedPointToCell(0.1, 0.1), normalizedPointToCell(nx, ny), 1), hold(1000, 2000)]),
      grid,
      fps,
    );
    const pressPointer = pointerAt(track, frameOf(600));
    expect(Math.abs(pressPointer.x - (TERMINAL_RECT.left + nx * TERMINAL_RECT.width))).toBeLessThan(0.1);
    expect(Math.abs(pressPointer.y - (TERMINAL_RECT.top + ny * TERMINAL_RECT.height))).toBeLessThan(0.1);
  });
});
