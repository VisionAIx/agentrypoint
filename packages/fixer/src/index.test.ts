import { FAILURE_CAUSE_ORDER, type RunSignals } from '@agentrypoint/spec';
import { describe, expect, it } from 'vitest';
import { snippetFlags, suggestFix } from './index.ts';

function signals(platform: RunSignals['platform']): RunSignals {
  return {
    http_statuses: [],
    challenge_markers: [],
    overlay_blocking: false,
    consent_keywords: false,
    unlabelled_count: 0,
    missing_target: false,
    invalid_fields_without_text: 0,
    login_required: false,
    ended_by: 'gave_up',
    refused: false,
    findings: [],
    platform,
  };
}

const platforms = ['shopify', 'woocommerce', 'generic'] as const;

describe('suggestFix', () => {
  for (const cause of FAILURE_CAUSE_ORDER) {
    for (const platform of platforms) {
      it(`${cause} on ${platform} has a title and summary`, () => {
        const fix = suggestFix(cause, signals(platform));
        expect(fix.cause).toBe(cause);
        expect(fix.platform).toBe(platform);
        expect(fix.title.trim().length).toBeGreaterThan(0);
        expect(fix.summary.trim().length).toBeGreaterThan(0);
      });

      it(`${cause} on ${platform}: every address and script in the snippet is flagged`, () => {
        const fix = suggestFix(cause, signals(platform));
        const code = fix.snippet?.code ?? '';
        for (const url of code.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? []) {
          expect(fix.flags.some((f) => url.startsWith(f))).toBe(true);
        }
        if (/<script/i.test(code)) expect(fix.flags).toContain('<script');
        if (!fix.snippet) expect(fix.flags).toEqual([]);
      });

      it(`${cause} on ${platform} never suggests switching protection off`, () => {
        const fix = suggestFix(cause, signals(platform));
        const text = `${fix.title} ${fix.summary}`.toLowerCase();
        expect(text).not.toMatch(/(disable|turn off|switch off|remove) (all )?(bot|the bot|your bot)/);
      });
    }
  }

  it("agent_refused says the cause is outside the site's control", () => {
    for (const platform of platforms) {
      expect(suggestFix('agent_refused', signals(platform)).summary).toContain("outside the site's control");
    }
  });

  it('bot protection suggests allowing identified agents and flags the bot address', () => {
    const fix = suggestFix('bot_protection', signals('generic'));
    expect(fix.summary.toLowerCase()).toContain('identified agents');
    expect(fix.flags).toContain('https://agentrypoint.com/bot');
  });

  it('returns a copy of the snippet so callers cannot change the template', () => {
    const a = suggestFix('consent_banner', signals('generic'));
    if (a.snippet) a.snippet.code = 'changed';
    expect(suggestFix('consent_banner', signals('generic')).snippet?.code).not.toBe('changed');
  });
});

describe('snippetFlags', () => {
  it('lists addresses and script tags once each', () => {
    const code =
      '<script src="https://cdn.example.com/a.js"></script>\n<a href="http://x.test/p">x</a> https://cdn.example.com/a.js';
    expect(snippetFlags(code)).toEqual(['https://cdn.example.com/a.js', 'http://x.test/p', '<script']);
  });
  it('returns nothing for clean code', () => {
    expect(snippetFlags('<button>Buy</button>')).toEqual([]);
  });
});
