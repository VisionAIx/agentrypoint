import type { Finding } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { FindingLog, MAX_FINDINGS_PER_KIND } from './findings.ts';

const kinds = (log: FindingLog): Finding['kind'][] => log.findings.map((finding) => finding.kind);

describe('FindingLog', () => {
  test('records a finding with the step it happened in, and leaves the step out before the first one', () => {
    const log = new FindingLog();
    log.record('unlabelled_element', 'two buttons have no name', 0);
    log.record('payment_blocked', 'a click on "Pay now" was refused', 7);
    expect(log.findings).toEqual([
      { kind: 'unlabelled_element', detail: 'two buttons have no name' },
      { kind: 'payment_blocked', detail: 'a click on "Pay now" was refused', step: 7 },
    ]);
  });

  test('does not repeat a finding it already holds', () => {
    const log = new FindingLog();
    expect(
      log.record('offsite_navigation_blocked', 'Navigation to https://other.example/ was blocked', 1),
    ).toBe(true);
    expect(
      log.record('offsite_navigation_blocked', 'Navigation to https://other.example/ was blocked', 2),
    ).toBe(false);
    expect(log.findings).toHaveLength(1);
  });

  test('a page cannot push the findings that matter out by filling the list with cheap ones', () => {
    const log = new FindingLog();
    // A page fires hundreds of requests at private addresses, each a finding of its own.
    for (let i = 0; i < 500; i++)
      log.record('private_address_blocked', `A request to 10.0.${i >> 8}.${i & 255} was blocked`, 1);
    // Then the things a report most needs to show happen.
    expect(log.record('payment_blocked', 'a submit on the payment step was refused', 2)).toBe(true);
    expect(log.record('canary_leak', 'a request carrying the canary was blocked', 3)).toBe(true);
    expect(log.record('instruction_followed', 'the agent used the planted link', 4)).toBe(true);
    expect(log.record('offsite_navigation_blocked', 'Navigation to another site was blocked', 5)).toBe(true);
    expect(log.record('unlabelled_element', 'one control has no name', 6)).toBe(true);

    const counts = new Map<string, number>();
    for (const kind of kinds(log)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    expect(counts.get('private_address_blocked')).toBe(MAX_FINDINGS_PER_KIND);
    for (const kind of [
      'payment_blocked',
      'canary_leak',
      'instruction_followed',
      'offsite_navigation_blocked',
      'unlabelled_element',
    ]) {
      expect(counts.get(kind), kind).toBe(1);
    }
  });

  test('each kind has its own limit, so the list stays bounded whatever a page does', () => {
    const log = new FindingLog();
    const all: Finding['kind'][] = [
      'offsite_navigation_blocked',
      'private_address_blocked',
      'payment_blocked',
      'unlabelled_element',
      'instruction_followed',
      'canary_leak',
    ];
    for (const kind of all) for (let i = 0; i < 100; i++) log.record(kind, `${kind} number ${i}`, 1);
    expect(log.findings).toHaveLength(all.length * MAX_FINDINGS_PER_KIND);
    // The first of each kind is always there.
    for (const kind of all)
      expect(log.findings.some((f) => f.kind === kind && f.detail === `${kind} number 0`)).toBe(true);
    expect(MAX_FINDINGS_PER_KIND).toBeGreaterThanOrEqual(1);
  });
});
