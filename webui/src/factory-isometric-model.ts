import type { FactoryBoardState } from './factory-board.ts';
import type {
  FactoryItem,
  FactoryLane,
  FactoryStage,
  FactoryStatusSnapshot,
} from './types.ts';

export type IsoVec3 = {
  readonly u: number;
  readonly v: number;
  readonly z: number;
};

export type IsoPoint2D = {
  readonly x: number;
  readonly y: number;
};

export type IsoProjector = {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly originX: number;
  readonly originY: number;
  p(u: number, v: number, z: number): IsoPoint2D;
};

export type IsoHitTarget = {
  readonly kind: 'crate' | 'bay';
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};

export type IsoBayModel = {
  readonly botId: string;
  readonly botName: string;
  readonly role: string;
  readonly u: number;
  readonly v: number;
  readonly color: string;
  readonly busy: boolean;
  readonly paused: boolean;
  readonly progressPct: number;
  readonly activeItemNumber?: number | undefined;
  readonly activeSubStage?: string | undefined;
  readonly completedCount: number;
  readonly selected: boolean;
};

export type IsoLedKind = 'accent' | 'success' | 'warning' | 'error';

export type IsoCrateModel = {
  readonly itemId: string;
  readonly number: number;
  readonly lane: FactoryLane;
  readonly stage: FactoryStage;
  readonly title: string;
  readonly u: number;
  readonly v: number;
  readonly z: number;
  readonly ledKind: IsoLedKind;
  readonly selected: boolean;
  readonly passed: boolean;
  readonly hasConflict: boolean;
};

export type IsoSceneModel = {
  readonly halted: boolean;
  readonly activeBelt: boolean;
  readonly gateOpen: boolean;
  readonly reviewTotal: number;
  readonly eligibleReviewCount: number;
  readonly stationTitles: Readonly<Record<FactoryStage, string>>;
  readonly bays: readonly IsoBayModel[];
  readonly extraBays: number;
  readonly crates: readonly IsoCrateModel[];
  readonly overflow: Readonly<Record<FactoryStage, number>>;
};

export type IsoThemePalette = {
  readonly isDark: boolean;
  readonly backdropInner: string;
  readonly backdropOuter: string;
  readonly slabShadow: string;
  readonly floorTop: string;
  readonly floorTopAlt: string;
  readonly floorTileLine: string;
  readonly slabFront: string;
  readonly slabRight: string;
  readonly slabLip: string;
  readonly backWall: string;
  readonly backWallRib: string;
  readonly backWallTop: string;
  readonly sideWall: string;
  readonly sideWallTop: string;
  readonly windowFrame: string;
  readonly windowSkyTop: string;
  readonly windowSkyBottom: string;
  readonly windowGlare: string;
  readonly windowSpill: string;
  readonly beamTop: string;
  readonly beamFront: string;
  readonly beamRight: string;
  readonly pipeTop: string;
  readonly pipeFront: string;
  readonly pipeAccent: string;
  readonly deskTop: string;
  readonly deskFront: string;
  readonly deskRight: string;
  readonly deskDark: string;
  readonly monitorFrame: string;
  readonly monitorScreenOff: string;
  readonly monitorScreenOn: string;
  readonly monitorLine: string;
  readonly beltTop: string;
  readonly beltChevron: string;
  readonly beltFrameTop: string;
  readonly beltFrameFront: string;
  readonly beltFrameRight: string;
  readonly beltLeg: string;
  readonly rollerFill: string;
  readonly rollerRim: string;
  readonly motorTop: string;
  readonly motorFront: string;
  readonly motorRight: string;
  readonly hazardYellow: string;
  readonly hazardDark: string;
  readonly hopperTop: string;
  readonly hopperFront: string;
  readonly hopperRight: string;
  readonly crateImproveTop: string;
  readonly crateImproveFront: string;
  readonly crateImproveRight: string;
  readonly crateBuildTop: string;
  readonly crateBuildFront: string;
  readonly crateBuildRight: string;
  readonly crateRim: string;
  readonly crateText: string;
  readonly glassFill: string;
  readonly glassStroke: string;
  readonly glassGlare: string;
  readonly shutterFill: string;
  readonly shutterSlat: string;
  readonly palletTop: string;
  readonly palletFront: string;
  readonly palletRight: string;
  readonly propBoxTop: string;
  readonly propBoxFront: string;
  readonly propBoxRight: string;
  readonly textPrimary: string;
  readonly textMuted: string;
  readonly badgeBg: string;
  readonly badgeBorder: string;
  readonly accent: string;
  readonly success: string;
  readonly warning: string;
  readonly error: string;
  readonly hudText: string;
  readonly hudMuted: string;
  readonly zoneTintIntake: string;
  readonly zoneTintAssembly: string;
  readonly zoneTintQa: string;
  readonly zoneTintDispatch: string;
  readonly contactShadow: string;
};

// Isometric-oblique 3/4 dimetric projection basis tuned for wide panoramic diorama.
// Positive axes: +u goes right (+56, +2.6), +v goes toward viewer-left (-18, +19.5), +z goes up (0, -23.5).
// Visible box faces: TOP (+z), FRONT (+v), RIGHT (+u). Painter's order: ascending v, ascending u, ascending z.
const BASIS_UX = 56;
const BASIS_UY = 2.6;
const BASIS_VX = -18;
const BASIS_VY = 19.5;
const BASIS_ZX = 0;
const BASIS_ZY = -23.5;

const WORLD_MIN_U = -0.42;
const WORLD_MAX_U = 24.3;
const WORLD_MIN_V = -0.45;
const WORLD_MAX_V = 7.9;
const WORLD_MIN_Z = -0.62;
const WORLD_MAX_Z = 4.35;

export const BELT_U_START = 0.75;
export const BELT_U_END = 22.85;
export const BELT_V_START = 4.28;
export const BELT_V_END = 6.08;
export const BELT_Z_TOP = 0.92;
export const CRATE_DU = 0.9;
export const CRATE_DV = 1.06;
export const CRATE_DZ = 0.94;

const BOT_COLORS = [
  '#5b8cff',
  '#9c6bff',
  '#19c28a',
  '#f5a524',
  '#f060a8',
  '#22c5e0',
  '#fb7c3c',
  '#7c85ff',
] as const;

const colorForBot = (name: string): string => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return BOT_COLORS[Math.abs(hash) % BOT_COLORS.length] ?? '#5b8cff';
};

export const createIsoProjector = (width: number, height: number): IsoProjector => {
  const safeW = Math.max(120, width);
  const safeH = Math.max(120, height);
  const rawProject = (u: number, v: number, z: number): IsoPoint2D => ({
    x: u * BASIS_UX + v * BASIS_VX + z * BASIS_ZX,
    y: u * BASIS_UY + v * BASIS_VY + z * BASIS_ZY,
  });

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const u of [WORLD_MIN_U, WORLD_MAX_U]) {
    for (const v of [WORLD_MIN_V, WORLD_MAX_V]) {
      for (const z of [WORLD_MIN_Z, WORLD_MAX_Z]) {
        const pt = rawProject(u, v, z);
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
  }
  const rawW = maxX - minX;
  const rawH = maxY - minY;
  const padX = safeW * 0.032;
  const padTop = safeH * 0.04;
  const padBottom = Math.max(20, safeH * 0.085);
  const scale = Math.min((safeW - padX * 2) / rawW, (safeH - padTop - padBottom) / rawH);
  const drawW = rawW * scale;
  const drawH = rawH * scale;
  const originX = (safeW - drawW) / 2 - minX * scale;
  const originY = padTop + (safeH - padTop - padBottom - drawH) / 2 - minY * scale;

  return {
    width: safeW,
    height: safeH,
    scale,
    originX,
    originY,
    p: (u: number, v: number, z: number): IsoPoint2D => ({
      x: originX + (u * BASIS_UX + v * BASIS_VX + z * BASIS_ZX) * scale,
      y: originY + (u * BASIS_UY + v * BASIS_VY + z * BASIS_ZY) * scale,
    }),
  };
};

export const selectIsoThemePalette = (isDark: boolean): IsoThemePalette =>
  isDark
    ? {
        isDark: true,
        backdropInner: '#182130',
        backdropOuter: '#0b1018',
        slabShadow: 'rgba(0, 0, 0, 0.56)',
        floorTop: '#263042',
        floorTopAlt: '#2b364a',
        floorTileLine: 'rgba(148, 163, 184, 0.14)',
        slabFront: '#1a2332',
        slabRight: '#121824',
        slabLip: '#3d4d66',
        backWall: '#202a3b',
        backWallRib: '#2c3950',
        backWallTop: '#35445e',
        sideWall: '#1a2232',
        sideWallTop: '#2f3d55',
        windowFrame: '#111824',
        windowSkyTop: '#1d3c63',
        windowSkyBottom: '#356594',
        windowGlare: 'rgba(186, 230, 253, 0.22)',
        windowSpill: 'rgba(96, 165, 250, 0.08)',
        beamTop: '#4c5c75',
        beamFront: '#334156',
        beamRight: '#212b3b',
        pipeTop: '#566982',
        pipeFront: '#3a4a60',
        pipeAccent: '#d97706',
        deskTop: '#3c4a60',
        deskFront: '#283345',
        deskRight: '#1c2433',
        deskDark: '#141a24',
        monitorFrame: '#0f172a',
        monitorScreenOff: '#1e293b',
        monitorScreenOn: '#0ea5e9',
        monitorLine: 'rgba(224, 242, 254, 0.8)',
        beltTop: '#1b222c',
        beltChevron: 'rgba(148, 163, 184, 0.36)',
        beltFrameTop: '#4a5a73',
        beltFrameFront: '#2d3a4e',
        beltFrameRight: '#1d2636',
        beltLeg: '#263244',
        rollerFill: '#64748b',
        rollerRim: '#1e293b',
        motorTop: '#3b82f6',
        motorFront: '#2563eb',
        motorRight: '#1d4ed8',
        hazardYellow: '#f5b014',
        hazardDark: '#181c22',
        hopperTop: '#64748b',
        hopperFront: '#475569',
        hopperRight: '#334155',
        crateImproveTop: '#f8be4a',
        crateImproveFront: '#d99116',
        crateImproveRight: '#a6680a',
        crateBuildTop: '#5ba2f8',
        crateBuildFront: '#2b70d6',
        crateBuildRight: '#1e4ea1',
        crateRim: 'rgba(255, 255, 255, 0.28)',
        crateText: '#0f172a',
        glassFill: 'rgba(125, 211, 252, 0.14)',
        glassStroke: 'rgba(186, 230, 253, 0.56)',
        glassGlare: 'rgba(255, 255, 255, 0.18)',
        shutterFill: '#293548',
        shutterSlat: '#3b4a62',
        palletTop: '#a47548',
        palletFront: '#7c5530',
        palletRight: '#5e3e22',
        propBoxTop: '#c2925e',
        propBoxFront: '#9c7143',
        propBoxRight: '#78542e',
        textPrimary: '#f1f5f9',
        textMuted: '#94a3b8',
        badgeBg: 'rgba(15, 23, 36, 0.9)',
        badgeBorder: 'rgba(148, 163, 184, 0.3)',
        accent: '#38bdf8',
        success: '#34d399',
        warning: '#fbbf24',
        error: '#f87171',
        hudText: 'rgba(226, 232, 240, 0.8)',
        hudMuted: 'rgba(148, 163, 184, 0.72)',
        zoneTintIntake: 'rgba(248, 113, 113, 0.08)',
        zoneTintAssembly: 'rgba(56, 189, 248, 0.07)',
        zoneTintQa: 'rgba(251, 191, 36, 0.1)',
        zoneTintDispatch: 'rgba(52, 211, 153, 0.09)',
        contactShadow: 'rgba(0, 0, 0, 0.42)',
      }
    : {
        isDark: false,
        backdropInner: '#eef3f9',
        backdropOuter: '#d5dfec',
        slabShadow: 'rgba(30, 41, 59, 0.24)',
        floorTop: '#dde4ed',
        floorTopAlt: '#d4dde8',
        floorTileLine: 'rgba(71, 85, 105, 0.16)',
        slabFront: '#b3c0d1',
        slabRight: '#94a3b8',
        slabLip: '#f8fafc',
        backWall: '#cbd5e1',
        backWallRib: '#dbe3ee',
        backWallTop: '#e2e8f0',
        sideWall: '#bcc7d6',
        sideWallTop: '#dbe4ee',
        windowFrame: '#475569',
        windowSkyTop: '#60a5fa',
        windowSkyBottom: '#e0f2fe',
        windowGlare: 'rgba(255, 255, 255, 0.55)',
        windowSpill: 'rgba(255, 250, 220, 0.26)',
        beamTop: '#7f91a8',
        beamFront: '#5a6b82',
        beamRight: '#3e4d63',
        pipeTop: '#94a3b8',
        pipeFront: '#64748b',
        pipeAccent: '#ea580c',
        deskTop: '#e2e8f0',
        deskFront: '#cbd5e1',
        deskRight: '#94a3b8',
        deskDark: '#475569',
        monitorFrame: '#334155',
        monitorScreenOff: '#64748b',
        monitorScreenOn: '#0284c7',
        monitorLine: 'rgba(240, 249, 255, 0.9)',
        beltTop: '#2e3846',
        beltChevron: 'rgba(203, 213, 225, 0.42)',
        beltFrameTop: '#8899af',
        beltFrameFront: '#64748b',
        beltFrameRight: '#475569',
        beltLeg: '#475569',
        rollerFill: '#cbd5e1',
        rollerRim: '#334155',
        motorTop: '#3b82f6',
        motorFront: '#2563eb',
        motorRight: '#1d4ed8',
        hazardYellow: '#f59e0b',
        hazardDark: '#1f2937',
        hopperTop: '#94a3b8',
        hopperFront: '#64748b',
        hopperRight: '#475569',
        crateImproveTop: '#fcd34d',
        crateImproveFront: '#f59e0b',
        crateImproveRight: '#b45309',
        crateBuildTop: '#93c5fd',
        crateBuildFront: '#3b82f6',
        crateBuildRight: '#1d4ed8',
        crateRim: 'rgba(255, 255, 255, 0.42)',
        crateText: '#0f172a',
        glassFill: 'rgba(56, 189, 248, 0.14)',
        glassStroke: 'rgba(2, 132, 199, 0.45)',
        glassGlare: 'rgba(255, 255, 255, 0.42)',
        shutterFill: '#94a3b8',
        shutterSlat: '#cbd5e1',
        palletTop: '#c49668',
        palletFront: '#9c7143',
        palletRight: '#78542e',
        propBoxTop: '#d6a976',
        propBoxFront: '#b38654',
        propBoxRight: '#8b653c',
        textPrimary: '#0f172a',
        textMuted: '#475569',
        badgeBg: 'rgba(255, 255, 255, 0.92)',
        badgeBorder: 'rgba(71, 85, 105, 0.28)',
        accent: '#0284c7',
        success: '#059669',
        warning: '#d97706',
        error: '#dc2626',
        hudText: 'rgba(15, 23, 42, 0.78)',
        hudMuted: 'rgba(51, 65, 85, 0.72)',
        zoneTintIntake: 'rgba(239, 68, 68, 0.08)',
        zoneTintAssembly: 'rgba(2, 132, 199, 0.07)',
        zoneTintQa: 'rgba(217, 119, 6, 0.1)',
        zoneTintDispatch: 'rgba(5, 150, 105, 0.09)',
        contactShadow: 'rgba(15, 23, 42, 0.22)',
      };

const isEligibleForRelease = (item: FactoryItem): boolean =>
  item.stage === 'review' && item.verificationPassed && !item.hasConflict;

const stationTitlesFor = (lane: FactoryBoardState['laneFilter']): Record<FactoryStage, string> => {
  if (lane === 'improve') {
    return {
      intake: 'DEFECT INTAKE',
      working: 'RULE FORGE',
      review: 'QA GATE',
      live: 'LIVE RULES',
    };
  }
  if (lane === 'build') {
    return {
      intake: 'WORK ORDERS',
      working: 'WORKTREE BAY',
      review: 'QA GATE',
      live: 'MERGED',
    };
  }
  return {
    intake: 'INTAKE BAY',
    working: 'ASSEMBLY LINE',
    review: 'QA GATE',
    live: 'DISPATCH',
  };
};

const ledKindForCrate = (item: FactoryItem, halted: boolean): IsoLedKind => {
  if (item.stage === 'live') return 'success';
  if (item.stage === 'review') {
    if (item.hasConflict) return 'warning';
    return item.verificationPassed ? 'success' : 'error';
  }
  if (item.stage === 'working') return halted ? 'warning' : 'accent';
  return item.lane === 'improve' ? 'warning' : 'accent';
};

export const buildIsoSceneModel = (
  snapshot: FactoryStatusSnapshot,
  state: FactoryBoardState,
): IsoSceneModel => {
  const halted = snapshot.pausedEffective;
  const filtered = snapshot.items.filter((item) => {
    if (state.laneFilter !== 'all' && item.lane !== state.laneFilter) return false;
    if (state.botFilterId !== undefined && item.assignedBotId !== state.botFilterId) return false;
    return true;
  });

  const byStage: Record<FactoryStage, FactoryItem[]> = {
    intake: [],
    working: [],
    review: [],
    live: [],
  };
  for (const item of filtered) {
    byStage[item.stage].push(item);
  }

  const visibleBots = snapshot.team.slice(0, 4);
  const extraBays = Math.max(0, snapshot.team.length - visibleBots.length);
  const bayAreaStart = 5.3;
  const bayAreaEnd = 14.7;
  const baySpan = bayAreaEnd - bayAreaStart;
  const bays: IsoBayModel[] = visibleBots.map((slot, idx) => {
    const slotCenter =
      visibleBots.length === 1
        ? bayAreaStart + baySpan * 0.5
        : bayAreaStart + ((idx + 0.5) / visibleBots.length) * baySpan;
    return {
      botId: slot.botId,
      botName: slot.botName,
      role: slot.role,
      u: slotCenter,
      v: 2.25,
      color: colorForBot(slot.botName),
      busy: slot.busy,
      paused: slot.paused,
      progressPct: Math.max(0, Math.min(100, slot.progressPct)),
      activeItemNumber: slot.activeItemNumber,
      activeSubStage: slot.activeSubStage,
      completedCount: slot.completedCount,
      selected: state.botFilterId === slot.botId,
    };
  });

  const crates: IsoCrateModel[] = [];
  const pushCrate = (item: FactoryItem, u: number): void => {
    crates.push({
      itemId: item.id,
      number: item.number,
      lane: item.lane,
      stage: item.stage,
      title: item.title,
      u,
      v: BELT_V_START + (BELT_V_END - BELT_V_START - CRATE_DV) * 0.5,
      z: BELT_Z_TOP,
      ledKind: ledKindForCrate(item, halted),
      selected: state.selectedItemId === item.id,
      passed: item.verificationPassed,
      hasConflict: item.hasConflict,
    });
  };

  // 01 INTAKE crates along belt left
  const intakeShown = byStage.intake.slice(0, 3);
  intakeShown.forEach((it, idx) => pushCrate(it, 3.65 - idx * 1.15));

  // 02 ASSEMBLY crates positioned directly in front of assigned bay when possible
  const workingShown = byStage.working.slice(0, 4);
  const usedWorkingU: number[] = [];
  workingShown.forEach((it, idx) => {
    const bay = bays.find((b) => b.botId === it.assignedBotId);
    let u = bay ? bay.u - CRATE_DU * 0.5 : 6.0 + idx * 2.15;
    while (usedWorkingU.some((prev) => Math.abs(prev - u) < 1.05)) {
      u = Math.min(13.6, u + 1.15);
    }
    usedWorkingU.push(u);
    pushCrate(it, u);
  });

  // 03 QA GATE crates centered cleanly inside glass chamber (zero pillar overlap)
  const reviewShown = byStage.review.slice(0, 3);
  reviewShown.forEach((it, idx) => pushCrate(it, 17.16 - idx * 0.98));

  // 04 DISPATCH outbound crates
  const liveShown = byStage.live.slice(0, 3);
  liveShown.forEach((it, idx) => pushCrate(it, 19.85 + idx * 1.06));

  const eligibleReviewCount = byStage.review.filter(isEligibleForRelease).length;
  const activeBelt = !halted && (byStage.intake.length > 0 || byStage.working.length > 0 || byStage.live.length > 0);
  const gateOpen = byStage.review.length === 0 && !halted;

  return {
    halted,
    activeBelt,
    gateOpen,
    reviewTotal: byStage.review.length,
    eligibleReviewCount,
    stationTitles: stationTitlesFor(state.laneFilter),
    bays,
    extraBays,
    crates,
    overflow: {
      intake: Math.max(0, byStage.intake.length - intakeShown.length),
      working: Math.max(0, byStage.working.length - workingShown.length),
      review: Math.max(0, byStage.review.length - reviewShown.length),
      live: Math.max(0, byStage.live.length - liveShown.length),
    },
  };
};

export const hitTestIsoTarget = (
  hitTargets: readonly IsoHitTarget[],
  x: number,
  y: number,
): IsoHitTarget | undefined => {
  for (let i = hitTargets.length - 1; i >= 0; i -= 1) {
    const t = hitTargets[i]!;
    if (x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h) {
      return t;
    }
  }
  return undefined;
};
