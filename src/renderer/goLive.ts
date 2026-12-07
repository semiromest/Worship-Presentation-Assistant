/**
 * "Go Live": one button that runs what used to take three (open the stream's picture output,
 * start the platforms, start projection), from a plan chosen once. Pure logic, no React.
 */
import type { LiveStreamSettings, LiveStreamStatus } from '../shared/liveStream';

export interface GoLivePlan {
  /** Start the live stream on the enabled platforms. */
  stream: boolean;
  /** Start projection (the screens set up in the app). */
  projection: boolean;
  /** "End Stream" also stops projection; off by default, the room often keeps watching. */
  stopProjectionOnEnd: boolean;
}

export const DEFAULT_GO_LIVE_PLAN: GoLivePlan = { stream: true, projection: true, stopProjectionOnEnd: false };
export const GO_LIVE_PLAN_KEY = 'goLivePlan';

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

export function loadGoLivePlan(storage: KeyValueStore | undefined = globalThis.localStorage): GoLivePlan {
  try {
    const raw = JSON.parse(storage?.getItem(GO_LIVE_PLAN_KEY) ?? 'null') as Partial<Record<keyof GoLivePlan, unknown>> | null;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_GO_LIVE_PLAN };
    const flag = (key: keyof GoLivePlan) => (typeof raw[key] === 'boolean' ? raw[key] as boolean : DEFAULT_GO_LIVE_PLAN[key]);
    return { stream: flag('stream'), projection: flag('projection'), stopProjectionOnEnd: flag('stopProjectionOnEnd') };
  } catch {
    return { ...DEFAULT_GO_LIVE_PLAN };
  }
}

export function saveGoLivePlan(plan: GoLivePlan, storage: KeyValueStore | undefined = globalThis.localStorage): void {
  try { storage?.setItem(GO_LIVE_PLAN_KEY, JSON.stringify(plan)); } catch { /* private mode or full: the plan lasts this session */ }
}

export type GoLiveIssue =
  | { code: 'nothing' }
  | { code: 'stream-unavailable' }
  | { code: 'no-destinations' }
  | { code: 'no-key'; destinationId: string }
  | { code: 'ffmpeg-missing' };

/**
 * What stops the plan from running, found before anything starts. `ffmpegFound` is null while the
 * check is still running: not an issue yet (the stream itself reports it if it is really missing).
 */
export function goLiveIssues(plan: GoLivePlan, ctx: { supported: boolean; settings: LiveStreamSettings | null; ffmpegFound: boolean | null }): GoLiveIssue[] {
  if (!plan.stream && !plan.projection) return [{ code: 'nothing' }];
  if (!plan.stream) return [];
  if (!ctx.supported || !ctx.settings) return [{ code: 'stream-unavailable' }];
  const enabled = ctx.settings.destinations.filter((d) => d.enabled);
  if (!enabled.length) return [{ code: 'no-destinations' }];
  const issues: GoLiveIssue[] = enabled.filter((d) => !d.hasKey).map((d) => ({ code: 'no-key', destinationId: d.id }));
  if (ctx.ffmpegFound === false) issues.push({ code: 'ffmpeg-missing' });
  return issues;
}

export type GoLiveStep = 'output' | 'stream' | 'projection';
export type GoLiveStepState = 'running' | 'ok' | 'failed';
export type GoLiveProgress = Partial<Record<GoLiveStep, { state: GoLiveStepState; error?: string }>>;

export interface GoLiveDeps {
  source: string;
  isOutputOpen: (id: string) => boolean;
  openOutput: (id: string) => Promise<void>;
  startStream: () => Promise<LiveStreamStatus | null | undefined>;
  isProjectionOpen: () => boolean;
  openProjection: () => Promise<void>;
}

/**
 * Runs the plan in order: the stream's picture output, the stream, projection. A step that fails
 * does not stop the others (a refused platform must not keep the room screen dark); only the stream
 * needs its picture first. Each step's state goes to `report` as it changes.
 */
export async function runGoLive(plan: GoLivePlan, deps: GoLiveDeps, report: (step: GoLiveStep, state: GoLiveStepState, error?: string) => void): Promise<GoLiveProgress> {
  const result: GoLiveProgress = {};
  const set = (step: GoLiveStep, state: GoLiveStepState, error?: string) => {
    result[step] = error ? { state, error } : { state };
    report(step, state, error);
  };
  const attempt = async (step: GoLiveStep, run: () => Promise<boolean | string>) => {
    set(step, 'running');
    try {
      const outcome = await run();
      if (outcome === true) set(step, 'ok');
      else set(step, 'failed', typeof outcome === 'string' ? outcome : undefined);
    } catch {
      set(step, 'failed');
    }
  };

  if (plan.stream) {
    await attempt('output', async () => {
      if (!deps.isOutputOpen(deps.source)) await deps.openOutput(deps.source);
      return deps.isOutputOpen(deps.source);
    });
    if (result.output?.state === 'ok') {
      await attempt('stream', async () => {
        const status = await deps.startStream();
        if (!status) return false;
        return status.error ?? (status.active || status.starting);
      });
    } else {
      set('stream', 'failed', 'no-picture');
    }
  }
  if (plan.projection) {
    await attempt('projection', async () => {
      if (!deps.isProjectionOpen()) await deps.openProjection();
      return deps.isProjectionOpen();
    });
  }
  return result;
}

/** "End Stream": stops the stream, and projection too when the plan says so. */
export async function endGoLive(plan: GoLivePlan, deps: { stopStream: () => Promise<unknown>; isProjectionOpen: () => boolean; closeProjection: () => Promise<void> }): Promise<void> {
  await deps.stopStream();
  if (plan.stopProjectionOnEnd && deps.isProjectionOpen()) await deps.closeProjection();
}
