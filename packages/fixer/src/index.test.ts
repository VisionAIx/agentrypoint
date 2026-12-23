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

  // The labels are the platforms' own: WooCommerce's settings source (class-wc-settings-accounts.php,
  // 11.4.1, with the label it had up to 9.1) and Shopify's help page on checkout settings, both read
  // on 2026-12-21.
  it("guest checkout names the platform's own settings page and option, in its words", () => {
    const shopify = suggestFix('login_wall', signals('shopify')).summary;
    expect(shopify).toContain('Settings, then Checkout');
    expect(shopify).toContain('“Require customers to sign in to their account before checkout”');
    expect(shopify).not.toContain('Customer accounts');
    const woo = suggestFix('login_wall', signals('woocommerce')).summary;
    expect(woo).toContain('Settings, then Accounts & Privacy');
    expect(woo).toContain('“Enable guest checkout (recommended)”');
    expect(woo).toContain('Before WooCommerce 9.2');
    expect(woo).toContain('“Allow customers to place orders without an account”');
  });

  // Wordfence's own interface (version 9.2.1, read on 2026-12-23) has one allow list for visitors,
  // "Allowlisted IP addresses that bypass all rules", and uses a user agent only to block. An agent
  // publishes a name, not an address range, so that list cannot let it in.
  it('the WooCommerce bot fix does not send an owner to an allow list that takes only IP addresses', () => {
    const text = suggestFix('bot_protection', signals('woocommerce')).summary;
    expect(text).not.toContain('the allow-list in Wordfence');
    expect(text).toContain('takes only IP addresses');
    expect(text).toContain('Keep bot protection on');
  });

  it("the Shopify bot fix does not speak for Shopify's own protection", () => {
    const text = suggestFix('bot_protection', signals('shopify')).summary;
    expect(text).not.toMatch(/cannot be (switched|turned) off|Shopify manages|Shopify Support/);
    expect(text.toLowerCase()).toContain('identified agents');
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
