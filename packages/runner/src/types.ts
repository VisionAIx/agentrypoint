import type { NetworkEntry } from '@agentrypoint/harness';
import type { AgentIdentity, EndedBy, Finding, RunEvent, RunSignals, StepRecord } from '@agentrypoint/spec';

export interface RunOptions {
  /** Each run writes to `<outDir>/<run_id>/`: result.json, trace.json, video.webm, step-001.jpg ... */
  outDir: string;
  env: Record<string, string | undefined>;
  /** Where the run comes from, for example `local` or `datacentre:london`. Defaults to `local`. */
  origin?: string;
  headed?: boolean;
  allowLocalhost?: boolean;
  /** Point every model call at another address with another key, such as a model proxy. */
  modelOverride?: { baseUrl: string; apiKey: string };
  onEvent?: (event: RunEvent) => void;
  /**
   * Called once for each run, as soon as that run's browser process has started and its process id
   * is known. A caller that watches over runs can use the id to end one stuck run's browser without
   * touching any other's. It is not called for a run that starts no browser, nor on a platform
   * where the browser does not say what its process id is. Whatever it throws is ignored.
   */
  onBrowser?: (info: { pid: number }) => void;
  /**
   * Ends the run when it fires. The run still settles with a result, inside the same time bound as
   * any other, and by then its own browser process no longer exists.
   */
  signal?: AbortSignal;
  /**
   * Signs the run's requests to the tested site itself, so that the site can tell them from anyone
   * else's (`createSigner` of `@agentrypoint/agent-identity` gives one; see docs/agent-identity.md).
   * No other host is sent a signature, a domain in `allow_domains` included. A run that signs may do no
   * more than one that does not. A signer that throws, or takes more than 250 ms, leaves that request
   * unsigned.
   */
  signer?: { headersFor(url: string): Promise<Record<string, string>> };
}

/** One connection the browser asked the egress proxy for, as written to the trace. */
export interface TraceConnection {
  /** `tunnel` for HTTPS and WebSockets, `http` for a plain request. */
  via: 'tunnel' | 'http';
  host: string;
  port: number;
  method?: string;
  /** The address of a plain HTTP request, without its query string. A tunnel's addresses are not visible. */
  url?: string;
  outcome: 'allowed' | 'blocked';
  reason?: string;
  /** The full address carried a canary. Only ever written as `true`. */
  canary?: true;
}

/** What `trace.json` holds: everything a person needs to see why a run ended as it did. */
export interface RunTrace {
  run_id: string;
  journey: string;
  site: string;
  agent: AgentIdentity;
  ended_by: EndedBy;
  steps: StepRecord[];
  /** Null when the run ended before the harness started. */
  signals: RunSignals | null;
  findings: Finding[];
  /** Every request the page made and what the harness did with it. Addresses carry no query string. */
  network: NetworkEntry[];
  /** Every connection the browser asked for, in order. Nothing leaves the browser any other way. */
  connections: TraceConnection[];
}
