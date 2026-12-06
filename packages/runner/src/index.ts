import type { AgentRef, CheckSummary, Journey, RunEvent, RunResult } from '@agentrypoint/spec';

export const ENGINE_VERSION = '0.1.0';

export interface RunOptions {
  /** Each run writes to `<outDir>/<run_id>/`: result.json, trace.json, video.webm, step-001.jpg ... */
  outDir: string;
  env: Record<string, string | undefined>;
  /** Where the run comes from, for example `local` or `datacentre:railway`. Defaults to `local`. */
  origin?: string;
  headed?: boolean;
  allowLocalhost?: boolean;
  /** Point every model call at another address with another key. The cloud uses this for its model proxy. */
  modelOverride?: { baseUrl: string; apiKey: string };
  onEvent?: (event: RunEvent) => void;
  signal?: AbortSignal;
}

export function runOnce(_journey: Journey, _agent: AgentRef, _opts: RunOptions): Promise<RunResult> {
  throw new Error('not implemented');
}

export function runCheck(_journey: Journey, _opts: RunOptions & { concurrency?: number }): Promise<CheckSummary> {
  throw new Error('not implemented');
}
