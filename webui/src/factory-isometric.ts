import {
  BELT_U_END,
  BELT_U_START,
  BELT_V_END,
  BELT_V_START,
  BELT_Z_TOP,
  CRATE_DU,
  CRATE_DV,
  CRATE_DZ,
  buildIsoSceneModel,
  createIsoProjector,
  hitTestIsoTarget,
  selectIsoThemePalette,
} from './factory-isometric-model.ts';
import type {
  IsoCrateModel,
  IsoHitTarget,
  IsoLedKind,
  IsoPoint2D,
  IsoProjector,
  IsoSceneModel,
  IsoThemePalette,
} from './factory-isometric-model.ts';
import type { FactoryBoardState } from './factory-board.ts';
import type { FactoryStatusSnapshot } from './types.ts';

export type FactoryFloorCallbacks = {
  readonly onSelectItem: (itemId: string) => void;
  readonly onToggleBotFilter: (botId: string) => void;
};

export type FactoryFloorRenderer = {
  update(snapshot: FactoryStatusSnapshot, state: FactoryBoardState): void;
  setCollapsed(collapsed: boolean): void;
  destroy(): void;
};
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
  const p000 = proj.p(u, v, z);
  const p100 = proj.p(u + du, v, z);
  const p110 = proj.p(u + du, v + dv, z);
  const p010 = proj.p(u, v + dv, z);
  const p001 = proj.p(u, v, z + dz);
  const p101 = proj.p(u + du, v, z + dz);
  const p111 = proj.p(u + du, v + dv, z + dz);
  const p011 = proj.p(u, v + dv, z + dz);
  void p000;

  // Front (+v), Right (+u), Top (+z)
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
    ctx.lineWidth = Math.max(0.8, proj.scale * 1.1);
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

// ---------------- Architectural Scene Layers ----------------

const drawFloorSlabAndZones = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
): void => {
  // Soft diorama cast shadow underneath slab
  const shPts = [
    proj.p(-0.2, 0.35, -0.82),
    proj.p(24.45, 0.35, -0.82),
    proj.p(24.45, 8.2, -0.82),
    proj.p(-0.2, 8.2, -0.82),
  ];
  ctx.save();
  ctx.filter = `blur(${Math.max(4, Math.round(12 * proj.scale))}px)`;
  fillPoly(ctx, shPts, pal.slabShadow);
  ctx.restore();

  // Slab concrete base body (apron depth z = -0.58..0)
  drawIsoBox(ctx, proj, 0, 0, -0.58, 24.0, 7.65, 0.58, {
    top: pal.floorTop,
    front: pal.slabFront,
    right: pal.slabRight,
    rim: pal.slabLip,
  });

  // Recessed base shadow groove on slab apron
  const lipA = proj.p(0, 7.65, -0.44);
  const lipB = proj.p(24.0, 7.65, -0.44);
  const lipC = proj.p(24.0, 0, -0.44);
  ctx.beginPath();
  ctx.moveTo(lipA.x, lipA.y);
  ctx.lineTo(lipB.x, lipB.y);
  ctx.lineTo(lipC.x, lipC.y);
  ctx.strokeStyle = 'rgba(0,0,0,0.24)';
  ctx.lineWidth = Math.max(1, 2 * proj.scale);
  ctx.stroke();

  // Alternating concrete tile grid
  for (let tu = 0; tu < 24; tu += 2) {
    for (let tv = 0; tv < 7; tv += 2) {
      if (((tu / 2) + (tv / 2)) % 2 === 0) {
        const dv = Math.min(2, 7.65 - tv);
        fillPoly(
          ctx,
          [proj.p(tu, tv, 0), proj.p(tu + 2, tv, 0), proj.p(tu + 2, tv + dv, 0), proj.p(tu, tv + dv, 0)],
          pal.floorTopAlt,
        );
      }
    }
  }
  ctx.strokeStyle = pal.floorTileLine;
  ctx.lineWidth = Math.max(0.6, 0.8 * proj.scale);
  for (let u = 2; u < 24; u += 2) {
    const a = proj.p(u, 0, 0);
    const b = proj.p(u, 7.65, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let v = 1.9; v < 7.5; v += 1.9) {
    const a = proj.p(0, v, 0);
    const b = proj.p(24, v, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Station floor zone tints
  const zones: readonly { u0: number; u1: number; tint: string; label: string; color: string; count: number }[] = [
    { u0: 0.3, u1: 4.9, tint: pal.zoneTintIntake, label: `01 ${model.stationTitles.intake}`, color: pal.error, count: model.crates.filter((c) => c.stage === 'intake').length + model.overflow.intake },
    { u0: 5.1, u1: 14.95, tint: pal.zoneTintAssembly, label: `02 ${model.stationTitles.working}`, color: pal.accent, count: model.crates.filter((c) => c.stage === 'working').length + model.overflow.working },
    { u0: 15.15, u1: 19.2, tint: pal.zoneTintQa, label: `03 ${model.stationTitles.review}`, color: pal.warning, count: model.reviewTotal },
    { u0: 19.4, u1: 23.7, tint: pal.zoneTintDispatch, label: `04 ${model.stationTitles.live}`, color: pal.success, count: model.crates.filter((c) => c.stage === 'live').length + model.overflow.live },
  ];
  for (const z of zones) {
    const pts = [proj.p(z.u0, 0.25, 0), proj.p(z.u1, 0.25, 0), proj.p(z.u1, 7.38, 0), proj.p(z.u0, 7.38, 0)];
    fillPoly(ctx, pts, z.tint);
    strokePoly(ctx, pts, z.color + '44', Math.max(0.8, 1.2 * proj.scale));
  }

  // Subtle floor light spill beneath back windows
  for (const wu of [2.2, 7.4, 11.9, 16.9]) {
    const wPts = [proj.p(wu - 1.15, 0.05, 0), proj.p(wu + 1.15, 0.05, 0), proj.p(wu + 1.5, 3.6, 0), proj.p(wu - 0.85, 3.6, 0)];
    fillPoly(ctx, wPts, pal.windowSpill);
  }

  // Painted yellow/black safety corridor lines flanking conveyor
  const drawSafetyLine = (vPos: number): void => {
    for (let su = 0.5; su < 23.1; su += 0.9) {
      const segEnd = Math.min(23.5, su + 0.5);
      const pts = [proj.p(su, vPos, 0), proj.p(segEnd, vPos, 0), proj.p(segEnd, vPos + 0.16, 0), proj.p(su, vPos + 0.16, 0)];
      fillPoly(ctx, pts, model.halted ? pal.error : pal.hazardYellow);
    }
  };
  drawSafetyLine(3.96);
  drawSafetyLine(6.32);

  // Subtle ambient occlusion strip along wall base
  fillPoly(
    ctx,
    [proj.p(0, 0, 0), proj.p(24, 0, 0), proj.p(24, 0.55, 0), proj.p(0, 0.55, 0)],
    'rgba(0,0,0,0.22)',
  );

  // Floor-painted station stencils along front walkway (v = 7.05)
  ctx.save();
  const fontSize = Math.max(8, Math.round(10.5 * proj.scale));
  ctx.font = `800 ${fontSize}px "SF Mono", Menlo, monospace`;
  ctx.textBaseline = 'middle';
  for (const z of zones) {
    const anchor = proj.p((z.u0 + z.u1) * 0.5, 7.08, 0);
    const labelText = `${z.label} · ${z.count}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = z.color;
    ctx.globalAlpha = pal.isDark ? 0.92 : 0.96;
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
  const wallH = 3.55;

  // Back wall (-0.38..0)
  drawIsoBox(ctx, proj, -0.38, -0.38, 0, 24.38, 0.38, wallH, {
    top: pal.backWallTop,
    front: pal.backWall,
    right: pal.slabRight,
    rim: pal.slabLip,
  });

  // Left cutaway end wall (-0.38..0)
  drawIsoBox(ctx, proj, -0.38, 0, 0, 0.38, 7.65, wallH, {
    top: pal.sideWallTop,
    front: pal.slabFront,
    right: pal.sideWall,
    rim: pal.slabLip,
  });

  // Vertical ribbed architectural wall panels on back wall
  for (let u = 1.0; u < 24; u += 1.0) {
    const a = proj.p(u, 0, 0);
    const b = proj.p(u, 0, wallH);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = pal.backWallRib;
    ctx.lineWidth = Math.max(0.8, 1.2 * proj.scale);
    ctx.stroke();
  }

  // Lower concrete dado wainscot stripe along back wall
  fillPoly(
    ctx,
    [proj.p(0, 0, 0), proj.p(24, 0, 0), proj.p(24, 0, 0.85), proj.p(0, 0, 0.85)],
    pal.isDark ? 'rgba(0,0,0,0.2)' : 'rgba(71,85,105,0.14)',
  );

  // Recessed glowing multi-pane industrial factory windows
  const windowSpans: readonly [number, number][] = [
    [1.1, 3.6],
    [6.1, 8.9],
    [10.6, 13.4],
    [15.8, 18.2],
  ];
  for (const [u0, u1] of windowSpans) {
    const pBL = proj.p(u0, 0.01, 1.48);
    const pBR = proj.p(u1, 0.01, 1.48);
    const pTR = proj.p(u1, 0.01, 2.95);
    const pTL = proj.p(u0, 0.01, 2.95);

    const grad = ctx.createLinearGradient(pTL.x, pTL.y, pBL.x, pBL.y);
    grad.addColorStop(0, pal.windowSkyTop);
    grad.addColorStop(1, pal.windowSkyBottom);
    fillPoly(ctx, [pBL, pBR, pTR, pTL], grad);

    // Diagonal glass glare streak
    const g0 = proj.p(u0 + 0.35, 0.01, 2.95);
    const g1 = proj.p(u0 + 0.95, 0.01, 2.95);
    const g2 = proj.p(u0 + 0.45, 0.01, 1.48);
    const g3 = proj.p(u0 + 0.05, 0.01, 1.48);
    fillPoly(ctx, [g0, g1, g2, g3], pal.windowGlare);

    // Mullions
    const midU = (u0 + u1) * 0.5;
    const midZ = (1.48 + 2.95) * 0.5;
    ctx.strokeStyle = pal.windowFrame;
    ctx.lineWidth = Math.max(1.2, 2.0 * proj.scale);
    strokePoly(ctx, [pBL, pBR, pTR, pTL], pal.windowFrame, Math.max(1.4, 2.2 * proj.scale));
    ctx.beginPath();
    const mv0 = proj.p(midU, 0.01, 1.48);
    const mv1 = proj.p(midU, 0.01, 2.95);
    const mh0 = proj.p(u0, 0.01, midZ);
    const mh1 = proj.p(u1, 0.01, midZ);
    ctx.moveTo(mv0.x, mv0.y);
    ctx.lineTo(mv1.x, mv1.y);
    ctx.moveTo(mh0.x, mh0.y);
    ctx.lineTo(mh1.x, mh1.y);
    ctx.stroke();

    // Window sill ledge protruding forward
    drawIsoBox(ctx, proj, u0 - 0.08, 0, 1.38, u1 - u0 + 0.16, 0.16, 0.12, {
      top: pal.beamTop,
      front: pal.beamFront,
      right: pal.beamRight,
    });
  }

  // Side cutaway window on left wall
  const swBL = proj.p(0.01, 1.6, 1.48);
  const swBR = proj.p(0.01, 4.1, 1.48);
  const swTR = proj.p(0.01, 4.1, 2.92);
  const swTL = proj.p(0.01, 1.6, 2.92);
  const swGrad = ctx.createLinearGradient(swTL.x, swTL.y, swBL.x, swBL.y);
  swGrad.addColorStop(0, pal.windowSkyTop);
  swGrad.addColorStop(1, pal.windowSkyBottom);
  fillPoly(ctx, [swBL, swBR, swTR, swTL], swGrad);
  strokePoly(ctx, [swBL, swBR, swTR, swTL], pal.windowFrame, Math.max(1.2, 1.8 * proj.scale));

  // Dispatch roll-up loading bay shutter on back wall right side
  const shU0 = 20.1;
  const shU1 = 23.15;
  const shH = 2.65;
  drawIsoBox(ctx, proj, shU0 - 0.16, 0, 0, shU1 - shU0 + 0.32, 0.16, shH + 0.25, {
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
  // Glowing green DISPATCH sign above shutter
  const signA = proj.p(shU0 + 0.45, 0.2, shH + 0.36);
  const signB = proj.p(shU1 - 0.45, 0.2, shH + 0.36);
  const signC = proj.p(shU1 - 0.45, 0.2, shH + 0.72);
  const signD = proj.p(shU0 + 0.45, 0.2, shH + 0.72);
  fillPoly(ctx, [signA, signB, signC, signD], '#064e3b');
  strokePoly(ctx, [signA, signB, signC, signD], pal.success, Math.max(1, 1.4 * proj.scale));
  const signCenter = proj.p((shU0 + shU1) * 0.5, 0.21, shH + 0.54);
  ctx.save();
  ctx.font = `800 ${Math.max(7, Math.round(9 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.fillStyle = pal.success;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('OUTBOUND', signCenter.x, signCenter.y);
  ctx.restore();

  // Horizontal overhead utility duct & pipe along top back wall
  drawIsoBox(ctx, proj, 0, 0, 3.16, 23.8, 0.34, 0.24, {
    top: pal.pipeTop,
    front: pal.pipeFront,
    right: pal.beamRight,
  });
  drawIsoBox(ctx, proj, 0, 0, 3.01, 20.0, 0.2, 0.1, {
    top: tintHex(pal.pipeAccent, 0.22),
    front: pal.pipeAccent,
    right: shadeHex(pal.pipeAccent, 0.7),
  });

  // Structural steel I-beam columns along back wall
  for (const cu of [0.02, 4.95, 15.0, 19.22, 23.72]) {
    drawIsoBox(ctx, proj, cu, 0, 0, 0.26, 0.32, wallH + 0.12, {
      top: pal.beamTop,
      front: pal.beamFront,
      right: pal.beamRight,
    });
  }

  // Wall-mounted Rotary Andon Stack Beacon near QA boundary (u = 15.13)
  const bx = 15.13;
  drawIsoBox(ctx, proj, bx - 0.1, 0.32, 2.35, 0.2, 0.22, 0.95, {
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
    { z: 3.14, col: pal.error, on: beaconMode === 'halted' },
    { z: 2.86, col: pal.warning, on: beaconMode === 'hold' },
    { z: 2.58, col: pal.success, on: beaconMode === 'standby' || beaconMode === 'running' },
  ];
  for (const lamp of lamps) {
    const pos = proj.p(bx, 0.54, lamp.z);
    if (lamp.on) {
      ctx.save();
      const radius = (beaconMode === 'halted' ? 54 : 30) * proj.scale * (0.85 + 0.3 * pulse);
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
    ctx.arc(pos.x, pos.y, Math.max(2.6, 4.2 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = lamp.on ? lamp.col : '#1e293b';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
};

const drawIntakeHopper = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  hasIntake: boolean,
): void => {
  // Support legs to back floor behind belt
  drawIsoBox(ctx, proj, 1.35, 3.0, 0, 0.2, 0.2, 2.75, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, 3.05, 3.0, 0, 0.2, 0.2, 2.75, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  // Cantilever steel arm reaching over conveyor
  drawIsoBox(ctx, proj, 1.35, 3.0, 2.55, 1.9, 2.25, 0.22, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });

  // Tapered 3D funnel chute over conveyor start (u = 1.25..3.35, v = 4.35..5.95, z = 1.55..2.85)
  const topBL = proj.p(1.18, 4.28, 2.9);
  const topBR = proj.p(3.42, 4.28, 2.9);
  const topFR = proj.p(3.42, 6.02, 2.9);
  const topFL = proj.p(1.18, 6.02, 2.9);
  const botBL = proj.p(1.75, 4.65, 1.6);
  const botBR = proj.p(2.85, 4.65, 1.6);
  const botFR = proj.p(2.85, 5.65, 1.6);
  const botFL = proj.p(1.75, 5.65, 1.6);

  fillPoly(ctx, [botFL, botFR, topFR, topFL], pal.hopperFront);
  fillPoly(ctx, [botFR, botBR, topBR, topFR], pal.hopperRight);
  fillPoly(ctx, [topBL, topBR, topFR, topFL], pal.hopperTop);
  strokePoly(ctx, [botFL, botFR, topFR, topFL], 'rgba(255,255,255,0.16)', 0.9);
  strokePoly(ctx, [topBL, topBR, topFR, topFL], pal.crateRim, 1.1);

  // Dark inside funnel opening
  fillPoly(
    ctx,
    [proj.p(1.42, 4.5, 2.9), proj.p(3.18, 4.5, 2.9), proj.p(3.18, 5.8, 2.9), proj.p(1.42, 5.8, 2.9)],
    'rgba(10, 14, 22, 0.72)',
  );

  // Stencil plate on front of hopper (high contrast in both dark & light themes)
  const lbl = proj.p(2.3, 5.88, 2.3);
  ctx.save();
  ctx.font = `800 ${Math.max(7, Math.round(9.5 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const pw = Math.max(30, 38 * proj.scale);
  const ph = Math.max(12, 15 * proj.scale);
  drawRoundedRect(ctx, lbl.x - pw * 0.5, lbl.y - ph * 0.5, pw, ph, 3);
  ctx.fillStyle = 'rgba(15, 23, 36, 0.72)';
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

  // Fluffy curled flying-squirrel tail peeking on right back
  const tailGrad = ctx.createRadialGradient(13 * s, 8 * s, 1 * s, 14 * s, 12 * s, 11 * s);
  tailGrad.addColorStop(0, tintHex(color, 0.25));
  tailGrad.addColorStop(1, shadeHex(color, 0.58));
  ctx.fillStyle = tailGrad;
  ctx.beginPath();
  ctx.ellipse(14 * s, 10 * s, 6.2 * s, 11 * s, 0.45, 0, Math.PI * 2);
  ctx.fill();

  // Gliding membrane wings (patagium) tucked at sides
  const wingFill = shadeHex(color, 0.76);
  ctx.fillStyle = wingFill;
  ctx.beginPath();
  ctx.ellipse(-13.5 * s, 9 * s, 6.5 * s, 10 * s, 0.35, 0, Math.PI * 2);
  ctx.ellipse(13.5 * s, 9 * s, 6.5 * s, 10 * s, -0.35, 0, Math.PI * 2);
  ctx.fill();

  // 3D shaded round plump Momonga body
  const bodyGrad = ctx.createRadialGradient(-5 * s, -4 * s, 2 * s, 0, 6 * s, 22 * s);
  bodyGrad.addColorStop(0, tintHex(color, 0.45));
  bodyGrad.addColorStop(0.55, color);
  bodyGrad.addColorStop(1, shadeHex(color, 0.58));
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.ellipse(0, 6 * s, 14.5 * s, 17 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cream-white fluffy belly oval
  const bellyGrad = ctx.createRadialGradient(-2 * s, 8 * s, 1 * s, 0, 12 * s, 12 * s);
  bellyGrad.addColorStop(0, '#ffffff');
  bellyGrad.addColorStop(1, '#dbe3ec');
  ctx.fillStyle = bellyGrad;
  ctx.beginPath();
  ctx.ellipse(0, 12 * s, 9.2 * s, 10 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Round ears with warm inner ear hollows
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

  // Round 3D head
  const headGrad = ctx.createRadialGradient(-4 * s, -9 * s, 2 * s, 0, -2 * s, 15 * s);
  headGrad.addColorStop(0, tintHex(color, 0.52));
  headGrad.addColorStop(0.6, color);
  headGrad.addColorStop(1, shadeHex(color, 0.65));
  ctx.fillStyle = headGrad;
  ctx.beginPath();
  ctx.ellipse(0, -3 * s, 12.6 * s, 10.6 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cream face mask cheeks
  ctx.fillStyle = 'rgba(255, 250, 244, 0.9)';
  ctx.beginPath();
  ctx.ellipse(0, -0.5 * s, 9.6 * s, 6.4 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Glossy expressive dark eyes (or blinking lines)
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
      // Catchlights
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ox - 0.9 * s, oy - 1.0 * s, 1.15 * s, 0, Math.PI * 2);
      ctx.arc(ox + 0.9 * s, oy + 0.9 * s, 0.5 * s, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Tiny rosy blushes + nose + smile
  ctx.fillStyle = 'rgba(244, 114, 182, 0.35)';
  ctx.beginPath();
  ctx.ellipse(-7.1 * s, 0.9 * s, 2.1 * s, 1.1 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(7.1 * s, 0.9 * s, 2.1 * s, 1.1 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#be123c';
  ctx.beginPath();
  ctx.ellipse(0, 0.6 * s, 1.3 * s, 0.9 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Safety hard-hat helmet (amber when working/paused, white-amber standby)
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
  // Hard-hat center rib
  ctx.fillStyle = shadeHex(hatBase, 0.88);
  ctx.fillRect(-1.8 * s, -19.5 * s, 3.6 * s, 9.8 * s);
  // Hard-hat front brim visor
  ctx.fillStyle = hatShade;
  ctx.beginPath();
  ctx.ellipse(0, -9.5 * s, 12.4 * s, 2.6 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Animated front paws reaching forward toward console
  ctx.fillStyle = tintHex(color, 0.2);
  ctx.beginPath();
  ctx.ellipse(-6.8 * s, 10.5 * s + typing, 3.4 * s, 2.8 * s, -0.25, 0, Math.PI * 2);
  ctx.ellipse(6.8 * s, 10.5 * s - typing, 3.4 * s, 2.8 * s, 0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawOperatorBays = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  hitTargets: IsoHitTarget[],
  hoverId: string | undefined,
  timeSec: number,
): void => {
  if (model.bays.length === 0) {
    const emptyPos = proj.p(10.0, 2.25, 1.35);
    ctx.save();
    ctx.font = `700 ${Math.max(9, Math.round(11.5 * proj.scale))}px "SF Mono", Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.fillStyle = pal.textMuted;
    ctx.fillText('No operator bays yet — add a bot in MomongaBot', emptyPos.x, emptyPos.y);
    ctx.restore();
    return;
  }

  model.bays.forEach((bay, idx) => {
    const isHover = hoverId === `bay:${bay.botId}`;
    const u0 = bay.u - 0.96;

    // Glowing floor bay pad ring
    const padPts = [proj.p(u0 - 0.14, 1.05, 0.01), proj.p(u0 + 2.06, 1.05, 0.01), proj.p(u0 + 2.06, 3.35, 0.01), proj.p(u0 - 0.14, 3.35, 0.01)];
    if (bay.selected || isHover || (bay.busy && !model.halted)) {
      fillPoly(
        ctx,
        padPts,
        bay.selected || isHover ? `${pal.accent}24` : `${bay.color}18`,
      );
      strokePoly(
        ctx,
        padPts,
        bay.selected ? pal.accent : isHover ? pal.accent : bay.color,
        Math.max(1.2, (bay.selected ? 2.4 : 1.5) * proj.scale),
      );
    }

    // 3D Isometric Operator Control Workbench (left side of bay, fully visible)
    const deskU0 = u0 - 0.04;
    const deskV0 = 1.25;
    drawIsoBox(ctx, proj, deskU0 + 0.04, deskV0 + 0.08, 0, 0.28, 0.72, 0.76, {
      top: pal.deskDark,
      front: pal.deskRight,
      right: pal.deskDark,
    });
    drawIsoBox(ctx, proj, deskU0 + 0.68, deskV0 + 0.08, 0, 0.28, 0.72, 0.76, {
      top: pal.deskDark,
      front: pal.deskFront,
      right: pal.deskRight,
    });
    // Desk surface top
    drawIsoBox(ctx, proj, deskU0, deskV0, 0.76, 1.0, 0.9, 0.13, {
      top: pal.deskTop,
      front: pal.deskFront,
      right: pal.deskRight,
      rim: pal.crateRim,
    });

    // Dual angled glowing 3D monitors on the workbench facing forward (+v)
    const screenActive = bay.busy && !bay.paused && !model.halted;
    for (const mOffset of [0.06, 0.52] as const) {
      drawIsoBox(ctx, proj, deskU0 + mOffset, deskV0 + 0.22, 0.89, 0.42, 0.09, 0.46, {
        top: pal.monitorFrame,
        front: pal.monitorFrame,
        right: shadeHex(pal.monitorFrame, 0.72),
      });
      const sPts = [
        proj.p(deskU0 + mOffset + 0.03, deskV0 + 0.32, 0.93),
        proj.p(deskU0 + mOffset + 0.39, deskV0 + 0.32, 0.93),
        proj.p(deskU0 + mOffset + 0.39, deskV0 + 0.32, 1.31),
        proj.p(deskU0 + mOffset + 0.03, deskV0 + 0.32, 1.31),
      ];
      fillPoly(
        ctx,
        sPts,
        bay.paused ? pal.warning + '55' : screenActive ? pal.monitorScreenOn : pal.monitorScreenOff,
      );
      if (screenActive) {
        const scroll = (timeSec * 0.5 + idx) % 1;
        for (let line = 0; line < 3; line += 1) {
          const lz = 1.01 + ((line * 0.1 + scroll * 0.1) % 0.24);
          const la = proj.p(deskU0 + mOffset + 0.07, deskV0 + 0.33, lz);
          const lb = proj.p(deskU0 + mOffset + (line === 1 ? 0.31 : 0.35), deskV0 + 0.33, lz);
          ctx.beginPath();
          ctx.moveTo(la.x, la.y);
          ctx.lineTo(lb.x, lb.y);
          ctx.strokeStyle = pal.monitorLine;
          ctx.lineWidth = Math.max(0.8, 1.15 * proj.scale);
          ctx.stroke();
        }
      }
    }

    // Tiny status keyboard slab on desk edge (+ tiny coffee mug when standing by)
    drawIsoBox(ctx, proj, deskU0 + 0.18, deskV0 + 0.58, 0.89, 0.56, 0.22, 0.05, {
      top: pal.deskDark,
      front: pal.beamRight,
      right: pal.deskDark,
    });
    if (!bay.busy) {
      const mug = proj.p(deskU0 + 0.86, deskV0 + 0.66, 0.96);
      ctx.save();
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 0.8;
      ctx.fillRect(mug.x - 2.6 * proj.scale, mug.y - 3.2 * proj.scale, 5.2 * proj.scale, 5.6 * proj.scale);
      ctx.strokeRect(mug.x - 2.6 * proj.scale, mug.y - 3.2 * proj.scale, 5.2 * proj.scale, 5.6 * proj.scale);
      ctx.restore();
    }

    // Momonga operator standing RIGHT BESIDE the console — 100% unobstructed full body!
    const workerPos = proj.p(bay.u + 0.44, 2.02, 0.62);
    drawMomongaCharacter(
      ctx,
      workerPos.x,
      workerPos.y,
      proj.scale * 1.18,
      bay.color,
      { busy: bay.busy, paused: bay.paused, halted: model.halted },
      timeSec,
      idx * 1.7 + 0.4,
    );

    // Crisp floating nameplate pill positioned cleanly BELOW the yellow overhead crane rail
    const plateAnchor = proj.p(bay.u + 0.05, 1.45, 2.18);
    const pillW = Math.max(76, Math.round(106 * proj.scale));
    const pillH = Math.max(25, Math.round(31 * proj.scale));
    const px = Math.round(plateAnchor.x - pillW * 0.5);
    const py = Math.round(plateAnchor.y - pillH);

    ctx.save();
    drawRoundedRect(ctx, px, py, pillW, pillH, Math.max(5, 7 * proj.scale));
    ctx.fillStyle = pal.badgeBg;
    ctx.fill();
    ctx.strokeStyle = bay.selected || isHover ? pal.accent : bay.busy ? bay.color : pal.badgeBorder;
    ctx.lineWidth = bay.selected || isHover ? 1.8 : 1.1;
    ctx.stroke();

    const ledCol = bay.paused ? pal.warning : bay.busy ? pal.accent : pal.success;
    const dotR = Math.max(2.6, 3.2 * proj.scale);
    ctx.beginPath();
    ctx.arc(px + 9 * proj.scale, py + pillH * 0.34, dotR, 0, Math.PI * 2);
    ctx.fillStyle = ledCol;
    ctx.fill();

    const nameShort = bay.botName.length > 10 ? `${bay.botName.slice(0, 9)}…` : bay.botName;
    ctx.font = `700 ${Math.max(8, Math.round(9.8 * proj.scale))}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(nameShort, px + 16 * proj.scale, py + pillH * 0.35);

    const statusLine = bay.paused
      ? 'PAUSED'
      : bay.activeItemNumber !== undefined
        ? `#${bay.activeItemNumber} · ${bay.progressPct}%`
        : bay.busy
          ? 'WORKING'
          : 'READY';
    ctx.font = `700 ${Math.max(7, Math.round(8.2 * proj.scale))}px "SF Mono", Menlo, monospace`;
    ctx.fillStyle = bay.paused ? pal.warning : bay.busy ? pal.accent : pal.textMuted;
    ctx.fillText(statusLine, px + 8 * proj.scale, py + pillH * 0.69);

    if (bay.busy) {
      const bw = pillW - 14 * proj.scale;
      const bh = Math.max(2, 2.5 * proj.scale);
      const bx0 = px + 7 * proj.scale;
      const by0 = py + pillH - bh - 2.2;
      ctx.fillStyle = 'rgba(148,163,184,0.22)';
      ctx.fillRect(bx0, by0, bw, bh);
      ctx.fillStyle = bay.color;
      ctx.fillRect(bx0, by0, Math.max(4, bw * (bay.progressPct / 100)), bh);
    }
    ctx.restore();

    // Register clickable bay hit box spanning nameplate + console + momonga
    const deskFrontLeft = proj.p(deskU0, 3.16, 0);
    const deskFrontRight = proj.p(bay.u + 0.96, 3.16, 0);
    const boxLeft = Math.min(px, deskFrontLeft.x) - 4;
    const boxRight = Math.max(px + pillW, deskFrontRight.x) + 4;
    const boxTop = py - 2;
    const boxBottom = Math.max(deskFrontLeft.y, workerPos.y + 26 * proj.scale) + 4;
    hitTargets.push({
      kind: 'bay',
      id: bay.botId,
      label: `${bay.botName} (${statusLine})`,
      x: boxLeft,
      y: boxTop,
      w: boxRight - boxLeft,
      h: boxBottom - boxTop,
    });
  });
};

const drawConveyorBelt = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  beltOffset: number,
): void => {
  // Support legs casting contact shadows
  for (let lu = 1.6; lu <= 22.0; lu += 3.4) {
    for (const lv of [BELT_V_START + 0.08, BELT_V_END - 0.24]) {
      drawIsoBox(ctx, proj, lu, lv, 0, 0.22, 0.2, 0.62, {
        top: pal.beltFrameTop,
        front: pal.beltLeg,
        right: pal.beamRight,
      });
    }
  }

  // Conveyor belt main structural deck
  drawIsoBox(ctx, proj, BELT_U_START, BELT_V_START, 0.54, BELT_U_END - BELT_U_START, BELT_V_END - BELT_V_START, 0.34, {
    top: pal.beltFrameTop,
    front: pal.beltFrameFront,
    right: pal.beltFrameRight,
    rim: pal.crateRim,
  });

  // Dark textured rubber belt surface inset on top
  const beltPts = [
    proj.p(BELT_U_START + 0.08, BELT_V_START + 0.16, 0.89),
    proj.p(BELT_U_END - 0.08, BELT_V_START + 0.16, 0.89),
    proj.p(BELT_U_END - 0.08, BELT_V_END - 0.16, 0.89),
    proj.p(BELT_U_START + 0.08, BELT_V_END - 0.16, 0.89),
  ];
  fillPoly(ctx, beltPts, pal.beltTop);

  // Clipped moving chevron treads on rubber top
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

  // Hazard stripe trim strip along front edge when halted
  if (model.halted) {
    for (let su = BELT_U_START; su < BELT_U_END - 0.4; su += 0.85) {
      fillPoly(
        ctx,
        [proj.p(su, BELT_V_END + 0.01, 0.62), proj.p(su + 0.42, BELT_V_END + 0.01, 0.62), proj.p(su + 0.42, BELT_V_END + 0.01, 0.82), proj.p(su, BELT_V_END + 0.01, 0.82)],
        pal.hazardYellow,
      );
    }
  }

  // Side rollers along front belt skirt
  for (let ru = BELT_U_START + 0.45; ru < BELT_U_END - 0.3; ru += 1.05) {
    const rPos = proj.p(ru, BELT_V_END + 0.02, 0.71);
    ctx.beginPath();
    ctx.arc(rPos.x, rPos.y, Math.max(2.2, 3.6 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = pal.rollerFill;
    ctx.fill();
    ctx.strokeStyle = pal.rollerRim;
    ctx.lineWidth = Math.max(0.8, 1.1 * proj.scale);
    ctx.stroke();
  }

  // Electric drive motor housing at outbound end
  drawIsoBox(ctx, proj, BELT_U_END - 0.02, BELT_V_START + 0.36, 0.32, 0.54, 1.08, 0.56, {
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
  hitTargets: IsoHitTarget[],
  isHover: boolean,
  timeSec: number,
): void => {
  const hoverLift = isHover ? 0.14 : crate.selected ? 0.08 : 0;
  const cz = z + hoverLift;

  // Belt contact shadow
  fillPoly(
    ctx,
    [
      proj.p(u - 0.04, v + 0.06, BELT_Z_TOP - 0.01),
      proj.p(u + CRATE_DU + 0.1, v + 0.06, BELT_Z_TOP - 0.01),
      proj.p(u + CRATE_DU + 0.1, v + CRATE_DV + 0.08, BELT_Z_TOP - 0.01),
      proj.p(u - 0.04, v + CRATE_DV + 0.08, BELT_Z_TOP - 0.01),
    ],
    pal.contactShadow,
  );

  // Selection / hover glowing base halo
  if (crate.selected || isHover) {
    strokePoly(
      ctx,
      [
        proj.p(u - 0.1, v - 0.08, BELT_Z_TOP + 0.01),
        proj.p(u + CRATE_DU + 0.1, v - 0.08, BELT_Z_TOP + 0.01),
        proj.p(u + CRATE_DU + 0.1, v + CRATE_DV + 0.08, BELT_Z_TOP + 0.01),
        proj.p(u - 0.1, v + CRATE_DV + 0.08, BELT_Z_TOP + 0.01),
      ],
      pal.accent,
      Math.max(1.8, 2.5 * proj.scale),
    );
  }

  const isImprove = crate.lane === 'improve';
  const topCol = isImprove ? pal.crateImproveTop : pal.crateBuildTop;
  const frontCol = isImprove ? pal.crateImproveFront : pal.crateBuildFront;
  const rightCol = isImprove ? pal.crateImproveRight : pal.crateBuildRight;

  drawIsoBox(ctx, proj, u, v, cz, CRATE_DU, CRATE_DV, CRATE_DZ, {
    top: topCol,
    front: frontCol,
    right: rightCol,
    stroke: crate.selected ? pal.accent : 'rgba(15, 23, 42, 0.25)',
    rim: pal.crateRim,
  });

  // Packing tape stripe across top face
  fillPoly(
    ctx,
    [
      proj.p(u + CRATE_DU * 0.36, v, cz + CRATE_DZ + 0.005),
      proj.p(u + CRATE_DU * 0.64, v, cz + CRATE_DZ + 0.005),
      proj.p(u + CRATE_DU * 0.64, v + CRATE_DV, cz + CRATE_DZ + 0.005),
      proj.p(u + CRATE_DU * 0.36, v + CRATE_DV, cz + CRATE_DZ + 0.005),
    ],
    'rgba(255, 255, 255, 0.26)',
  );

  // Stencil #number label on front face
  const fCenter = proj.p(u + CRATE_DU * 0.5, v + CRATE_DV, cz + CRATE_DZ * 0.52);
  ctx.save();
  ctx.font = `900 ${Math.max(8, Math.round(10.5 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = pal.crateText;
  ctx.fillText(`#${crate.number}`, fCenter.x, fCenter.y);
  ctx.restore();

  // Checkmark seal on dispatched live crates
  if (crate.stage === 'live') {
    const badge = proj.p(u + CRATE_DU * 0.5, v + CRATE_DV * 0.5, cz + CRATE_DZ + 0.02);
    ctx.save();
    ctx.beginPath();
    ctx.arc(badge.x, badge.y, Math.max(4.5, 6.2 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = pal.success;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, 1.8 * proj.scale);
    ctx.beginPath();
    ctx.moveTo(badge.x - 2.6 * proj.scale, badge.y);
    ctx.lineTo(badge.x - 0.6 * proj.scale, badge.y + 2.2 * proj.scale);
    ctx.lineTo(badge.x + 3.0 * proj.scale, badge.y - 2.0 * proj.scale);
    ctx.stroke();
    ctx.restore();
  }

  // Corner status beacon LED dome on top-right
  const ledCol = ledColorFor(crate.ledKind, pal);
  const ledPos = proj.p(u + CRATE_DU - 0.14, v + CRATE_DV - 0.18, cz + CRATE_DZ + 0.02);
  const ledPulse = 0.6 + 0.4 * Math.sin(timeSec * 5 + crate.number);
  ctx.save();
  ctx.beginPath();
  ctx.arc(ledPos.x, ledPos.y, Math.max(2.6, 3.4 * proj.scale), 0, Math.PI * 2);
  ctx.fillStyle = ledCol;
  ctx.globalAlpha = crate.stage === 'working' ? 0.75 + 0.25 * ledPulse : 1;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.lineWidth = 0.7;
  ctx.stroke();
  ctx.restore();

  // Bounding hit-box for pointer selection
  const pTL = proj.p(u, v, cz + CRATE_DZ);
  const pBR = proj.p(u + CRATE_DU, v + CRATE_DV, cz);
  const pBL = proj.p(u, v + CRATE_DV, cz);
  const pTR = proj.p(u + CRATE_DU, v, cz + CRATE_DZ);
  const minX = Math.min(pTL.x, pBL.x) - 3;
  const maxX = Math.max(pBR.x, pTR.x) + 3;
  const minY = Math.min(pTL.y, pTR.y) - 3;
  const maxY = Math.max(pBR.y, pBL.y) + 3;
  hitTargets.push({
    kind: 'crate',
    id: crate.itemId,
    label: `#${crate.number} (${crate.lane}) · ${crate.title}`,
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
  });
};

const drawGantryAndArms = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  model: IsoSceneModel,
  timeSec: number,
): void => {
  // Overhead steel crane rail mounted high along upper back wall so no Momonga worker is ever occluded
  const railV = 0.44;
  const gantryZ = 3.5;
  drawIsoBox(ctx, proj, 5.05, railV, gantryZ, 9.95, 0.28, 0.24, {
    top: pal.hazardYellow,
    front: pal.beamFront,
    right: pal.beamRight,
    rim: pal.crateRim,
  });
  for (const gu of [5.12, 9.88, 14.68]) {
    drawIsoBox(ctx, proj, gu, 0.16, gantryZ + 0.04, 0.22, railV - 0.1, 0.16, {
      top: pal.beamTop,
      front: pal.beamFront,
      right: pal.beamRight,
    });
  }

  // Pedestal-mounted articulated 3D robotic arms (KUKA/FANUC style) between workbench and conveyor
  model.bays.forEach((bay, idx) => {
    const baseU = bay.u - 0.48;
    const baseV = 3.36;
    const active = bay.busy && !bay.paused && !model.halted;

    // Grounded heavy base plinth + rotary turret housing
    drawIsoBox(ctx, proj, baseU - 0.26, baseV - 0.22, 0, 0.52, 0.44, 0.28, {
      top: pal.beamTop,
      front: pal.beamFront,
      right: pal.beamRight,
      rim: pal.crateRim,
    });
    drawIsoBox(ctx, proj, baseU - 0.17, baseV - 0.14, 0.28, 0.34, 0.28, 0.36, {
      top: tintHex(bay.color, 0.25),
      front: bay.color,
      right: shadeHex(bay.color, 0.68),
    });

    const sway = active ? Math.sin(timeSec * 4.8 + idx * 1.9) * 0.16 : 0;
    const shoulder = proj.p(baseU, baseV, 0.62);
    const elbow = active
      ? proj.p(baseU + 0.18 + sway * 0.5, baseV + 0.45, 2.02 + Math.sin(timeSec * 6.5 + idx) * 0.08)
      : proj.p(baseU - 0.08, baseV + 0.14, 1.56);
    const tip = active
      ? proj.p(bay.u + sway * 0.4, BELT_V_START + 0.9, 1.92 + Math.sin(timeSec * 7.8 + idx) * 0.06)
      : proj.p(baseU + 0.16, baseV + 0.38, 1.18);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Dark industrial arm outline for depth pop
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.6)';
    ctx.lineWidth = Math.max(5.0, 8.2 * proj.scale);
    ctx.beginPath();
    ctx.moveTo(shoulder.x, shoulder.y);
    ctx.lineTo(elbow.x, elbow.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();

    // Painted arm segments
    ctx.strokeStyle = bay.busy ? bay.color : pal.beamTop;
    ctx.lineWidth = Math.max(2.8, 4.9 * proj.scale);
    ctx.stroke();

    // Joint pins at shoulder & elbow
    for (const pt of [shoulder, elbow]) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(2.4, 3.8 * proj.scale), 0, Math.PI * 2);
      ctx.fillStyle = pal.hazardYellow;
      ctx.fill();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }

    // Welding/assembly nozzle head
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, Math.max(2.2, 3.0 * proj.scale), 0, Math.PI * 2);
    ctx.fillStyle = active ? '#fef08a' : pal.beamRight;
    ctx.fill();

    // Welding sparks when actively working
    if (active) {
      const sparkGlow = ctx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, Math.max(13, 24 * proj.scale));
      sparkGlow.addColorStop(0, 'rgba(255, 251, 204, 0.95)');
      sparkGlow.addColorStop(0.35, 'rgba(56, 189, 248, 0.58)');
      sparkGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = sparkGlow;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, Math.max(13, 24 * proj.scale), 0, Math.PI * 2);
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
        ctx.arc(sx, sy, Math.max(1.2, 2.0 * proj.scale * (1 - life * 0.5)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  });
};

const QA_U0 = 15.22;
const QA_U1 = 18.74;
const QA_V0 = 4.02;
const QA_V1 = 6.26;
const QA_Z_TOP = 2.75;

const drawQaChamberBack = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
): void => {
  // Back frame columns
  drawIsoBox(ctx, proj, QA_U0, QA_V0, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U1 - 0.16, QA_V0, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  // Translucent back glass wall
  fillPoly(
    ctx,
    [proj.p(QA_U0 + 0.16, QA_V0 + 0.08, 0.9), proj.p(QA_U1 - 0.16, QA_V0 + 0.08, 0.9), proj.p(QA_U1 - 0.16, QA_V0 + 0.08, QA_Z_TOP - 0.14), proj.p(QA_U0 + 0.16, QA_V0 + 0.08, QA_Z_TOP - 0.14)],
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

  // Animated laser scanner sheet sweeping inside booth when reviewing crates
  if (model.reviewTotal > 0 && !model.halted) {
    const scanFrac = 0.5 + 0.5 * Math.sin(timeSec * 3.1);
    const su = QA_U0 + 0.35 + scanFrac * (QA_U1 - QA_U0 - 0.7);
    const beamPts = [proj.p(su, QA_V0 + 0.18, QA_Z_TOP - 0.2), proj.p(su, QA_V1 - 0.18, QA_Z_TOP - 0.2), proj.p(su, QA_V1 - 0.18, BELT_Z_TOP), proj.p(su, QA_V0 + 0.18, BELT_Z_TOP)];
    ctx.save();
    fillPoly(ctx, beamPts, gateColor + '36');
    ctx.beginPath();
    const la = proj.p(su, QA_V0 + 0.18, BELT_Z_TOP);
    const lb = proj.p(su, QA_V1 - 0.18, BELT_Z_TOP);
    ctx.moveTo(la.x, la.y);
    ctx.lineTo(lb.x, lb.y);
    ctx.strokeStyle = gateColor;
    ctx.lineWidth = Math.max(1.5, 2.2 * proj.scale);
    ctx.stroke();
    ctx.restore();
  }

  // Front glass panel + glare streak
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
      proj.p(QA_U0 + 0.55, QA_V1 - 0.03, QA_Z_TOP - 0.16),
      proj.p(QA_U0 + 1.12, QA_V1 - 0.03, QA_Z_TOP - 0.16),
      proj.p(QA_U0 + 0.65, QA_V1 - 0.03, 0.96),
      proj.p(QA_U0 + 0.28, QA_V1 - 0.03, 0.96),
    ],
    pal.glassGlare,
  );
  strokePoly(ctx, frontGlass, pal.glassStroke, Math.max(0.9, 1.3 * proj.scale));

  // Front frame corner posts + roof header frame + QA status bar
  drawIsoBox(ctx, proj, QA_U0, QA_V1 - 0.16, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U1 - 0.16, QA_V1 - 0.16, 0, 0.16, 0.16, QA_Z_TOP, { top: pal.beamTop, front: pal.beamFront, right: pal.beamRight });
  drawIsoBox(ctx, proj, QA_U0 - 0.06, QA_V0 - 0.04, QA_Z_TOP - 0.16, QA_U1 - QA_U0 + 0.12, QA_V1 - QA_V0 + 0.08, 0.22, {
    top: pal.beamTop,
    front: pal.beamFront,
    right: pal.beamRight,
    rim: pal.crateRim,
  });

  // Glowing QA header status strip
  fillPoly(
    ctx,
    [
      proj.p(QA_U0 + 0.28, QA_V1 + 0.05, QA_Z_TOP - 0.11),
      proj.p(QA_U1 - 0.28, QA_V1 + 0.05, QA_Z_TOP - 0.11),
      proj.p(QA_U1 - 0.28, QA_V1 + 0.05, QA_Z_TOP + 0.02),
      proj.p(QA_U0 + 0.28, QA_V1 + 0.05, QA_Z_TOP + 0.02),
    ],
    gateColor,
  );

  // Roof badge text
  const qaTitlePos = proj.p((QA_U0 + QA_U1) * 0.5, (QA_V0 + QA_V1) * 0.5, QA_Z_TOP + 0.16);
  ctx.save();
  ctx.font = `800 ${Math.max(7.5, Math.round(9.2 * proj.scale))}px "SF Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = pal.textPrimary;
  ctx.fillText(model.gateOpen ? 'QA · OPEN' : `QA · ${model.eligibleReviewCount}/${model.reviewTotal}`, qaTitlePos.x, qaTitlePos.y);
  ctx.restore();

  // Hydraulic Physical Lifting Barrier Gate at u = 18.88
  const pivotU = 18.92;
  const pivotV = 3.92;
  drawIsoBox(ctx, proj, pivotU - 0.16, pivotV - 0.18, 0, 0.34, 0.34, 1.48, {
    top: pal.hazardYellow,
    front: pal.hazardDark,
    right: '#0f172a',
    rim: pal.crateRim,
  });

  // Articulated striped barrier boom pivoting along +v (0 = closed flat across belt, negative = lifted upward)
  const pivotPt = proj.p(pivotU, pivotV + 0.16, 1.38);
  const boomLen = 2.48;
  const dvEnd = Math.cos(gateAngleRad) * boomLen;
  const dzEnd = -Math.sin(gateAngleRad) * boomLen;
  const tipPt = proj.p(pivotU, pivotV + 0.16 + dvEnd, 1.38 + dzEnd);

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

const drawDispatchPalletProps = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
): void => {
  // 3D wooden slatted shipping pallet behind outbound conveyor
  const pu = 20.15;
  const pv = 1.95;
  drawIsoBox(ctx, proj, pu, pv, 0, 2.85, 1.55, 0.14, {
    top: pal.palletTop,
    front: pal.palletFront,
    right: pal.palletRight,
  });
  for (let su = pu + 0.12; su < pu + 2.75; su += 0.56) {
    drawIsoBox(ctx, proj, su, pv + 0.04, 0.14, 0.42, 1.47, 0.08, {
      top: tintHex(pal.palletTop, 0.08),
      front: pal.palletFront,
      right: pal.palletRight,
    });
  }
  // Stacked outbound cardboard cartons on pallet for warehouse depth
  drawIsoBox(ctx, proj, pu + 0.25, pv + 0.22, 0.22, 0.92, 0.88, 0.68, {
    top: pal.propBoxTop,
    front: pal.propBoxFront,
    right: pal.propBoxRight,
    rim: pal.crateRim,
  });
  drawIsoBox(ctx, proj, pu + 1.32, pv + 0.26, 0.22, 0.88, 0.84, 0.56, {
    top: pal.propBoxTop,
    front: pal.propBoxFront,
    right: pal.propBoxRight,
    rim: pal.crateRim,
  });
  drawIsoBox(ctx, proj, pu + 0.58, pv + 0.34, 0.9, 0.78, 0.72, 0.5, {
    top: tintHex(pal.propBoxTop, 0.12),
    front: pal.propBoxFront,
    right: pal.propBoxRight,
    rim: pal.crateRim,
  });
};

const drawOverflowTag = (
  ctx: CanvasRenderingContext2D,
  proj: IsoProjector,
  pal: IsoThemePalette,
  u: number,
  extra: number,
): void => {
  if (extra <= 0) return;
  const pos = proj.p(u, 4.15, 2.25);
  ctx.save();
  const w = Math.max(28, 34 * proj.scale);
  const h = Math.max(16, 18 * proj.scale);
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

    // Top-center floating alert plaque so all Momonga operators & crates remain 100% visible
    const bx = proj.width * 0.5;
    const by = 24;
    const bw = 204;
    const bh = 28;
    ctx.save();
    drawRoundedRect(ctx, bx - bw * 0.5, by - bh * 0.5, bw, bh, 8);
    ctx.fillStyle = 'rgba(15, 23, 36, 0.94)';
    ctx.fill();
    ctx.strokeStyle = pal.warning;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = '800 11.5px "SF Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.warning;
    ctx.fillText('⚠  LINE HALTED', bx, by + 0.5);
    ctx.restore();
  }

  // Bottom HUD strip
  ctx.save();
  ctx.font = '700 10px "SF Mono", Menlo, monospace';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = model.halted ? pal.warning : pal.hudMuted;
  ctx.textAlign = 'left';
  ctx.fillText(
    model.halted
      ? 'CONVEYOR STOPPED · CLICK RESUME LINE TO FEED'
      : 'CLICK ANY OPERATOR OR CRATE TO FILTER / INSPECT',
    14,
    proj.height - 8,
  );
  ctx.textAlign = 'right';
  ctx.fillStyle = model.gateOpen ? pal.success : model.eligibleReviewCount > 0 ? pal.warning : pal.error;
  ctx.fillText(
    model.gateOpen ? 'QA GATE: OPEN' : `QA GATE: ${model.eligibleReviewCount}/${model.reviewTotal} READY`,
    proj.width - 14,
    proj.height - 8,
  );
  ctx.restore();
};

// ---------------- Persistent Canvas Lifecycle & Smooth Animation Loop ----------------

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
    return { update: () => {}, setCollapsed: () => {}, destroy: () => {} };
  }

  let destroyed = false;
  let collapsed = false;
  let rafId: number | undefined;
  let lastTs = performance.now();
  let timeSec = 0;
  let beltOffset = 0;
  let gateAngleRad = -1.24; // open (-71 deg)
  let currentModel: IsoSceneModel | undefined;
  let hitTargets: IsoHitTarget[] = [];
  let hoverTarget: IsoHitTarget | undefined;
  const cratePositions = new Map<string, { u: number; v: number; z: number }>();

  const prefersReduced =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const resizeCanvas = (): { w: number; h: number } => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || canvas.clientWidth || 1200));
    const h = Math.max(200, Math.round(rect.height || canvas.clientHeight || 320));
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

  const renderFrame = (dt: number): void => {
    if (destroyed || collapsed || !currentModel) return;
    const { w, h } = resizeCanvas();
    const pal = selectIsoThemePalette(detectDarkTheme());
    const proj = createIsoProjector(w, h);

    if (!prefersReduced) {
      timeSec += dt;
      if (currentModel.activeBelt) beltOffset += dt * 1.15;
    }

    // Smooth hydraulic barrier gate angle
    const targetGateAngle = currentModel.gateOpen ? -1.24 : 0;
    const gateLerp = prefersReduced ? 1 : Math.min(1, dt * 8);
    gateAngleRad += (targetGateAngle - gateAngleRad) * gateLerp;

    // Smooth crate position interpolation across stations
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

    // Backdrop radial vignette
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.1, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    bg.addColorStop(0, pal.backdropInner);
    bg.addColorStop(1, pal.backdropOuter);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const nextHits: IsoHitTarget[] = [];
    const hoverKey = hoverTarget ? `${hoverTarget.kind}:${hoverTarget.id}` : undefined;

    drawFloorSlabAndZones(ctx, proj, pal, currentModel);
    drawWallsAndFixtures(ctx, proj, pal, currentModel, timeSec);
    drawDispatchPalletProps(ctx, proj, pal);
    drawOperatorBays(ctx, proj, pal, currentModel, nextHits, hoverKey, timeSec);
    drawConveyorBelt(ctx, proj, pal, currentModel, beltOffset);
    drawIntakeHopper(
      ctx,
      proj,
      pal,
      currentModel.crates.some((c) => c.stage === 'intake'),
    );
    drawQaChamberBack(ctx, proj, pal);

    // Draw all crates sorted ascending by interpolated u (front conveyor lane)
    const sortedCrates = [...currentModel.crates].sort((a, b) => {
      const pa = cratePositions.get(a.itemId)?.u ?? a.u;
      const pb = cratePositions.get(b.itemId)?.u ?? b.u;
      return pa - pb;
    });
    for (const c of sortedCrates) {
      const pos = cratePositions.get(c.itemId) ?? { u: c.u, v: c.v, z: c.z };
      drawIsoCrate(ctx, proj, pal, c, pos.u, pos.v, pos.z, nextHits, hoverKey === `crate:${c.itemId}`, timeSec);
    }

    drawOverflowTag(ctx, proj, pal, 1.4, currentModel.overflow.intake);
    drawOverflowTag(ctx, proj, pal, 10.0, currentModel.overflow.working);
    drawOverflowTag(ctx, proj, pal, 15.6, currentModel.overflow.review);
    drawOverflowTag(ctx, proj, pal, 22.7, currentModel.overflow.live);

    drawQaChamberFrontAndGate(ctx, proj, pal, currentModel, gateAngleRad, timeSec);
    drawGantryAndArms(ctx, proj, pal, currentModel, timeSec);
    drawHudAndHaltedBanner(ctx, proj, pal, currentModel, timeSec);

    hitTargets = nextHits;
  };

  const tick = (now: number): void => {
    if (destroyed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    if (!collapsed && !document.hidden) {
      renderFrame(dt);
    }
    rafId = window.requestAnimationFrame(tick);
  };

  const handlePointerMove = (ev: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestIsoTarget(hitTargets, ev.clientX - rect.left, ev.clientY - rect.top);
    hoverTarget = hit;
    canvas.style.cursor = hit ? 'pointer' : 'default';
    canvas.title = hit ? hit.label : '';
  };

  const handlePointerLeave = (): void => {
    hoverTarget = undefined;
    canvas.style.cursor = 'default';
    canvas.title = '';
  };

  const handleClick = (ev: MouseEvent): void => {
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestIsoTarget(hitTargets, ev.clientX - rect.left, ev.clientY - rect.top);
    if (!hit) return;
    if (hit.kind === 'crate') callbacks.onSelectItem(hit.id);
    else callbacks.onToggleBotFilter(hit.id);
  };

  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerleave', handlePointerLeave);
  canvas.addEventListener('click', handleClick);

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (!destroyed && !collapsed) renderFrame(0);
        })
      : undefined;
  resizeObserver?.observe(canvas);

  rafId = window.requestAnimationFrame(tick);

  return {
    update: (snapshot, state) => {
      currentModel = buildIsoSceneModel(snapshot, state);
      if (!collapsed) renderFrame(0);
    },
    setCollapsed: (nextCollapsed) => {
      collapsed = nextCollapsed;
      if (!collapsed && currentModel) renderFrame(0);
    },
    destroy: () => {
      destroyed = true;
      if (rafId !== undefined) window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
      canvas.removeEventListener('click', handleClick);
    },
  };
};

