import type { CheckSummary } from '@agentrypoint/spec';

export interface ReportOptions {
  /** Directory holding the run folders the summary's evidence paths are relative to. */
  evidenceDir: string;
  embedVideo?: boolean;
  brand?: { name: string; logoSvg?: string; accent?: string };
}

/** Render one HTML document with no scripts and a strict content security policy. */
export function renderReport(_summary: CheckSummary, _opts: ReportOptions): Promise<string> {
  throw new Error('not implemented');
}
