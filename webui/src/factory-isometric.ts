import {
  BELT_U_END,
  BELT_U_START,
  BELT_V_END,
  BELT_V_START,
  BELT_Z_TOP,
  CRATE_DU,
  CRATE_DV,
  CRATE_DZ,
  DEFAULT_ISO_CAMERA,
  MAX_ISO_ZOOM,
  MIN_ISO_ZOOM,
  QA_GATE_ANCHOR,
  QA_U0,
  QA_U1,
  QA_V0,
  QA_V1,
  QA_Z_TOP,
  WORLD_U,
  WORLD_V,
  buildIsoSceneModel,
  createIsoProjector,
  hitTestIsoTarget,
  selectIsoThemePalette,
} from './factory-isometric-model.ts';
import type {
  IsoBayModel,
  IsoCamera,
  IsoCrateModel,
  IsoHitTarget,
  IsoLedKind,
  IsoPoint2D,
  IsoProjector,
  IsoSceneModel,
  IsoThemePalette,
} from './factory-isometric-model.ts';
import type { FactoryBoardState } from './factory-board.ts';
import type { FactoryItem, FactoryStatusSnapshot } from './types.ts';

export type CrateOverlayAnchor = {
  readonly itemId: string;
  readonly item: FactoryItem;
  readonly stage: FactoryItem['stage'];
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly matched: boolean;
  readonly selected: boolean;
};

export type FloorLayoutFrame = {
  readonly width: number;
  readonly height: number;
  readonly camera: IsoCamera;
  readonly gateAnchor: IsoPoint2D;
  readonly crates: readonly CrateOverlayAnchor[];
  readonly hoveredItemId: string | undefined;
  readonly dragging: boolean;
};

export type FactoryFloorCallbacks = {
  readonly onSelectItem: (itemId: string) => void;
  readonly onToggleBotFilter: (botId: string) => void;
  readonly onHoverItem?: (itemId: string | undefined, anchor?: CrateOverlayAnchor) => void;
  readonly onLayoutFrame?: (frame: FloorLayoutFrame) => void;
};

export type FactoryFloorRenderer = {
  update(snapshot: FactoryStatusSnapshot, state: FactoryBoardState): void;
  setHoveredItemId(itemId: string | undefined): void;
  zoomIn(): void;
  zoomOut(): void;
  resetCamera(): void;
  getCamera(): IsoCamera;
  destroy(): void;
};

// ---------------- Low-level Canvas 2D Isometric Drawing Helpers ----------------

const fillPoly = (ctx: CanvasRenderingContext2D, pts: readonly IsoPoint2D[], fill: string | CanvasGradient): void => {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
};

const strokePoly = (ctx: CanvasRenderingContext2D, pts: readonly IsoPoint2D[], stroke: string, lineWidth = 1): void => {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  ctx.closePath();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
};

const drawIsoBox = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  u: number,
  v: number,
  z: number,
  du: number,
  dv: number,
  dz: number,
  colors: { readonly top: string; readonly front: string; readonly right: string; readonly stroke?: string; readonly rim?: string },
): void => {
  const p100 = proj.p(u + du, v, z);
  const p110 = proj.p(u + du, v + dv, z);
  const p010 = proj.p(u, v + dv, z);
  const p001 = proj.p(u, v, z + dz);
  const p101 = proj.p(u + du, v, z + dz);
  const p111 = proj.p(u + du, v + dv, z + dz);
  const p011 = proj.p(u, v + dv, z + dz);

  const frontPts = [p010, p110, p111, p011];
  const rightPts = [p110, p100, p101, p111];
  const topPts = [p001, p101, p111, p011];

  fillPoly(ctx, frontPts, colors.front);
  fillPoly(ctx, rightPts, colors.right);
  fillPoly(ctx, topPts, colors.top);

  if (colors.stroke) {
    strokePoly(ctx, frontPts, colors.stroke, 0.9);
    strokePoly(ctx, rightPts, colors.stroke, 0.9);
    strokePoly(ctx, topPts, colors.stroke, 0.9);
  }
  if (colors.rim) {
    ctx.beginPath();
    ctx.moveTo(p011.x, p011.y);
    ctx.lineTo(p111.x, p111.y);
    ctx.lineTo(p101.x, p101.y);
    ctx.strokeStyle = colors.rim;
    ctx.lineWidth = Math.max(0.8, proj.scale * 1.05);
    ctx.stroke();
  }
};

const drawRoundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void => {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
};

const ledColorFor = (kind: IsoLedKind, pal: IsoThemePalette): string => {
  if (kind === 'success') return pal.success;
  if (kind === 'warning') return pal.warning;
  if (kind === 'error') return pal.error;
  return pal.accent;
};

const shadeHex = (hex: string, factor: number): string => {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `rgb(${r}, ${g}, ${b})`;
};

const tintHex = (hex: string, amount: number): string => {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = Math.round(parseInt(clean.slice(0, 2), 16) + (255 - parseInt(clean.slice(0, 2), 16)) * amount);
  const g = Math.round(parseInt(clean.slice(2, 4), 16) + (255 - parseInt(clean.slice(2, 4), 16)) * amount);
  const b = Math.round(parseInt(clean.slice(4, 6), 16) + (255 - parseInt(clean.slice(4, 6), 16)) * amount);
  return `rgb(${r}, ${g}, ${b})`;
};

// ---------------- Architectural Floor, Walls & Props ----------------

const drawFloorSlabAndZones = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
): void => {
  const shPts = [
    proj.p(-0.25, 0.45, -0.9),
    proj.p(WORLD_U + 0.5, 0.45, -0.9),
    proj.p(WORLD_U + 0.5, WORLD_V + 0.65, -0.9),
    proj.p(-0.25, WORLD_V + 0.65, -0.9),
  ];
  ctx.save();
  ctx.filter = `blur(${Math.max(5, Math.round(14 * proj.baseScale))}px)`;
  fillPoly(ctx, shPts, pal.slabShadow);
  ctx.restore();

  drawIsoBox(ctx, proj, 0, 0, -0.62, WORLD_U, WORLD_V, 0.62, {
    top: pal.floorTop,
    front: pal.slabFront,
    right: pal.slabRight,
    rim: pal.slabLip,
  });

  // Recessed apron groove
  const lipA = proj.p(0, WORLD_V, -0.45);
  const lipB = proj.p(WORLD_U, WORLD_V, -0.45);
  const lipC = proj.p(WORLD_U, 0, -0.45);
  ctx.beginPath();
  ctx.moveTo(lipA.x, lipA.y);
  ctx.lineTo(lipB.x, lipB.y);
  ctx.lineTo(lipC.x, lipC.y);
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.lineWidth = Math.max(1, 2 * proj.scale);
  ctx.stroke();

  // Concrete tile grid
  for (let tu = 0; tu < WORLD_U; tu += 2) {
    for (let tv = 0; tv < WORLD_V; tv += 2) {
      if (((tu / 2) + (tv / 2)) % 2 === 0) {
        const dv = Math.min(2, WORLD_V - tv);
        fillPoly(
          ctx,
          [proj.p(tu, tv, 0), proj.p(tu + 2, tv, 0), proj.p(tu + 2, tv + dv, 0), proj.p(tu, tv + dv, 0)],
          pal.floorTopAlt,
        );
      }
    }
  }
  ctx.strokeStyle = pal.floorTileLine;
  ctx.lineWidth = Math.max(0.5, 0.8 * proj.scale);
  for (let u = 2; u < WORLD_U; u += 2) {
    const a = proj.p(u, 0, 0);
    const b = proj.p(u, WORLD_V, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let v = 2; v < WORLD_V; v += 2) {
    const a = proj.p(0, v, 0);
    const b = proj.p(WORLD_U, v, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // 4 Station floor zone mats
  const zones: readonly { u0: number; u1: number; tint: string; label: string; color: string; count: number }[] = [
    { u0: 0.35, u1: 6.15, tint: pal.zoneTintIntake, label: `01 ${model.stationTitles.intake}`, color: pal.error, count: model.counts.intake },
    { u0: 6.4, u1: 17.7, tint: pal.zoneTintAssembly, label: `02 ${model.stationTitles.working}`, color: pal.accent, count: model.counts.working },
    { u0: 17.95, u1: 22.5, tint: pal.zoneTintQa, label: `03 ${model.stationTitles.review}`, color: pal.warning, count: model.counts.review },
    { u0: 22.8, u1: 27.65, tint: pal.zoneTintDispatch, label: `04 ${model.stationTitles.live}`, color: pal.success, count: model.counts.live },
  ];
  for (const z of zones) {
    const pts = [proj.p(z.u0, 0.25, 0), proj.p(z.u1, 0.25, 0), proj.p(z.u1, WORLD_V - 0.3, 0), proj.p(z.u0, WORLD_V - 0.3, 0)];
    fillPoly(ctx, pts, z.tint);
    strokePoly(ctx, pts, z.color + '44', Math.max(0.8, 1.2 * proj.scale));
  }

  // Subtle floor light spill beneath back windows
  for (const wu of [3.1, 8.8, 14.0, 20.1]) {
    const wPts = [proj.p(wu - 1.3, 0.05, 0), proj.p(wu + 1.3, 0.05, 0), proj.p(wu + 1.9, 5.2, 0), proj.p(wu - 0.9, 5.2, 0)];
    fillPoly(ctx, wPts, pal.windowSpill);
  }

  // Painted corridor safety stripes flanking conveyor
  const drawSafetyLine = (vPos: number): void => {
    for (let su = 0.5; su < 26.8; su += 1.0) {
      const segEnd = Math.min(27.2, su + 0.55);
      fillPoly(
        ctx,
        [proj.p(su, vPos, 0), proj.p(segEnd, vPos, 0), proj.p(segEnd, vPos + 0.16, 0), proj.p(su, vPos + 0.16, 0)],
        model.halted ? pal.error : pal.hazardYellow,
      );
    }
  };
  drawSafetyLine(7.05);
  drawSafetyLine(9.52);

  // Ambient occlusion along back wall base
  fillPoly(ctx, [proj.p(0, 0, 0), proj.p(WORLD_U, 0, 0), proj.p(WORLD_U, 0.6, 0), proj.p(0, 0.6, 0)], 'rgba(0,0,0,0.22)');

  // Embossed industrial bay signage along vertical concrete front apron (100% unobstructed by pallets!)
  ctx.save();
  const fontSize = Math.max(8, Math.round(9.8 * proj.scale));
  ctx.font = `800 ${fontSize}px "SF Mono", Menlo, monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (const z of zones) {
    const anchor = proj.p((z.u0 + z.u1) * 0.5, WORLD_V + 0.02, -0.28);
    const labelText = `${z.label} · ${z.count}`;
    ctx.fillStyle = z.color;
    ctx.globalAlpha = pal.isDark ? 0.96 : 1;
    ctx.fillText(labelText, anchor.x, anchor.y);
  }
  ctx.restore();
};

const drawWallsAndFixtures = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  timeSec: number,
): void => {
  const wallH = 3.7;

  drawIsoBox(ctx, proj, -0.4, -0.4, 0, WORLD_U + 0.4, 0.4, wallH, {
    top: pal.backWallTop,
    front: pal.backWall,
    right: pal.slabRight,
    rim: pal.slabLip,
  });

  drawIsoBox(ctx, proj, -0.4, 0, 0, 0.4, WORLD_V, wallH, {
    top: pal.sideWallTop,
    front: pal.slabFront,
    right: pal.sideWall,
    rim: pal.slabLip,
  });

  // Vertical ribbed architectural panels
  for (let u = 1.0; u < WORLD_U; u += 1.0) {
    const a = proj.p(u, 0, 0);
    const b = proj.p(u, 0, wallH);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = pal.backWallRib;
    ctx.lineWidth = Math.max(0.7, 1.1 * proj.scale);
    ctx.stroke();
  }

  // Dado wainscot
  fillPoly(
    ctx,
    [proj.p(0, 0, 0), proj.p(WORLD_U, 0, 0), proj.p(WORLD_U, 0, 0.9), proj.p(0, 0, 0.9)],
    pal.isDark ? 'rgba(0,0,0,0.2)' : 'rgba(71,85,105,0.13)',
  );

  // Recessed multi-pane windows
  const windowSpans: readonly [number, number][] = [
    [1.6, 4.6],
    [7.2, 10.4],
    [12.4, 15.6],
    [18.8, 21.4],
  ];
  for (const [u0, u1] of windowSpans) {
    const pBL = proj.p(u0, 0.01, 1.52);
    const pBR = proj.p(u1, 0.01, 1.52);
    const pTR = proj.p(u1, 0.01, 3.05);
    const pTL = proj.p(u0, 0.01, 3.05);
    const grad = ctx.createLinearGradient(pTL.x, pTL.y, pBL.x, pBL.y);
    grad.addColorStop(0, pal.windowSkyTop);
    grad.addColorStop(1, pal.windowSkyBottom);
    fillPoly(ctx, [pBL, pBR, pTR, pTL], grad);
    fillPoly(
      ctx,
      [proj.p(u0 + 0.4, 0.01, 3.05), proj.p(u0 + 1.05, 0.01, 3.05), proj.p(u0 + 0.55, 0.01, 1.52), proj.p(u0 + 0.05, 0.01, 1.52)],
      pal.windowGlare,
    );
    strokePoly(ctx, [pBL, pBR, pTR, pTL], pal.windowFrame, Math.max(1.2, 2.0 * proj.scale));
    const midU = (u0 + u1) * 0.5;
    const midZ = (1.52 + 3.05) * 0.5;
    ctx.strokeStyle = pal.windowFrame;
    ctx.lineWidth = Math.max(1, 1.7 * proj.scale);
    ctx.beginPath();
    const mv0 = proj.p(midU, 0.01, 1.52);
    const mv1 = proj.p(midU, 0.01, 3.05);
    const mh0 = proj.p(u0, 0.01, midZ);
    const mh1 = proj.p(u1, 0.01, midZ);
    ctx.moveTo(mv0.x, mv0.y);
    ctx.lineTo(mv1.x, mv1.y);
    ctx.moveTo(mh0.x, mh0.y);
    ctx.lineTo(mh1.x, mh1.y);
    ctx.stroke();

    drawIsoBox(ctx, proj, u0 - 0.08, 0, 1.42, u1 - u0 + 0.16, 0.16, 0.12, {
      top: pal.beamTop,
      front: pal.beamFront,
      right: pal.beamRight,
    });
  }

  // Left cutaway wall windows
  for (const [v0, v1] of [[2.2, 5.4], [8.2, 11.4]] as const) {
    const swBL = proj.p(0.01, v0, 1.52);
    const swBR = proj.p(0.01, v1, 1.52);
    const swTR = proj.p(0.01, v1, 3.0);
    const swTL = proj.p(0.01, v0, 3.0);
    const swGrad = ctx.createLinearGradient(swTL.x, swTL.y, swBL.x, swBL.y);
    swGrad.addColorStop(0, pal.windowSkyTop);
    swGrad.addColorStop(1, pal.windowSkyBottom);
    fillPoly(ctx, [swBL, swBR, swTR, swTL], swGrad);
    strokePoly(ctx, [swBL, swBR, swTR, swTL], pal.windowFrame, Math.max(1.2, 1.8 * proj.scale));
  }

  // Corrugated Dispatch roll-up loading shutter (right back wall)
  const shU0 = 23.4;
  const shU1 = 26.85;
  const shH = 2.75;
  drawIsoBox(ctx, proj, shU0 - 0.16, 0, 0, shU1 - shU0 + 0.32, 0.16, shH + 0.28, {
    top: pal.beamTop,
    front: pal.beamFront,
    right: pal.beamRight,
  });
  fillPoly(
    ctx,
    [proj.p(shU0, 0.17, 0), proj.p(shU1, 0.17, 0), proj.p(shU1, 0.17, shH), proj.p(shU0, 0.17, shH)],
    pal.shutterFill,
  );
  for (let sz = 0.24; sz < shH; sz += 0.28) {
    const a = proj.p(shU0, 0.17, sz);
    const b = proj.p(shU1, 0.17, sz);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = pal.shutterSlat;
    ctx.lineWidth = Math.max(0.8, 1.2 * proj.scale);
    ctx.stroke();
  }
  const signA = proj.p(shU0 + 0.45, 0.2, shH + 0.36);
  const signB = proj.p(shU1 - 0.45, 0.2, shH + 0.36);
  const signC = proj.p(shU1 - 0.45, 0.2, shH + 0.76);
  const signD = proj.p(shU0 + 0.45, 0.2, shH + 0.76);
  fillPoly(ctx, [signA, signB, signC, signD], '#064e3b');
  strokePoly(ctx, [signA, signB, signC, signD], pal.success, Math.max(1, 1.4 * proj.scale));
  const signCenter = proj.p((shU0 + shU1) * 0.5, 0.21, shH + 0.56);
  ctx.save();
  ctx.font = `800 ${Math.max(7.5, Math.round(9.5 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.fillStyle = pal.success;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('OUTBOUND', signCenter.x, signCenter.y);
  ctx.restore();

  // Safety bollards flanking shutter
  for (const bu of [shU0 - 0.3, shU1 + 0.14]) {
    drawIsoBox(ctx, proj, bu, 0.35, 0, 0.16, 0.16, 0.78, {
      top: pal.hazardYellow,
      front: pal.hazardYellow,
      right: shadeHex(pal.hazardYellow, 0.72),
    });
  }

  // Overhead ductwork & amber utility pipe
  drawIsoBox(ctx, proj, 0, 0, 3.28, WORLD_U - 0.2, 0.34, 0.24, {
    top: pal.pipeTop,
    front: pal.pipeFront,
    right: pal.beamRight,
  });
  drawIsoBox(ctx, proj, 0, 0, 3.12, 23.0, 0.2, 0.1, {
    top: tintHex(pal.pipeAccent, 0.22),
    front: pal.pipeAccent,
    right: shadeHex(pal.pipeAccent, 0.7),
  });

  // Structural steel I-beam columns
  for (const cu of [0.02, 6.22, 17.75, 22.58, WORLD_U - 0.28]) {
    drawIsoBox(ctx, proj, cu, 0, 0, 0.26, 0.32, wallH + 0.12, {
      top: pal.beamTop,
      front: pal.beamFront,
      right: pal.beamRight,
    });
  }

  // Overhead crane rail high along Assembly back wall
  drawIsoBox(ctx, proj, 6.38, 0.45, 3.55, 11.4, 0.28, 0.22, {
    top: pal.hazardYellow,
    front: pal.beamFront,
    right: pal.beamRight,
    rim: pal.crateRim,
  });

  // Wall-mounted Rotary Andon Stack Beacon near QA boundary
  const bx = 17.88;
  drawIsoBox(ctx, proj, bx - 0.1, 0.32, 2.45, 0.2, 0.22, 0.96, {
    top: pal.beamTop,
    front: pal.beamFront,
    right: pal.beamRight,
  });
  const beaconMode = model.halted
    ? 'halted'
    : model.reviewTotal > 0
      ? 'hold'
      : model.activeBelt
        ? 'running'
        : 'standby';
  const pulse = 0.5 + 0.5 * Math.sin(timeSec * (beaconMode === 'halted' ? 9.5 : 3.2));
  const lamps: readonly { z: number; col: string; on: boolean }[] = [
    { z: 3.24, col: pal.error, on: beaconMode === 'halted' },
    { z: 2.95, col: pal.warning, on: beaconMode === 'hold' },
    { z: 2.66, col: pal.success, on: beaconMode === 'standby' || beaconMode === 'running' },
  ];
  for (const lamp of lamps) {
    const pos = proj.p(bx, 0.54, lamp.z);
    if (lamp.on) {
      ctx.save();
      const radius = (beaconMode === 'halted' ? 58 : 32) * proj.scale * (0.85 + 0.3 * pulse);
      const glow = ctx.createRadialGradient(pos.x, pos.y, 1, pos.x, pos.y, radius);
      glow.addColorStop(0, lamp.col + 'cc');
      glow.addColorStop(0.35, lamp.col + '44');
      glow.addColorStop(1, lamp.col + '00');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, Math.max(2.6, 4.4 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = lamp.on ? lamp.col : '#1e293b';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
};

const drawIntakeRackFrame = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  tier: 'back' | 'shelf1' | 'shelf2',
): void => {
  const u0 = 0.85;
  const u1 = 5.65;
  const v0 = 1.85;
  const v1 = 3.35;
  if (tier === 'back') {
    for (const pu of [u0, 3.2, u1 - 0.14]) {
      drawIsoBox(ctx, proj, pu, v0, 0, 0.14, 0.14, 2.95, { top: pal.beamTop, front: pal.rackSteel, right: pal.beamRight });
      drawIsoBox(ctx, proj, pu, v1 - 0.14, 0, 0.14, 0.14, 2.95, { top: pal.beamTop, front: pal.rackSteel, right: pal.beamRight });
    }
    return;
  }
  const z = tier === 'shelf1' ? 0.12 : 1.5;
  drawIsoBox(ctx, proj, u0, v0, z, u1 - u0, v1 - v0, 0.12, {
    top: pal.rackShelf,
    front: pal.rackSteel,
    right: pal.beamRight,
    rim: pal.crateRim,
  });
};

const drawWoodenPallet = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  u: number,
  v: number,
  du: number,
  dv: number,
): void => {
  drawIsoBox(ctx, proj, u, v, 0, du, dv, 0.14, {
    top: pal.palletTop,
    front: pal.palletFront,
    right: pal.palletRight,
  });
  const slatCount = Math.max(3, Math.floor(du / 0.72));
  const slatW = (du - 0.2) / slatCount - 0.08;
  for (let i = 0; i < slatCount; i += 1) {
    const su = u + 0.1 + i * (slatW + 0.08);
    drawIsoBox(ctx, proj, su, v + 0.04, 0.14, slatW, dv - 0.08, 0.08, {
      top: tintHex(pal.palletTop, 0.09),
      front: pal.palletFront,
      right: pal.palletRight,
    });
  }
};

const drawQaStagingTable = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
): void => {
  // Elevated cleanroom inspection table inside back half of glass QA chamber
  for (const lu of [18.25, 21.85]) {
    for (const lv of [1.9, 6.05]) {
      drawIsoBox(ctx, proj, lu, lv, 0, 0.18, 0.18, 0.74, {
        top: pal.beamTop,
        front: pal.beamFront,
        right: pal.beamRight,
      });
    }
  }
  drawIsoBox(ctx, proj, 18.2, 1.85, 0.74, 3.9, 4.45, 0.11, {
    top: pal.deskTop,
    front: pal.deskFront,
    right: pal.deskRight,
    rim: pal.glassStroke,
  });
};

const drawIntakeHopper = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  hasIntake: boolean,
): void => {
  drawIsoBox(ctx, proj, 1.45, 6.05, 0, 0.2, 0.2, 2.7, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, 3.15, 6.05, 0, 0.2, 0.2, 2.7, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, 1.45, 6.05, 2.5, 1.9, 2.35, 0.22, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });

  const topBL = proj.p(1.25, 7.45, 2.85);
  const topBR = proj.p(3.55, 7.45, 2.85);
  const topFR = proj.p(3.55, 9.2, 2.85);
  const topFL = proj.p(1.25, 9.2, 2.85);
  const botBL = proj.p(1.85, 7.82, 1.62);
  const botBR = proj.p(2.95, 7.82, 1.62);
  const botFR = proj.p(2.95, 8.82, 1.62);
  const botFL = proj.p(1.85, 8.82, 1.62);

  fillPoly(ctx, [botFL, botFR, topFR, topFL], pal.hopperFront);
  fillPoly(ctx, [botFR, botBR, topBR, topFR], pal.hopperRight);
  fillPoly(ctx, [topBL, topBR, topFR, topFL], pal.hopperTop);
  strokePoly(ctx, [botFL, botFR, topFR, topFL], 'rgba(255,255,255,0.16)', 0.9);
  strokePoly(ctx, [topBL, topBR, topFR, topFL], pal.crateRim, 1.1);
  fillPoly(
    ctx,
    [proj.p(1.5, 7.68, 2.85), proj.p(3.3, 7.68, 2.85), proj.p(3.3, 8.98, 2.85), proj.p(1.5, 8.98, 2.85)],
    'rgba(10, 14, 22, 0.74)',
  );

  // High-contrast stencil plate raised above waiting crates so #114 never clips FEED
  const lbl = proj.p(2.4, 8.98, 2.74);
  ctx.save();
  ctx.font = `800 ${Math.max(7, Math.round(9.2 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const pw = Math.max(30, 38 * proj.scale);
  const ph = Math.max(12, 15 * proj.scale);
  drawRoundedRect(ctx, lbl.x - pw * 0.5, lbl.y - ph * 0.5, pw, ph, 3);
  ctx.fillStyle = 'rgba(15, 23, 36, 0.86)';
  ctx.fill();
  ctx.fillStyle = hasIntake ? '#fbbf24' : '#f8fafc';
  ctx.fillText('FEED', lbl.x, lbl.y + 0.5);
  ctx.restore();
};

const drawMomongaCharacter = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  color: string,
  state: { readonly busy: boolean; readonly paused: boolean; readonly halted: boolean },
  timeSec: number,
  seed: number,
): void => {
  const animate = !state.halted && !state.paused;
  const bob = animate ? Math.sin(timeSec * (state.busy ? 7.5 : 2.6) + seed) * (state.busy ? 2.2 : 1.1) * s : 0;
  const blinkPhase = (timeSec * 0.75 + seed * 1.37) % 4.4;
  const blinking = animate && blinkPhase > 4.22;
  const typing = state.busy && animate ? Math.sin(timeSec * 15 + seed) * 2.1 * s : 0;

  ctx.save();
  ctx.translate(x, y - bob);

  // Soft floor contact shadow
  ctx.beginPath();
  ctx.ellipse(0, 23 * s + bob, 16 * s, 5.2 * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
  ctx.fill();

  // Fluffy curled tail
  const tailGrad = ctx.createRadialGradient(13 * s, 8 * s, 1 * s, 14 * s, 12 * s, 11 * s);
  tailGrad.addColorStop(0, tintHex(color, 0.25));
  tailGrad.addColorStop(1, shadeHex(color, 0.58));
  ctx.fillStyle = tailGrad;
  ctx.beginPath();
  ctx.ellipse(14 * s, 10 * s, 6.2 * s, 11 * s, 0.45, 0, Math.PI * 2);
  ctx.fill();

  // Gliding membrane wings
  ctx.fillStyle = shadeHex(color, 0.76);
  ctx.beginPath();
  ctx.ellipse(-13.5 * s, 9 * s, 6.5 * s, 10 * s, 0.35, 0, Math.PI * 2);
  ctx.ellipse(13.5 * s, 9 * s, 6.5 * s, 10 * s, -0.35, 0, Math.PI * 2);
  ctx.fill();

  // 3D plump body
  const bodyGrad = ctx.createRadialGradient(-5 * s, -4 * s, 2 * s, 0, 6 * s, 22 * s);
  bodyGrad.addColorStop(0, tintHex(color, 0.45));
  bodyGrad.addColorStop(0.55, color);
  bodyGrad.addColorStop(1, shadeHex(color, 0.58));
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.ellipse(0, 6 * s, 14.5 * s, 17 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cream belly oval
  const bellyGrad = ctx.createRadialGradient(-2 * s, 8 * s, 1 * s, 0, 12 * s, 12 * s);
  bellyGrad.addColorStop(0, '#ffffff');
  bellyGrad.addColorStop(1, '#dbe3ec');
  ctx.fillStyle = bellyGrad;
  ctx.beginPath();
  ctx.ellipse(0, 12 * s, 9.2 * s, 10 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Ears
  for (const dir of [-1, 1] as const) {
    const ex = dir * 9.8 * s;
    const ey = -9.5 * s;
    ctx.fillStyle = shadeHex(color, 0.85);
    ctx.beginPath();
    ctx.ellipse(ex, ey, 5.2 * s, 6.2 * s, dir * -0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f9b4c4';
    ctx.beginPath();
    ctx.ellipse(ex, ey + 0.5 * s, 2.8 * s, 3.6 * s, dir * -0.22, 0, Math.PI * 2);
    ctx.fill();
  }

  // Head
  const headGrad = ctx.createRadialGradient(-4 * s, -9 * s, 2 * s, 0, -2 * s, 15 * s);
  headGrad.addColorStop(0, tintHex(color, 0.52));
  headGrad.addColorStop(0.6, color);
  headGrad.addColorStop(1, shadeHex(color, 0.65));
  ctx.fillStyle = headGrad;
  ctx.beginPath();
  ctx.ellipse(0, -3 * s, 12.6 * s, 10.6 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cream face mask
  ctx.fillStyle = 'rgba(255, 250, 244, 0.9)';
  ctx.beginPath();
  ctx.ellipse(0, -0.5 * s, 9.6 * s, 6.4 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Eyes / blink
  for (const dir of [-1, 1] as const) {
    const ox = dir * 4.3 * s;
    const oy = -2.2 * s;
    if (blinking) {
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = Math.max(1.2, 1.8 * s);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ox - 2.3 * s, oy);
      ctx.lineTo(ox + 2.3 * s, oy);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(ox, oy, 2.85 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ox - 0.9 * s, oy - 1.0 * s, 1.15 * s, 0, Math.PI * 2);
      ctx.arc(ox + 0.9 * s, oy + 0.9 * s, 0.5 * s, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Blush + nose
  ctx.fillStyle = 'rgba(244, 114, 182, 0.35)';
  ctx.beginPath();
  ctx.ellipse(-7.1 * s, 0.9 * s, 2.1 * s, 1.1 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(7.1 * s, 0.9 * s, 2.1 * s, 1.1 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#be123c';
  ctx.beginPath();
  ctx.ellipse(0, 0.6 * s, 1.3 * s, 0.9 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Safety hard-hat
  const hatBase = state.paused ? '#f59e0b' : state.busy ? '#fbbf24' : '#f8fafc';
  const hatShade = state.paused ? '#b45309' : state.busy ? '#d97706' : '#cbd5e1';
  const hatGrad = ctx.createRadialGradient(-3.5 * s, -15 * s, 1.2 * s, 0, -10.5 * s, 12.5 * s);
  hatGrad.addColorStop(0, '#ffffff');
  hatGrad.addColorStop(0.28, hatBase);
  hatGrad.addColorStop(1, hatShade);
  ctx.fillStyle = hatGrad;
  ctx.beginPath();
  ctx.arc(0, -9.6 * s, 10.6 * s, Math.PI, 0, false);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = shadeHex(hatBase, 0.88);
  ctx.fillRect(-1.8 * s, -19.5 * s, 3.6 * s, 9.8 * s);
  ctx.fillStyle = hatShade;
  ctx.beginPath();
  ctx.ellipse(0, -9.5 * s, 12.4 * s, 2.6 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Animated paws
  ctx.fillStyle = tintHex(color, 0.2);
  ctx.beginPath();
  ctx.ellipse(-6.8 * s, 10.5 * s + typing, 3.4 * s, 2.8 * s, -0.25, 0, Math.PI * 2);
  ctx.ellipse(6.8 * s, 10.5 * s - typing, 3.4 * s, 2.8 * s, 0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawSingleBay = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  bay: IsoBayModel,
  idx: number,
  halted: boolean,
  hitTargets: IsoHitTarget[],
  isHover: boolean,
  timeSec: number,
): void => {
  const halfSpan = bay.compact ? 0.62 : 0.96;
  const u0 = bay.u - halfSpan;
  const padV0 = bay.v - 1.15;
  const padV1 = bay.v + 1.15;

  // Floor bay pad ring
  const padPts = [proj.p(u0 - 0.1, padV0, 0.01), proj.p(bay.u + halfSpan + 0.1, padV0, 0.01), proj.p(bay.u + halfSpan + 0.1, padV1, 0.01), proj.p(u0 - 0.1, padV1, 0.01)];
  if (bay.selected || isHover || (bay.busy && !halted)) {
    fillPoly(ctx, padPts, bay.selected || isHover ? `${pal.accent}24` : `${bay.color}18`);
    strokePoly(ctx, padPts, bay.selected || isHover ? pal.accent : bay.color, Math.max(1.2, (bay.selected ? 2.4 : 1.4) * proj.scale));
  }

  // Workbench desk
  const deskW = bay.compact ? 0.72 : 0.98;
  const deskU0 = bay.u - (bay.compact ? 0.68 : 0.98);
  const deskV0 = bay.v - 0.62;
  drawIsoBox(ctx, proj, deskU0 + 0.04, deskV0 + 0.08, 0, 0.22, 0.64, 0.72, { top: pal.deskDark, front: pal.deskRight, right: pal.deskDark });
  drawIsoBox(ctx, proj, deskU0 + deskW - 0.26, deskV0 + 0.08, 0, 0.22, 0.64, 0.72, { top: pal.deskDark, front: pal.deskFront, right: pal.deskRight });
  drawIsoBox(ctx, proj, deskU0, deskV0, 0.72, deskW, 0.82, 0.12, { top: pal.deskTop, front: pal.deskFront, right: pal.deskRight, rim: pal.crateRim });

  // Monitors
  const screenActive = bay.busy && !bay.paused && !halted;
  const monOffsets = bay.compact ? [0.12] : [0.06, 0.52];
  const monW = bay.compact ? 0.48 : 0.4;
  for (const mOff of monOffsets) {
    drawIsoBox(ctx, proj, deskU0 + mOff, deskV0 + 0.18, 0.84, monW, 0.09, 0.44, {
      top: pal.monitorFrame,
      front: pal.monitorFrame,
      right: shadeHex(pal.monitorFrame, 0.72),
    });
    const sPts = [
      proj.p(deskU0 + mOff + 0.03, deskV0 + 0.28, 0.88),
      proj.p(deskU0 + mOff + monW - 0.03, deskV0 + 0.28, 0.88),
      proj.p(deskU0 + mOff + monW - 0.03, deskV0 + 0.28, 1.24),
      proj.p(deskU0 + mOff + 0.03, deskV0 + 0.28, 1.24),
    ];
    fillPoly(ctx, sPts, bay.paused ? pal.warning + '55' : screenActive ? pal.monitorScreenOn : pal.monitorScreenOff);
    if (screenActive) {
      const scroll = (timeSec * 0.5 + idx) % 1;
      for (let line = 0; line < 3; line += 1) {
        const lz = 0.96 + ((line * 0.1 + scroll * 0.1) % 0.22);
        const la = proj.p(deskU0 + mOff + 0.07, deskV0 + 0.29, lz);
        const lb = proj.p(deskU0 + mOff + monW - (line === 1 ? 0.11 : 0.07), deskV0 + 0.29, lz);
        ctx.beginPath();
        ctx.moveTo(la.x, la.y);
        ctx.lineTo(lb.x, lb.y);
        ctx.strokeStyle = pal.monitorLine;
        ctx.lineWidth = Math.max(0.7, 1.1 * proj.scale);
        ctx.stroke();
      }
    }
  }

  // Idle desk coffee mug
  if (!bay.busy && !bay.compact) {
    const mug = proj.p(deskU0 + 0.84, deskV0 + 0.62, 0.9);
    ctx.save();
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 0.8;
    ctx.fillRect(mug.x - 2.4 * proj.scale, mug.y - 3 * proj.scale, 4.8 * proj.scale, 5.2 * proj.scale);
    ctx.strokeRect(mug.x - 2.4 * proj.scale, mug.y - 3 * proj.scale, 4.8 * proj.scale, 5.2 * proj.scale);
    ctx.restore();
  }

  // Momonga character standing unobstructed beside console
  const charScale = proj.scale * (bay.compact ? 0.88 : 1.12);
  const workerPos = proj.p(bay.u + (bay.compact ? 0.34 : 0.44), bay.v + 0.05, 0.58);
  drawMomongaCharacter(
    ctx,
    workerPos.x,
    workerPos.y,
    charScale,
    bay.color,
    { busy: bay.busy, paused: bay.paused, halted },
    timeSec,
    idx * 1.7 + 0.4,
  );

  // Floating nameplate pill: above back-row bays, cleanly BELOW front-row Momongas (zero conveyor overlap!)
  const isFront = bay.row === 'front';
  const plateAnchor = isFront
    ? proj.p(bay.u + 0.16, bay.v + 1.08, 0.0)
    : proj.p(bay.u + 0.04, bay.v - 0.38, bay.compact ? 2.15 : 2.28);
  const pillW = Math.max(66, Math.round((bay.compact ? 84 : 104) * proj.scale));
  const pillH = Math.max(22, Math.round((bay.compact ? 26 : 30) * proj.scale));
  const px = Math.round(plateAnchor.x - pillW * 0.5);
  const py = Math.round(isFront ? plateAnchor.y + 4 : plateAnchor.y - pillH);

  ctx.save();
  drawRoundedRect(ctx, px, py, pillW, pillH, Math.max(5, 7 * proj.scale));
  ctx.fillStyle = pal.badgeBg;
  ctx.fill();
  ctx.strokeStyle = bay.selected || isHover ? pal.accent : bay.busy ? bay.color : pal.badgeBorder;
  ctx.lineWidth = bay.selected || isHover ? 1.8 : 1.1;
  ctx.stroke();

  const ledCol = bay.paused ? pal.warning : bay.busy ? pal.accent : pal.success;
  const dotR = Math.max(2.4, 3.0 * proj.scale);
  ctx.beginPath();
  ctx.arc(px + 8 * proj.scale, py + pillH * 0.34, dotR, 0, Math.PI * 2);
  ctx.fillStyle = ledCol;
  ctx.fill();

  const maxChars = bay.compact ? 8 : 10;
  const nameShort = bay.botName.length > maxChars ? `${bay.botName.slice(0, maxChars - 1)}…` : bay.botName;
  ctx.font = `700 ${Math.max(8, Math.round((bay.compact ? 8.6 : 9.8) * proj.scale))}px -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(nameShort, px + 14.5 * proj.scale, py + pillH * 0.35);

  const statusLine = bay.paused
    ? 'PAUSED'
    : bay.activeItemNumber !== undefined
      ? `#${bay.activeItemNumber} · ${bay.progressPct}%`
      : bay.busy
        ? 'WORKING'
        : 'READY';
  ctx.font = `700 ${Math.max(7, Math.round((bay.compact ? 7.4 : 8.2) * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.fillStyle = bay.paused ? pal.warning : bay.busy ? pal.accent : pal.textMuted;
  ctx.fillText(statusLine, px + 7.5 * proj.scale, py + pillH * 0.7);

  if (bay.busy) {
    const bw = pillW - 14 * proj.scale;
    const bh = Math.max(2, 2.4 * proj.scale);
    const bx0 = px + 7 * proj.scale;
    const by0 = py + pillH - bh - 2;
    ctx.fillStyle = 'rgba(148,163,184,0.24)';
    ctx.fillRect(bx0, by0, bw, bh);
    ctx.fillStyle = bay.color;
    ctx.fillRect(bx0, by0, Math.max(4, bw * (bay.progressPct / 100)), bh);
  }
  ctx.restore();

  const deskFL = proj.p(deskU0, bay.v + 0.8, 0);
  const deskFR = proj.p(bay.u + halfSpan, bay.v + 0.8, 0);
  const hitTop = Math.min(py, workerPos.y - 22 * proj.scale) - 2;
  const hitBot = Math.max(py + pillH, deskFL.y, workerPos.y + 24 * proj.scale) + 4;
  hitTargets.push({
    kind: 'bay',
    id: bay.botId,
    label: `${bay.botName} (${statusLine})`,
    x: Math.min(px, deskFL.x) - 4,
    y: hitTop,
    w: Math.max(px + pillW, deskFR.x) - Math.min(px, deskFL.x) + 8,
    h: hitBot - hitTop,
  });
};

const drawRoboticArm = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  bay: IsoBayModel,
  idx: number,
  halted: boolean,
  timeSec: number,
): void => {
  const isBack = bay.row === 'back';
  const baseU = bay.u - (bay.compact ? 0.25 : 0.42);
  const baseV = isBack ? 5.15 : 10.05;
  const active = bay.busy && !bay.paused && !halted;

  drawIsoBox(ctx, proj, baseU - 0.22, baseV - 0.2, 0, 0.44, 0.4, 0.26, {
    top: pal.beamTop,
    front: pal.beamFront,
    right: pal.beamRight,
    rim: pal.crateRim,
  });
  drawIsoBox(ctx, proj, baseU - 0.14, baseV - 0.12, 0.26, 0.28, 0.24, 0.34, {
    top: tintHex(bay.color, 0.25),
    front: bay.color,
    right: shadeHex(bay.color, 0.68),
  });

  const sway = active ? Math.sin(timeSec * 4.8 + idx * 1.9) * 0.16 : 0;
  const shoulder = proj.p(baseU, baseV, 0.58);
  const elbow = active
    ? proj.p(baseU + 0.16 + sway * 0.5, isBack ? baseV + 0.95 : baseV - 0.45, 2.08 + Math.sin(timeSec * 6.5 + idx) * 0.08)
    : proj.p(baseU - 0.06, baseV + (isBack ? 0.15 : -0.15), 1.48);
  const tip = active
    ? proj.p(bay.u + sway * 0.4, BELT_V_START + 0.9, 1.88 + Math.sin(timeSec * 7.8 + idx) * 0.06)
    : proj.p(baseU + 0.12, baseV + (isBack ? 0.35 : -0.35), 1.12);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.6)';
  ctx.lineWidth = Math.max(4.5, 7.6 * proj.scale);
  ctx.beginPath();
  ctx.moveTo(shoulder.x, shoulder.y);
  ctx.lineTo(elbow.x, elbow.y);
  ctx.lineTo(tip.x, tip.y);
  ctx.stroke();

  ctx.strokeStyle = bay.busy ? bay.color : pal.beamTop;
  ctx.lineWidth = Math.max(2.6, 4.5 * proj.scale);
  ctx.stroke();

  for (const pt of [shoulder, elbow]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, Math.max(2.2, 3.5 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = pal.hazardYellow;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
    ctx.lineWidth = 0.85;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(tip.x, tip.y, Math.max(2, 2.8 * proj.scale), 0, Math.PI * 2);
  ctx.fillStyle = active ? '#fef08a' : pal.beamRight;
  ctx.fill();

  if (active) {
    const sparkGlow = ctx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, Math.max(12, 22 * proj.scale));
    sparkGlow.addColorStop(0, 'rgba(255, 251, 204, 0.95)');
    sparkGlow.addColorStop(0.35, 'rgba(56, 189, 248, 0.58)');
    sparkGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = sparkGlow;
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, Math.max(12, 22 * proj.scale), 0, Math.PI * 2);
    ctx.fill();

    for (let s = 0; s < 6; s += 1) {
      const life = (timeSec * 2.8 + s * 0.19 + idx * 0.31) % 1;
      const angle = s * 1.13 + idx * 0.7 + life * 0.4;
      const dist = (4 + life * 16) * proj.scale;
      const sx = tip.x + Math.cos(angle) * dist;
      const sy = tip.y + Math.sin(angle) * dist * 0.75 + life * life * 8 * proj.scale;
      ctx.fillStyle = s % 2 === 0 ? '#fef08a' : '#7dd3fc';
      ctx.globalAlpha = 1 - life;
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(1.2, 1.9 * proj.scale * (1 - life * 0.5)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
};

const drawConveyorBelt = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  beltOffset: number,
): void => {
  for (let lu = 1.6; lu <= 26.2; lu += 3.5) {
    for (const lv of [BELT_V_START + 0.08, BELT_V_END - 0.24]) {
      drawIsoBox(ctx, proj, lu, lv, 0, 0.22, 0.2, 0.62, {
        top: pal.beltFrameTop,
        front: pal.beltLeg,
        right: pal.beamRight,
      });
    }
  }

  drawIsoBox(ctx, proj, BELT_U_START, BELT_V_START, 0.54, BELT_U_END - BELT_U_START, BELT_V_END - BELT_V_START, 0.34, {
    top: pal.beltFrameTop,
    front: pal.beltFrameFront,
    right: pal.beltFrameRight,
    rim: pal.crateRim,
  });

  const beltPts = [
    proj.p(BELT_U_START + 0.08, BELT_V_START + 0.16, 0.89),
    proj.p(BELT_U_END - 0.08, BELT_V_START + 0.16, 0.89),
    proj.p(BELT_U_END - 0.08, BELT_V_END - 0.16, 0.89),
    proj.p(BELT_U_START + 0.08, BELT_V_END - 0.16, 0.89),
  ];
  fillPoly(ctx, beltPts, pal.beltTop);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(beltPts[0]!.x, beltPts[0]!.y);
  for (let i = 1; i < beltPts.length; i += 1) ctx.lineTo(beltPts[i]!.x, beltPts[i]!.y);
  ctx.closePath();
  ctx.clip();
  const step = 1.05;
  const shift = ((beltOffset % step) + step) % step;
  ctx.strokeStyle = model.halted ? pal.warning + '44' : pal.beltChevron;
  ctx.lineWidth = Math.max(1.2, 2.2 * proj.scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const midV = (BELT_V_START + BELT_V_END) * 0.5;
  for (let cu = BELT_U_START - step + shift; cu < BELT_U_END + step; cu += step) {
    const a = proj.p(cu - 0.22, BELT_V_START + 0.28, 0.9);
    const b = proj.p(cu + 0.18, midV, 0.9);
    const c = proj.p(cu - 0.22, BELT_V_END - 0.28, 0.9);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.stroke();
  }
  ctx.restore();

  if (model.halted) {
    for (let su = BELT_U_START; su < BELT_U_END - 0.4; su += 0.9) {
      fillPoly(
        ctx,
        [proj.p(su, BELT_V_END + 0.01, 0.62), proj.p(su + 0.44, BELT_V_END + 0.01, 0.62), proj.p(su + 0.44, BELT_V_END + 0.01, 0.82), proj.p(su, BELT_V_END + 0.01, 0.82)],
        pal.hazardYellow,
      );
    }
  }

  for (let ru = BELT_U_START + 0.45; ru < BELT_U_END - 0.3; ru += 1.05) {
    const rPos = proj.p(ru, BELT_V_END + 0.02, 0.71);
    ctx.beginPath();
    ctx.arc(rPos.x, rPos.y, Math.max(2.0, 3.4 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = pal.rollerFill;
    ctx.fill();
    ctx.strokeStyle = pal.rollerRim;
    ctx.lineWidth = Math.max(0.75, 1.05 * proj.scale);
    ctx.stroke();
  }

  drawIsoBox(ctx, proj, BELT_U_END - 0.02, BELT_V_START + 0.36, 0.32, 0.56, 1.08, 0.56, {
    top: pal.motorTop,
    front: pal.motorFront,
    right: pal.motorRight,
    rim: pal.crateRim,
  });
};

const drawIsoCrate = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  crate: IsoCrateModel,
  u: number,
  v: number,
  z: number,
  searchActive: boolean,
  isHover: boolean,
  timeSec: number,
): CrateOverlayAnchor => {
  const hoverLift = isHover ? 0.16 : crate.selected ? 0.1 : 0;
  const cz = z + hoverLift;
  const dimmed = searchActive && !crate.matched && !crate.selected;

  ctx.save();
  if (dimmed) ctx.globalAlpha = 0.24;

  // Support table for parallel spur active crates
  if (crate.zone === 'spur') {
    drawIsoBox(ctx, proj, u + 0.05, v + 0.08, 0, CRATE_DU - 0.1, CRATE_DV - 0.16, Math.max(0.1, z), {
      top: pal.beltFrameTop,
      front: pal.beltLeg,
      right: pal.beamRight,
    });
  }

  // Contact shadow
  fillPoly(
    ctx,
    [
      proj.p(u - 0.04, v + 0.06, z - 0.01),
      proj.p(u + CRATE_DU + 0.1, v + 0.06, z - 0.01),
      proj.p(u + CRATE_DU + 0.1, v + CRATE_DV + 0.08, z - 0.01),
      proj.p(u - 0.04, v + CRATE_DV + 0.08, z - 0.01),
    ],
    pal.contactShadow,
  );

  // Selection / hover / search match halo
  if (crate.selected || isHover || (searchActive && crate.matched)) {
    strokePoly(
      ctx,
      [
        proj.p(u - 0.1, v - 0.08, z + 0.01),
        proj.p(u + CRATE_DU + 0.1, v - 0.08, z + 0.01),
        proj.p(u + CRATE_DU + 0.1, v + CRATE_DV + 0.08, z + 0.01),
        proj.p(u - 0.1, v + CRATE_DV + 0.08, z + 0.01),
      ],
      crate.selected ? pal.accent : isHover ? '#ffffff' : pal.warning,
      Math.max(1.8, 2.5 * proj.scale),
    );
  }

  const isImprove = crate.lane === 'improve';
  drawIsoBox(ctx, proj, u, v, cz, CRATE_DU, CRATE_DV, CRATE_DZ, {
    top: isImprove ? pal.crateImproveTop : pal.crateBuildTop,
    front: isImprove ? pal.crateImproveFront : pal.crateBuildFront,
    right: isImprove ? pal.crateImproveRight : pal.crateBuildRight,
    stroke: crate.selected ? pal.accent : 'rgba(15, 23, 42, 0.25)',
    rim: pal.crateRim,
  });

  // Packing tape stripe
  fillPoly(
    ctx,
    [
      proj.p(u + CRATE_DU * 0.36, v, cz + CRATE_DZ + 0.005),
      proj.p(u + CRATE_DU * 0.64, v, cz + CRATE_DZ + 0.005),
      proj.p(u + CRATE_DU * 0.64, v + CRATE_DV, cz + CRATE_DZ + 0.005),
      proj.p(u + CRATE_DU * 0.36, v + CRATE_DV, cz + CRATE_DZ + 0.005),
    ],
    'rgba(255, 255, 255, 0.28)',
  );

  // Stencil #number on front face
  const fCenter = proj.p(u + CRATE_DU * 0.5, v + CRATE_DV, cz + CRATE_DZ * 0.52);
  ctx.font = `900 ${Math.max(8, Math.round(10.2 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = pal.crateText;
  ctx.fillText(`#${crate.number}`, fCenter.x, fCenter.y);

  // Top seal on live & review crates
  if (crate.stage === 'live' || crate.stage === 'review') {
    const badge = proj.p(u + CRATE_DU * 0.5, v + CRATE_DV * 0.5, cz + CRATE_DZ + 0.02);
    const col = crate.stage === 'live'
      ? pal.success
      : crate.hasConflict
        ? pal.warning
        : crate.passed
          ? pal.success
          : pal.error;
    ctx.beginPath();
    ctx.arc(badge.x, badge.y, Math.max(4.5, 6.2 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.1, 1.6 * proj.scale);
    if (crate.stage === 'live' || (crate.passed && !crate.hasConflict)) {
      ctx.beginPath();
      ctx.moveTo(badge.x - 2.5 * proj.scale, badge.y);
      ctx.lineTo(badge.x - 0.5 * proj.scale, badge.y + 2.1 * proj.scale);
      ctx.lineTo(badge.x + 2.9 * proj.scale, badge.y - 2.0 * proj.scale);
      ctx.stroke();
    } else if (crate.hasConflict) {
      ctx.fillStyle = '#0f172a';
      ctx.font = `900 ${Math.max(7, Math.round(8.5 * proj.scale))}px sans-serif`;
      ctx.fillText('!', badge.x, badge.y + 0.5);
    } else {
      ctx.beginPath();
      ctx.moveTo(badge.x - 2.2 * proj.scale, badge.y - 2.2 * proj.scale);
      ctx.lineTo(badge.x + 2.2 * proj.scale, badge.y + 2.2 * proj.scale);
      ctx.moveTo(badge.x + 2.2 * proj.scale, badge.y - 2.2 * proj.scale);
      ctx.lineTo(badge.x - 2.2 * proj.scale, badge.y + 2.2 * proj.scale);
      ctx.stroke();
    }
  }

  // Corner status beacon LED
  const ledCol = ledColorFor(crate.ledKind, pal);
  const ledPos = proj.p(u + CRATE_DU - 0.14, v + CRATE_DV - 0.18, cz + CRATE_DZ + 0.02);
  const ledPulse = 0.6 + 0.4 * Math.sin(timeSec * 5 + crate.number);
  ctx.beginPath();
  ctx.arc(ledPos.x, ledPos.y, Math.max(2.5, 3.2 * proj.scale), 0, Math.PI * 2);
  ctx.fillStyle = ledCol;
  ctx.globalAlpha = dimmed ? 0.24 : crate.stage === 'working' ? 0.75 + 0.25 * ledPulse : 1;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.lineWidth = 0.7;
  ctx.stroke();

  ctx.restore();

  const pTL = proj.p(u, v, z + CRATE_DZ);
  const pBR = proj.p(u + CRATE_DU, v + CRATE_DV, z);
  const pBL = proj.p(u, v + CRATE_DV, z);
  const pTR = proj.p(u + CRATE_DU, v, z + CRATE_DZ);
  const minX = Math.min(pTL.x, pBL.x) - 2;
  const maxX = Math.max(pBR.x, pTR.x) + 2;
  const minY = Math.min(pTL.y, pTR.y) - 2;
  const maxY = Math.max(pBR.y, pBL.y) + 2;

  return {
    itemId: crate.itemId,
    item: crate.item,
    stage: crate.stage,
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
    matched: crate.matched,
    selected: crate.selected,
  };
};

const drawQaChamberBack = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
): void => {
  drawIsoBox(ctx, proj, QA_U0, QA_V0, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U1 - 0.16, QA_V0, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  fillPoly(
    ctx,
    [proj.p(QA_U0 + 0.16, QA_V0 + 0.08, 0.12), proj.p(QA_U1 - 0.16, QA_V0 + 0.08, 0.12), proj.p(QA_U1 - 0.16, QA_V0 + 0.08, QA_Z_TOP - 0.14), proj.p(QA_U0 + 0.16, QA_V0 + 0.08, QA_Z_TOP - 0.14)],
    pal.glassFill,
  );
};

const drawQaChamberFrontAndGate = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  gateAngleRad: number,
  timeSec: number,
): void => {
  const gateColor = model.halted
    ? pal.error
    : model.gateOpen
      ? pal.success
      : model.eligibleReviewCount > 0
        ? pal.warning
        : pal.error;

  // Sweeping laser scan plane over conveyor inside QA booth
  if (model.reviewTotal > 0 && !model.halted) {
    const scanFrac = 0.5 + 0.5 * Math.sin(timeSec * 3.1);
    const su = QA_U0 + 0.35 + scanFrac * (QA_U1 - QA_U0 - 0.7);
    const beamPts = [proj.p(su, BELT_V_START, QA_Z_TOP - 0.2), proj.p(su, BELT_V_END, QA_Z_TOP - 0.2), proj.p(su, BELT_V_END, BELT_Z_TOP), proj.p(su, BELT_V_START, BELT_Z_TOP)];
    ctx.save();
    fillPoly(ctx, beamPts, gateColor + '32');
    ctx.beginPath();
    const la = proj.p(su, BELT_V_START, BELT_Z_TOP);
    const lb = proj.p(su, BELT_V_END, BELT_Z_TOP);
    ctx.moveTo(la.x, la.y);
    ctx.lineTo(lb.x, lb.y);
    ctx.strokeStyle = gateColor;
    ctx.lineWidth = Math.max(1.5, 2.2 * proj.scale);
    ctx.stroke();
    ctx.restore();
  }

  // Front glass panel (over conveyor section so staging table behind stays crystal clear)
  const frontGlass = [
    proj.p(QA_U0 + 0.16, QA_V1 - 0.04, 0.96),
    proj.p(QA_U1 - 0.16, QA_V1 - 0.04, 0.96),
    proj.p(QA_U1 - 0.16, QA_V1 - 0.04, QA_Z_TOP - 0.16),
    proj.p(QA_U0 + 0.16, QA_V1 - 0.04, QA_Z_TOP - 0.16),
  ];
  fillPoly(ctx, frontGlass, pal.glassFill);
  fillPoly(
    ctx,
    [
      proj.p(QA_U0 + 0.65, QA_V1 - 0.03, QA_Z_TOP - 0.16),
      proj.p(QA_U0 + 1.35, QA_V1 - 0.03, QA_Z_TOP - 0.16),
      proj.p(QA_U0 + 0.78, QA_V1 - 0.03, 0.96),
      proj.p(QA_U0 + 0.35, QA_V1 - 0.03, 0.96),
    ],
    pal.glassGlare,
  );
  strokePoly(ctx, frontGlass, pal.glassStroke, Math.max(0.9, 1.3 * proj.scale));

  // Front frame corner posts + top perimeter rail
  drawIsoBox(ctx, proj, QA_U0, QA_V1 - 0.16, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U1 - 0.16, QA_V1 - 0.16, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U0 - 0.05, QA_V0, QA_Z_TOP - 0.14, 0.16, QA_V1 - QA_V0, 0.18, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U1 - 0.11, QA_V0, QA_Z_TOP - 0.14, 0.16, QA_V1 - QA_V0, 0.18, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U0 - 0.05, QA_V1 - 0.16, QA_Z_TOP - 0.14, QA_U1 - QA_U0 + 0.1, 0.2, 0.2, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight, rim: pal.crateRim });

  // Glowing status strip on front header beam
  fillPoly(
    ctx,
    [
      proj.p(QA_U0 + 0.26, QA_V1 + 0.05, QA_Z_TOP - 0.09),
      proj.p(QA_U1 - 0.26, QA_V1 + 0.05, QA_Z_TOP - 0.09),
      proj.p(QA_U1 - 0.26, QA_V1 + 0.05, QA_Z_TOP + 0.03),
      proj.p(QA_U0 + 0.26, QA_V1 + 0.05, QA_Z_TOP + 0.03),
    ],
    gateColor,
  );

  // Hydraulic Physical Lifting Barrier Gate
  const pivotU = 22.52;
  const pivotV = 7.12;
  drawIsoBox(ctx, proj, pivotU - 0.16, pivotV - 0.18, 0, 0.34, 0.34, 1.5, {
    top: pal.hazardYellow,
    front: pal.hazardDark,
    right: '#0f172a',
    rim: pal.crateRim,
  });
  const pivotPt = proj.p(pivotU, pivotV + 0.16, 1.4);
  const boomLen = 2.42;
  const dvEnd = Math.cos(gateAngleRad) * boomLen;
  const dzEnd = -Math.sin(gateAngleRad) * boomLen;
  const tipPt = proj.p(pivotU, pivotV + 0.16 + dvEnd, 1.4 + dzEnd);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.lineWidth = Math.max(6, 9.5 * proj.scale);
  ctx.beginPath();
  ctx.moveTo(pivotPt.x, pivotPt.y);
  ctx.lineTo(tipPt.x, tipPt.y);
  ctx.stroke();

  const stripes = 6;
  for (let i = 0; i < stripes; i += 1) {
    const t0 = i / stripes;
    const t1 = (i + 1) / stripes;
    ctx.beginPath();
    ctx.moveTo(pivotPt.x + (tipPt.x - pivotPt.x) * t0, pivotPt.y + (tipPt.y - pivotPt.y) * t0);
    ctx.lineTo(pivotPt.x + (tipPt.x - pivotPt.x) * t1, pivotPt.y + (tipPt.y - pivotPt.y) * t1);
    ctx.strokeStyle = i % 2 === 0 ? pal.hazardYellow : pal.hazardDark;
    ctx.lineWidth = Math.max(4, 6.4 * proj.scale);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(pivotPt.x, pivotPt.y, Math.max(3, 4.4 * proj.scale), 0, Math.PI * 2);
  ctx.fillStyle = gateColor;
  ctx.fill();
  ctx.restore();
};

const drawOverflowTag = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  u: number,
  v: number,
  extra: number,
): void => {
  if (extra <= 0) return;
  const pos = proj.p(u, v, 2.35);
  ctx.save();
  const w = Math.max(30, 38 * proj.scale);
  const h = Math.max(17, 20 * proj.scale);
  drawRoundedRect(ctx, pos.x - w * 0.5, pos.y - h * 0.5, w, h, h * 0.5);
  ctx.fillStyle = pal.badgeBg;
  ctx.fill();
  ctx.strokeStyle = pal.badgeBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = `800 ${Math.max(8, Math.round(9.5 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`+${extra}`, pos.x, pos.y + 0.5);
  ctx.restore();
};

const drawHudAndHaltedBanner = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  timeSec: number,
): void => {
  if (model.halted) {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 8);
    ctx.save();
    ctx.strokeStyle = pal.error;
    ctx.globalAlpha = 0.25 + 0.3 * pulse;
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, proj.width - 6, proj.height - 6);
    ctx.restore();

    const bx = proj.width * 0.5;
    const by = 28;
    const bw = 210;
    const bh = 30;
    ctx.save();
    drawRoundedRect(ctx, bx - bw * 0.5, by - bh * 0.5, bw, bh, 8);
    ctx.fillStyle = 'rgba(15, 23, 36, 0.94)';
    ctx.fill();
    ctx.strokeStyle = pal.warning;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = '800 12px "SF Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.warning;
    ctx.fillText('⚠  LINE HALTED', bx, by + 0.5);
    ctx.restore();
  }

  // Bottom HUD strip
  ctx.save();
  ctx.font = '700 10.5px "SF Mono", Menlo, monospace';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = model.halted ? pal.warning : pal.hudMuted;
  ctx.textAlign = 'left';
  ctx.fillText(
    model.halted
      ? 'CONVEYOR STOPPED · CLICK RESUME LINE TO FEED'
      : model.searchActive
        ? `MATCHED ${model.matchCount} TICKET(S) · DRAG TO PAN · SCROLL TO ZOOM`
        : 'CLICK CRATE TO INSPECT · CLICK OPERATOR TO FILTER · DRAG TO PAN · SCROLL TO ZOOM',
    14,
    proj.height - 10,
  );
  ctx.textAlign = 'right';
  ctx.fillStyle = model.gateOpen ? pal.success : model.eligibleReviewCount > 0 ? pal.warning : pal.error;
  ctx.fillText(
    model.gateOpen ? 'QA GATE: OPEN' : `QA GATE: ${model.eligibleReviewCount}/${model.reviewTotal} READY`,
    proj.width - 154,
    proj.height - 10,
  );
  ctx.restore();
};

// ---------------- Persistent Canvas Renderer with Pan/Zoom & Live DOM Anchors ----------------

const detectDarkTheme = (): boolean => {
  if (typeof document === 'undefined') return true;
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'light') return false;
  if (attr === 'dark') return true;
  return !window.matchMedia?.('(prefers-color-scheme: light)').matches;
};

export const createFactoryFloorRenderer = (
  canvas: HTMLCanvasElement,
  callbacks: FactoryFloorCallbacks,
): FactoryFloorRenderer => {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      update: () => {},
      setHoveredItemId: () => {},
      zoomIn: () => {},
      zoomOut: () => {},
      resetCamera: () => {},
      getCamera: () => DEFAULT_ISO_CAMERA,
      destroy: () => {},
    };
  }

  let destroyed = false;
  let rafId: number | undefined;
  let lastTs = performance.now();
  let timeSec = 0;
  let beltOffset = 0;
  let gateAngleRad = -1.24;
  let currentModel: IsoSceneModel | undefined;
  let bayHits: IsoHitTarget[] = [];
  let hoveredBayId: string | undefined;
  let hoveredItemId: string | undefined;
  let camera: IsoCamera = { ...DEFAULT_ISO_CAMERA };
  let dragState: { pointerId: number; startX: number; startY: number; origPanX: number; origPanY: number; moved: boolean } | undefined;
  const cratePositions = new Map<string, { u: number; v: number; z: number }>();

  const prefersReduced =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const resizeCanvas = (): { w: number; h: number } => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || canvas.clientWidth || 1200));
    const h = Math.max(240, Math.round(rect.height || canvas.clientHeight || 560));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  };

  const clampPan = (cam: IsoCamera): IsoCamera => {
    const maxPan = 720 * cam.zoom;
    return {
      zoom: Math.max(MIN_ISO_ZOOM, Math.min(MAX_ISO_ZOOM, cam.zoom)),
      panX: Math.max(-maxPan, Math.min(maxPan, cam.panX)),
      panY: Math.max(-maxPan * 0.65, Math.min(maxPan * 0.65, cam.panY)),
    };
  };

  const zoomAt = (factor: number, cx?: number, cy?: number): void => {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 1200;
    const h = rect.height || 560;
    const nextZoom = Math.max(MIN_ISO_ZOOM, Math.min(MAX_ISO_ZOOM, camera.zoom * factor));
    const ratio = nextZoom / camera.zoom;
    const dx = cx !== undefined ? cx - w * 0.5 : 0;
    const dy = cy !== undefined ? cy - h * 0.5 : 0;
    camera = clampPan({
      zoom: nextZoom,
      panX: (camera.panX - dx) * ratio + dx,
      panY: (camera.panY - dy) * ratio + dy,
    });
    renderFrame(0);
  };

  const renderFrame = (dt: number): void => {
    if (destroyed || !currentModel) return;
    const { w, h } = resizeCanvas();
    const pal = selectIsoThemePalette(detectDarkTheme());
    const proj = createIsoProjector(w, h, camera);

    if (!prefersReduced) {
      timeSec += dt;
      if (currentModel.activeBelt) beltOffset += dt * 1.15;
    }

    const targetGateAngle = currentModel.gateOpen ? -1.24 : 0;
    const gateLerp = prefersReduced ? 1 : Math.min(1, dt * 8);
    gateAngleRad += (targetGateAngle - gateAngleRad) * gateLerp;

    const activeIds = new Set<string>();
    const posLerp = prefersReduced ? 1 : Math.min(1, dt * 7);
    for (const c of currentModel.crates) {
      activeIds.add(c.itemId);
      const prev = cratePositions.get(c.itemId);
      if (!prev) {
        cratePositions.set(c.itemId, { u: c.u, v: c.v, z: c.z });
      } else {
        prev.u += (c.u - prev.u) * posLerp;
        prev.v += (c.v - prev.v) * posLerp;
        prev.z += (c.z - prev.z) * posLerp;
      }
    }
    for (const id of cratePositions.keys()) {
      if (!activeIds.has(id)) cratePositions.delete(id);
    }

    // Radial architectural backdrop
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    bg.addColorStop(0, pal.backdropInner);
    bg.addColorStop(1, pal.backdropOuter);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const nextBayHits: IsoHitTarget[] = [];
    const anchors: CrateOverlayAnchor[] = [];

    drawFloorSlabAndZones(ctx, proj, pal, currentModel);
    drawWallsAndFixtures(ctx, proj, pal, currentModel, timeSec);

    // Back storage & staging furniture
    drawIntakeRackFrame(ctx, proj, pal, 'back');
    drawIntakeRackFrame(ctx, proj, pal, 'shelf1');
    drawQaStagingTable(ctx, proj, pal);
    drawWoodenPallet(ctx, proj, pal, 23.15, 1.85, 4.05, 4.5);

    // Back-row Momonga bays
    const backBays = currentModel.bays.filter((b) => b.row === 'back');
    backBays.forEach((bay, idx) => drawSingleBay(ctx, proj, pal, bay, idx, currentModel!.halted, nextBayHits, hoveredBayId === bay.botId, timeSec));

    // Back-half rack & table & pallet crates (lower tier first, then upper tier)
    const renderCrates = (list: readonly IsoCrateModel[]): void => {
      const sorted = [...list].sort((a, b) => {
        const pa = cratePositions.get(a.itemId) ?? a;
        const pb = cratePositions.get(b.itemId) ?? b;
        if (Math.abs(pa.z - pb.z) > 0.4) return pa.z - pb.z;
        if (Math.abs(pa.v - pb.v) > 0.25) return pa.v - pb.v;
        return pa.u - pb.u;
      });
      for (const c of sorted) {
        const pos = cratePositions.get(c.itemId) ?? { u: c.u, v: c.v, z: c.z };
        anchors.push(drawIsoCrate(ctx, proj, pal, c, pos.u, pos.v, pos.z, currentModel!.searchActive, hoveredItemId === c.itemId, timeSec));
      }
    };

    const backIntakeLower = currentModel.crates.filter((c) => c.stage === 'intake' && c.zone === 'rack' && c.z < 1.0);
    const backIntakeUpper = currentModel.crates.filter((c) => c.stage === 'intake' && c.zone === 'rack' && c.z >= 1.0);
    renderCrates(backIntakeLower);
    drawIntakeRackFrame(ctx, proj, pal, 'shelf2');
    renderCrates(backIntakeUpper);

    // Back QA staging crates + back Dispatch pallet crates + back parallel spurs
    drawQaChamberBack(ctx, proj, pal);
    renderCrates(currentModel.crates.filter((c) => (c.stage === 'review' && c.zone === 'table') || (c.stage === 'live' && c.zone === 'pallet' && c.v < 7) || (c.stage === 'working' && c.zone === 'spur' && c.v < 7)));

    // Central conveyor belt & intake hopper
    drawConveyorBelt(ctx, proj, pal, currentModel, beltOffset);
    drawIntakeHopper(ctx, proj, pal, currentModel.counts.intake > 0);

    // Conveyor belt crates (all stages riding the central line)
    renderCrates(currentModel.crates.filter((c) => c.zone === 'belt'));

    // Glass QA chamber front pane + sweeping laser + physical lifting barrier gate
    drawQaChamberFrontAndGate(ctx, proj, pal, currentModel, gateAngleRad, timeSec);

    // Robotic arms reaching onto conveyor from back & front bays
    currentModel.bays.forEach((bay, idx) => drawRoboticArm(ctx, proj, pal, bay, idx, currentModel!.halted, timeSec));

    // Front pallets & front parallel assembly spurs
    drawWoodenPallet(ctx, proj, pal, 0.95, 10.95, 4.95, 2.75);
    drawWoodenPallet(ctx, proj, pal, 18.2, 10.95, 3.95, 2.75);
    drawWoodenPallet(ctx, proj, pal, 23.15, 10.9, 4.05, 2.8);

    // Front-row Momonga bays (when 5..16 bots)
    const frontBays = currentModel.bays.filter((b) => b.row === 'front');
    frontBays.forEach((bay, idx) => drawSingleBay(ctx, proj, pal, bay, backBays.length + idx, currentModel!.halted, nextBayHits, hoveredBayId === bay.botId, timeSec));

    // Front pallet & front spur crates
    renderCrates(currentModel.crates.filter((c) => (c.zone === 'pallet' && c.v >= 7) || (c.stage === 'working' && c.zone === 'spur' && c.v >= 7)));

    // Extreme overflow counters (>18 per bay)
    drawOverflowTag(ctx, proj, pal, 1.4, 2.4, currentModel.overflow.intake);
    drawOverflowTag(ctx, proj, pal, 12.0, 5.2, currentModel.overflow.working);
    drawOverflowTag(ctx, proj, pal, 18.8, 2.4, currentModel.overflow.review);
    drawOverflowTag(ctx, proj, pal, 26.2, 2.4, currentModel.overflow.live);

    drawHudAndHaltedBanner(ctx, proj, pal, currentModel, timeSec);

    bayHits = nextBayHits;

    const gateAnchor = proj.p(QA_GATE_ANCHOR.u, QA_GATE_ANCHOR.v, QA_GATE_ANCHOR.z);
    callbacks.onLayoutFrame?.({
      width: w,
      height: h,
      camera,
      gateAnchor,
      crates: anchors,
      hoveredItemId,
      dragging: Boolean(dragState?.moved),
    });
  };

  const tick = (now: number): void => {
    if (destroyed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    if (!document.hidden) {
      renderFrame(dt);
    }
    rafId = window.requestAnimationFrame(tick);
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    dragState = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      origPanX: camera.panX,
      origPanY: camera.panY,
      moved: false,
    };
    canvas.setPointerCapture(ev.pointerId);
  };

  const onPointerMove = (ev: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    if (dragState && dragState.pointerId === ev.pointerId) {
      const dx = ev.clientX - dragState.startX;
      const dy = ev.clientY - dragState.startY;
      if (Math.hypot(dx, dy) > 5) dragState.moved = true;
      if (dragState.moved) {
        camera = clampPan({
          zoom: camera.zoom,
          panX: dragState.origPanX + dx,
          panY: dragState.origPanY + dy,
        });
        canvas.style.cursor = 'grabbing';
        renderFrame(0);
        return;
      }
    }
    const hit = hitTestIsoTarget(bayHits, ev.clientX - rect.left, ev.clientY - rect.top);
    hoveredBayId = hit?.id;
    canvas.style.cursor = hit ? 'pointer' : 'grab';
    canvas.title = hit ? hit.label : '';
  };

  const onPointerUp = (ev: PointerEvent): void => {
    if (!dragState || dragState.pointerId !== ev.pointerId) return;
    const wasDrag = dragState.moved;
    dragState = undefined;
    try { canvas.releasePointerCapture(ev.pointerId); } catch {}
    canvas.style.cursor = 'grab';
    if (wasDrag) return;
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestIsoTarget(bayHits, ev.clientX - rect.left, ev.clientY - rect.top);
    if (hit && hit.kind === 'bay') callbacks.onToggleBotFilter(hit.id);
  };

  const onPointerLeave = (): void => {
    hoveredBayId = undefined;
    if (!dragState) canvas.style.cursor = 'grab';
    canvas.title = '';
  };

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomAt(factor, ev.clientX - rect.left, ev.clientY - rect.top);
  };

  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (!destroyed) renderFrame(0);
        })
      : undefined;
  resizeObserver?.observe(canvas);

  rafId = window.requestAnimationFrame(tick);

  return {
    update: (snapshot, state) => {
      currentModel = buildIsoSceneModel(snapshot, state);
      renderFrame(0);
    },
    setHoveredItemId: (itemId) => {
      hoveredItemId = itemId;
    },
    zoomIn: () => zoomAt(1.22),
    zoomOut: () => zoomAt(1 / 1.22),
    resetCamera: () => {
      camera = { ...DEFAULT_ISO_CAMERA };
      renderFrame(0);
    },
    getCamera: () => ({ ...camera }),
    destroy: () => {
      destroyed = true;
      if (rafId !== undefined) window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
};
