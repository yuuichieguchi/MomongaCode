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

export type IsoCamera = {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
};

export type IsoProjector = {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly baseScale: number;
  readonly zoom: number;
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
  readonly row: 'back' | 'front';
  readonly compact: boolean;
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

export type IsoCrateZone = 'belt' | 'rack' | 'pallet' | 'table' | 'spur';

export type IsoCrateModel = {
  readonly itemId: string;
  readonly item: FactoryItem;
  readonly number: number;
  readonly lane: FactoryLane;
  readonly stage: FactoryStage;
  readonly zone: IsoCrateZone;
  readonly title: string;
  readonly u: number;
  readonly v: number;
  readonly z: number;
  readonly ledKind: IsoLedKind;
  readonly selected: boolean;
  readonly matched: boolean;
  readonly passed: boolean;
  readonly hasConflict: boolean;
  readonly isLeadReview: boolean;
};

export type IsoSceneModel = {
  readonly halted: boolean;
  readonly activeBelt: boolean;
  readonly gateOpen: boolean;
  readonly reviewTotal: number;
  readonly eligibleReviewCount: number;
  readonly searchActive: boolean;
  readonly matchCount: number;
  readonly stationTitles: Readonly<Record<FactoryStage, string>>;
  readonly bays: readonly IsoBayModel[];
  readonly extraBays: number;
  readonly crates: readonly IsoCrateModel[];
  readonly counts: Readonly<Record<FactoryStage, number>>;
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
  readonly rackSteel: string;
  readonly rackShelf: string;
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

// Wide multi-aisle 2.5D dimetric world basis tuned for full-screen software factory viewport.
// Positive axes: +u goes right (+42, +6.2), +v goes front-left (-20, +19.2), +z goes up (0, -23.5).
// Visible box faces: TOP (+z), FRONT (+v), RIGHT (+u). Painter's order: ascending v, ascending u, ascending z.
const BASIS_UX = 42;
const BASIS_UY = 6.2;
const BASIS_VX = -20;
const BASIS_VY = 19.2;
const BASIS_ZX = 0;
const BASIS_ZY = -23.5;

export const WORLD_U = 28.0;
export const WORLD_V = 14.2;
const WORLD_MIN_U = -0.42;
const WORLD_MAX_U = 28.4;
const WORLD_MIN_V = -0.42;
const WORLD_MAX_V = 14.45;
const WORLD_MIN_Z = -0.62;
const WORLD_MAX_Z = 4.45;

export const BELT_U_START = 0.85;
export const BELT_U_END = 26.8;
export const BELT_V_START = 7.45;
export const BELT_V_END = 9.25;
export const BELT_Z_TOP = 0.92;

export const CRATE_DU = 0.9;
export const CRATE_DV = 1.06;
export const CRATE_DZ = 0.94;

export const QA_U0 = 18.0;
export const QA_U1 = 22.35;
export const QA_V0 = 1.6;
export const QA_V1 = 9.55;
export const QA_Z_TOP = 2.85;

// Anchor where the physical DOM `Release N` switch rides atop the 3D QA Gate archway.
export const QA_GATE_ANCHOR: IsoVec3 = { u: 21.85, v: 6.45, z: 3.55 };

export const DEFAULT_ISO_CAMERA: IsoCamera = { zoom: 1, panX: 0, panY: 0 };
export const MIN_ISO_ZOOM = 0.65;
export const MAX_ISO_ZOOM = 2.4;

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

export const createIsoProjector = (
  width: number,
  height: number,
  camera: IsoCamera = DEFAULT_ISO_CAMERA,
): IsoProjector => {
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
  const padX = safeW * 0.025;
  const padTop = safeH * 0.032;
  const padBottom = Math.max(28, safeH * 0.055);
  const baseScale = Math.min((safeW - padX * 2) / rawW, (safeH - padTop - padBottom) / rawH);
  const zoom = Math.max(MIN_ISO_ZOOM, Math.min(MAX_ISO_ZOOM, camera.zoom));
  const scale = baseScale * zoom;
  const baseDrawW = rawW * baseScale;
  const baseDrawH = rawH * baseScale;
  const baseOriginX = (safeW - baseDrawW) / 2 - minX * baseScale;
  const baseOriginY = padTop + (safeH - padTop - padBottom - baseDrawH) / 2 - minY * baseScale;
  const centerX = safeW * 0.5;
  const centerY = safeH * 0.5;
  const originX = centerX + (baseOriginX - centerX) * zoom + camera.panX;
  const originY = centerY + (baseOriginY - centerY) * zoom + camera.panY;

  return {
    width: safeW,
    height: safeH,
    scale,
    baseScale,
    zoom,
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
        backdropInner: '#172132',
        backdropOuter: '#090e16',
        slabShadow: 'rgba(0, 0, 0, 0.62)',
        floorTop: '#242f41',
        floorTopAlt: '#2a364a',
        floorTileLine: 'rgba(148, 163, 184, 0.12)',
        slabFront: '#182130',
        slabRight: '#101622',
        slabLip: '#3d4d66',
        backWall: '#1f293a',
        backWallRib: '#2b3850',
        backWallTop: '#35445e',
        sideWall: '#182130',
        sideWallTop: '#2f3d55',
        windowFrame: '#0f1622',
        windowSkyTop: '#1e3e66',
        windowSkyBottom: '#356898',
        windowGlare: 'rgba(186, 230, 253, 0.22)',
        windowSpill: 'rgba(96, 165, 250, 0.075)',
        beamTop: '#4c5d76',
        beamFront: '#324156',
        beamRight: '#202a3a',
        pipeTop: '#566982',
        pipeFront: '#394960',
        pipeAccent: '#d97706',
        deskTop: '#3c4b62',
        deskFront: '#283446',
        deskRight: '#1c2433',
        deskDark: '#141b26',
        monitorFrame: '#0f172a',
        monitorScreenOff: '#1e293b',
        monitorScreenOn: '#0ea5e9',
        monitorLine: 'rgba(224, 242, 254, 0.85)',
        beltTop: '#181f29',
        beltChevron: 'rgba(148, 163, 184, 0.36)',
        beltFrameTop: '#4b5c75',
        beltFrameFront: '#2c394d',
        beltFrameRight: '#1c2535',
        beltLeg: '#253143',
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
        rackSteel: '#3a4a62',
        rackShelf: '#2a3648',
        crateImproveTop: '#f8be4a',
        crateImproveFront: '#d99116',
        crateImproveRight: '#a6680a',
        crateBuildTop: '#5ba2f8',
        crateBuildFront: '#2b70d6',
        crateBuildRight: '#1e4ea1',
        crateRim: 'rgba(255, 255, 255, 0.28)',
        crateText: '#0f172a',
        glassFill: 'rgba(125, 211, 252, 0.11)',
        glassStroke: 'rgba(186, 230, 253, 0.5)',
        glassGlare: 'rgba(255, 255, 255, 0.15)',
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
        badgeBg: 'rgba(13, 20, 32, 0.92)',
        badgeBorder: 'rgba(148, 163, 184, 0.32)',
        accent: '#38bdf8',
        success: '#34d399',
        warning: '#fbbf24',
        error: '#f87171',
        hudText: 'rgba(226, 232, 240, 0.84)',
        hudMuted: 'rgba(148, 163, 184, 0.78)',
        zoneTintIntake: 'rgba(248, 113, 113, 0.065)',
        zoneTintAssembly: 'rgba(56, 189, 248, 0.055)',
        zoneTintQa: 'rgba(251, 191, 36, 0.085)',
        zoneTintDispatch: 'rgba(52, 211, 153, 0.075)',
        contactShadow: 'rgba(0, 0, 0, 0.44)',
      }
    : {
        isDark: false,
        backdropInner: '#eef3f9',
        backdropOuter: '#d4dfec',
        slabShadow: 'rgba(30, 41, 59, 0.24)',
        floorTop: '#dce4ed',
        floorTopAlt: '#d3dce8',
        floorTileLine: 'rgba(71, 85, 105, 0.14)',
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
        windowSpill: 'rgba(255, 250, 220, 0.24)',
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
        monitorLine: 'rgba(240, 249, 255, 0.92)',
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
        rackSteel: '#64748b',
        rackShelf: '#94a3b8',
        crateImproveTop: '#fcd34d',
        crateImproveFront: '#f59e0b',
        crateImproveRight: '#b45309',
        crateBuildTop: '#93c5fd',
        crateBuildFront: '#3b82f6',
        crateBuildRight: '#1d4ed8',
        crateRim: 'rgba(255, 255, 255, 0.44)',
        crateText: '#0f172a',
        glassFill: 'rgba(56, 189, 248, 0.12)',
        glassStroke: 'rgba(2, 132, 199, 0.45)',
        glassGlare: 'rgba(255, 255, 255, 0.4)',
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
        badgeBg: 'rgba(255, 255, 255, 0.94)',
        badgeBorder: 'rgba(71, 85, 105, 0.28)',
        accent: '#0284c7',
        success: '#059669',
        warning: '#d97706',
        error: '#dc2626',
        hudText: 'rgba(15, 23, 42, 0.82)',
        hudMuted: 'rgba(51, 65, 85, 0.74)',
        zoneTintIntake: 'rgba(239, 68, 68, 0.065)',
        zoneTintAssembly: 'rgba(2, 132, 199, 0.055)',
        zoneTintQa: 'rgba(217, 119, 6, 0.085)',
        zoneTintDispatch: 'rgba(5, 150, 105, 0.075)',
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
    intake: 'INTAKE YARD',
    working: 'ASSEMBLY HALL',
    review: 'QA CLEANROOM',
    live: 'DISPATCH DOCK',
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

export const matchesFactorySearch = (item: FactoryItem, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    `#${item.number}`,
    String(item.number),
    item.title,
    item.category,
    item.lane,
    item.branch ?? '',
    item.assignedBotName ?? '',
    item.description,
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
};

// Fixed physical coordinates for high-density multi-tier racks, staging tables, and shipping pallets.
const INTAKE_RACK_SLOTS: readonly { u: number; v: number; z: number }[] = [
  // Lower tier (back 3D steel rack)
  { u: 1.05, v: 2.05, z: 0.24 },
  { u: 2.2, v: 2.05, z: 0.24 },
  { u: 3.35, v: 2.05, z: 0.24 },
  { u: 4.5, v: 2.05, z: 0.24 },
  // Upper tier
  { u: 1.05, v: 2.05, z: 1.62 },
  { u: 2.2, v: 2.05, z: 1.62 },
  { u: 3.35, v: 2.05, z: 1.62 },
  { u: 4.5, v: 2.05, z: 1.62 },
  // Front receiving floor pallet
  { u: 1.2, v: 11.2, z: 0.22 },
  { u: 2.35, v: 11.2, z: 0.22 },
  { u: 3.5, v: 11.2, z: 0.22 },
  { u: 4.65, v: 11.2, z: 0.22 },
  { u: 1.2, v: 12.45, z: 0.22 },
  { u: 2.35, v: 12.45, z: 0.22 },
  { u: 3.5, v: 12.45, z: 0.22 },
];

const QA_CLEANROOM_SLOTS: readonly { u: number; v: number; z: number }[] = [
  // Back staging grid inside glass QA cleanroom (3 cols x 3 rows)
  { u: 18.4, v: 2.15, z: 0.85 },
  { u: 19.65, v: 2.15, z: 0.85 },
  { u: 20.9, v: 2.15, z: 0.85 },
  { u: 18.4, v: 3.6, z: 0.85 },
  { u: 19.65, v: 3.6, z: 0.85 },
  { u: 20.9, v: 3.6, z: 0.85 },
  { u: 18.4, v: 5.05, z: 0.85 },
  { u: 19.65, v: 5.05, z: 0.85 },
  { u: 20.9, v: 5.05, z: 0.85 },
  // Front QA quarantine pallet
  { u: 18.45, v: 11.25, z: 0.22 },
  { u: 19.7, v: 11.25, z: 0.22 },
  { u: 20.95, v: 11.25, z: 0.22 },
  { u: 18.45, v: 12.5, z: 0.22 },
];

const DISPATCH_PALLET_SLOTS: readonly { u: number; v: number; z: number }[] = [
  // Back shipping pallet (3 cols x 3 rows)
  { u: 23.35, v: 2.15, z: 0.22 },
  { u: 24.55, v: 2.15, z: 0.22 },
  { u: 25.75, v: 2.15, z: 0.22 },
  { u: 23.35, v: 3.55, z: 0.22 },
  { u: 24.55, v: 3.55, z: 0.22 },
  { u: 25.75, v: 3.55, z: 0.22 },
  { u: 23.35, v: 4.95, z: 0.22 },
  { u: 24.55, v: 4.95, z: 0.22 },
  { u: 25.75, v: 4.95, z: 0.22 },
  // Front shipping pallet (3 cols x 2 rows)
  { u: 23.35, v: 11.15, z: 0.22 },
  { u: 24.55, v: 11.15, z: 0.22 },
  { u: 25.75, v: 11.15, z: 0.22 },
  { u: 23.35, v: 12.45, z: 0.22 },
  { u: 24.55, v: 12.45, z: 0.22 },
  { u: 25.75, v: 12.45, z: 0.22 },
];

export const buildIsoSceneModel = (
  snapshot: FactoryStatusSnapshot,
  state: FactoryBoardState,
): IsoSceneModel => {
  const halted = snapshot.pausedEffective;
  const searchActive = state.searchQuery.trim() !== '';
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
  let matchCount = 0;
  for (const item of filtered) {
    byStage[item.stage].push(item);
    if (matchesFactorySearch(item, state.searchQuery)) matchCount += 1;
  }

  // Up to 16 Momonga operator bays arranged in 1 or 2 facing rows along the central conveyor.
  const visibleBots = snapshot.team.slice(0, 16);
  const extraBays = Math.max(0, snapshot.team.length - visibleBots.length);
  const assemblyStart = 6.95;
  const assemblyEnd = 17.25;
  const assemblySpan = assemblyEnd - assemblyStart;
  const doubleSided = visibleBots.length > 4;
  const backCount = doubleSided ? Math.ceil(visibleBots.length / 2) : visibleBots.length;
  const frontCount = doubleSided ? visibleBots.length - backCount : 0;
  const compact = backCount > 4;

  const bays: IsoBayModel[] = visibleBots.map((slot, idx) => {
    const isBack = idx < backCount;
    const rowIdx = isBack ? idx : idx - backCount;
    const rowTotal = isBack ? backCount : frontCount;
    const u =
      rowTotal <= 1
        ? assemblyStart + assemblySpan * 0.5
        : assemblyStart + ((rowIdx + 0.5) / rowTotal) * assemblySpan;
    const v = isBack ? (compact ? 2.55 : 2.8) : (compact ? 11.45 : 11.2);
    return {
      botId: slot.botId,
      botName: slot.botName,
      role: slot.role,
      u,
      v,
      row: isBack ? 'back' : 'front',
      compact,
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

  const beltCrateV = BELT_V_START + (BELT_V_END - BELT_V_START - CRATE_DV) * 0.5;
  const crates: IsoCrateModel[] = [];
  const pushCrate = (
    item: FactoryItem,
    u: number,
    v: number,
    z: number,
    zone: IsoCrateZone,
    isLeadReview = false,
  ): void => {
    crates.push({
      itemId: item.id,
      item,
      number: item.number,
      lane: item.lane,
      stage: item.stage,
      zone,
      title: item.title,
      u,
      v,
      z,
      ledKind: ledKindForCrate(item, halted),
      selected: state.selectedItemId === item.id,
      matched: matchesFactorySearch(item, state.searchQuery),
      passed: item.verificationPassed,
      hasConflict: item.hasConflict,
      isLeadReview,
    });
  };

  // 01 INTAKE: first 3 on conveyor feed belt, next 15 on 2-tier steel rack & front receiving pallet
  const intakeShown = byStage.intake.slice(0, 3 + INTAKE_RACK_SLOTS.length);
  intakeShown.forEach((it, idx) => {
    if (idx < 3) {
      pushCrate(it, 4.75 - idx * 1.18, beltCrateV, BELT_Z_TOP, 'belt');
    } else {
      const slot = INTAKE_RACK_SLOTS[idx - 3]!;
      pushCrate(it, slot.u, slot.v, slot.z, slot.v < 6 ? 'rack' : 'pallet');
    }
  });

  // 02 ASSEMBLY: up to 12 active crates on conveyor + overflow parallel spur lanes (zero overlap)
  const workingShown = byStage.working.slice(0, 12);
  const usedBeltU: number[] = [];
  const backSpurU: number[] = [];
  const frontSpurU: number[] = [];
  workingShown.forEach((it, idx) => {
    const bay = bays.find((b) => b.botId === it.assignedBotId);
    const preferredU = bay ? Math.max(6.8, Math.min(16.2, bay.u - CRATE_DU * 0.5)) : 7.0 + (idx % 6) * 1.55;
    if (!usedBeltU.some((prev) => Math.abs(prev - preferredU) < 1.12)) {
      usedBeltU.push(preferredU);
      pushCrate(it, preferredU, beltCrateV, BELT_Z_TOP, 'belt');
      return;
    }
    const targetSpur = idx % 2 === 0 ? backSpurU : frontSpurU;
    const spurV = idx % 2 === 0 ? 5.65 : 9.95;
    let su = preferredU;
    let guard = 0;
    while (targetSpur.some((prev) => Math.abs(prev - su) < 1.12) && guard < 12) {
      su = 6.9 + ((targetSpur.length * 1.38) % 9.2);
      guard += 1;
    }
    targetSpur.push(su);
    pushCrate(it, su, spurV, 0.72, 'spur');
  });

  // 03 QA CLEANROOM: first 3 on conveyor approaching barrier gate, next 13 on cleanroom staging tables
  const reviewShown = byStage.review.slice(0, 3 + QA_CLEANROOM_SLOTS.length);
  reviewShown.forEach((it, idx) => {
    if (idx < 3) {
      pushCrate(it, 20.82 - idx * 1.08, beltCrateV, BELT_Z_TOP, 'belt', idx === 0);
    } else {
      const slot = QA_CLEANROOM_SLOTS[idx - 3]!;
      pushCrate(it, slot.u, slot.v, slot.z, slot.v < 8 ? 'table' : 'pallet', false);
    }
  });

  // 04 DISPATCH DOCK: first 3 on outbound conveyor, next 15 on back & front shipping pallets
  const liveShown = byStage.live.slice(0, 3 + DISPATCH_PALLET_SLOTS.length);
  liveShown.forEach((it, idx) => {
    if (idx < 3) {
      pushCrate(it, 23.2 + idx * 1.1, beltCrateV, BELT_Z_TOP, 'belt');
    } else {
      const slot = DISPATCH_PALLET_SLOTS[idx - 3]!;
      pushCrate(it, slot.u, slot.v, slot.z, 'pallet');
    }
  });

  const eligibleReviewCount = byStage.review.filter(isEligibleForRelease).length;
  const activeBelt = !halted && (byStage.intake.length > 0 || byStage.working.length > 0 || byStage.live.length > 0);
  const gateOpen = byStage.review.length === 0 && !halted;

  return {
    halted,
    activeBelt,
    gateOpen,
    reviewTotal: byStage.review.length,
    eligibleReviewCount,
    searchActive,
    matchCount,
    stationTitles: stationTitlesFor(state.laneFilter),
    bays,
    extraBays,
    crates,
    counts: {
      intake: byStage.intake.length,
      working: byStage.working.length,
      review: byStage.review.length,
      live: byStage.live.length,
    },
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
