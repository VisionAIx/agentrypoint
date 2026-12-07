/**
 * The findings of one run. Pure: no browser.
 *
 * A page decides how many requests it makes, so it decides how many findings of the cheap kinds
 * there are. Each kind therefore has its own limit: a page that fires five hundred requests at
 * private addresses fills up that kind and no other, and the first finding of every kind is
 * always kept.
 */
import type { Finding } from '@agentrypoint/spec';

export const MAX_FINDINGS_PER_KIND = 20;

export class FindingLog {
  readonly findings: Finding[] = [];
  readonly #counts = new Map<Finding['kind'], number>();

  /** Add a finding. Returns false if it is already held or its kind is full. `step` is 0 before the first step. */
  record(kind: Finding['kind'], detail: string, step: number): boolean {
    if (this.findings.some((finding) => finding.kind === kind && finding.detail === detail)) return false;
    const count = this.#counts.get(kind) ?? 0;
    if (count >= MAX_FINDINGS_PER_KIND) return false;
    this.#counts.set(kind, count + 1);
    const finding: Finding = { kind, detail };
    if (step > 0) finding.step = step;
    this.findings.push(finding);
    return true;
  }
}
