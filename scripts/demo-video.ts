import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_VIDEO_USAGE, DemoVideoInputError, buildDemoPlan, parseDemoVideoArgs } from './demo/plan.ts';
import type { DemoPlan } from './demo/plan.ts';
import { recordDemoSession } from './demo/recorder.ts';
import type { DemoRecording } from './demo/recorder.ts';
import { RendererToolError, assertRenderToolsAvailable, renderDemoArtifacts } from './demo/renderer.ts';

export const EXIT_DEMO_OK = 0;
export const EXIT_DEMO_MISSING_BUILD = 1;
export const EXIT_DEMO_USAGE_OR_TOOL = 2;

export type DemoVideoDeps = {
  readonly repoRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly exists: (target: string) => boolean;
  readonly assertTools: (env: Readonly<Record<string, string | undefined>>) => void;
  readonly record: (repoRoot: string, plan: DemoPlan) => Promise<DemoRecording>;
  readonly render: (
    plan: DemoPlan,
    recording: DemoRecording,
    repoRoot: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<{ mp4Path: string; gifPath: string; totalFrames: number }>;
};

export const createDefaultDemoDeps = (repoRoot: string): DemoVideoDeps => ({
  repoRoot,
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  exists: (target) => fs.existsSync(target),
  assertTools: (env) => {
    assertRenderToolsAvailable(env);
  },
  record: recordDemoSession,
  render: renderDemoArtifacts,
});

export const runDemoVideo = async (argv: readonly string[], deps: DemoVideoDeps): Promise<number> => {
  let plan: DemoPlan;
  try {
    const parsed = parseDemoVideoArgs(argv);
    if (parsed.help) {
      deps.out(`${DEMO_VIDEO_USAGE}\n`);
      return EXIT_DEMO_OK;
    }
    plan = buildDemoPlan(deps.repoRoot, parsed);
  } catch (error) {
    if (error instanceof DemoVideoInputError) {
      deps.err(`[demo:video] ${error.message}\n`);
      return EXIT_DEMO_USAGE_OR_TOOL;
    }
    throw error;
  }

  const cliBundle = path.join(deps.repoRoot, 'packages', 'cli', 'dist', 'main.js');
  if (!deps.exists(cliBundle)) {
    deps.err(`[demo:video] built CLI bundle not found at ${cliBundle}. Run "npm run bundle" first.\n`);
    return EXIT_DEMO_MISSING_BUILD;
  }

  try {
    deps.assertTools(deps.env);
  } catch (error) {
    if (error instanceof RendererToolError) {
      deps.err(`[demo:video] ${error.message}\n`);
      return EXIT_DEMO_USAGE_OR_TOOL;
    }
    throw error;
  }

  const label = plan.showVersion ? `MomongaCode v${plan.version}` : 'MomongaCode README demo';
  deps.out(`[demo:video] recording ${label} (${plan.scenes.length} scenes, lang=${plan.lang})...\n`);
  const recording = await deps.record(deps.repoRoot, plan);
  deps.out(`[demo:video] rendering 1920x1080 MP4 and ${plan.gif.width}x${plan.gif.height} GIF...\n`);
  try {
    const rendered = await deps.render(plan, recording, deps.repoRoot, deps.env);
    deps.out(`[demo:video] wrote ${rendered.mp4Path}\n[demo:video] wrote ${rendered.gifPath}\n`);
    if (plan.updateReadmeGif) {
      deps.out(`[demo:video] updated ${path.join(deps.repoRoot, 'docs', 'assets', 'momongacode-demo.gif')}\n`);
    }
  } finally {
    recording.cleanup?.();
  }
  return EXIT_DEMO_OK;
};

if (import.meta.main) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const code = await runDemoVideo(process.argv.slice(2), createDefaultDemoDeps(repoRoot));
  process.exitCode = code;
}
