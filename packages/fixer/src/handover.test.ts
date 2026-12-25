import { FAILURE_CAUSE_ORDER, type RunSignals } from '@agentrypoint/spec';
import { describe, expect, it } from 'vitest';
import { HANDOVER_READ_ON, handoverFor, handoverText, suggestFix } from './index.ts';

const platforms = ['shopify', 'woocommerce', 'generic'] as const;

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

/** Every sentence a handover holds, for the rules that apply to all of them. */
function words(cause: (typeof FAILURE_CAUSE_ORDER)[number], platform: (typeof platforms)[number]): string[] {
  const handover = handoverFor(cause, platform);
  return [handover.owner, handover.who, ...handover.where, handover.check, handover.source ?? ''];
}

describe('handoverFor', () => {
  for (const cause of FAILURE_CAUSE_ORDER) {
    for (const platform of platforms) {
      it(`${cause} on ${platform} says what happened, who changes it and what to look at`, () => {
        const handover = handoverFor(cause, platform);
        expect(handover.owner.trim().length).toBeGreaterThan(40);
        expect(handover.who.trim().length).toBeGreaterThan(0);
        expect(handover.check.trim().length).toBeGreaterThan(0);
        // Only a refusal has nowhere to make a change.
        expect(handover.where.length === 0).toBe(cause === 'agent_refused');
      });

      it(`${cause} on ${platform} is written for anyone to pass on`, () => {
        for (const sentence of words(cause, platform)) {
          // Under an agency's name these words are the agency's.
          expect(sentence).not.toMatch(/\b(we|our|us)\b/i);
          expect(sentence).not.toContain('—');
          // What a run shows is a page the test browser was given, never a store's policy.
          expect(sentence).not.toMatch(/blocks? (AI )?agents/i);
          // No promise that a change works.
          expect(sentence).not.toMatch(/\b(will pass|will fix|guarantees?|certif)/i);
        }
      });

      it(`${cause} on ${platform} gives the same words every time`, () => {
        expect(handoverFor(cause, platform)).toEqual(handoverFor(cause, platform));
        // A caller may change what it was given without changing the next answer.
        handoverFor(cause, platform).where.push('changed');
        expect(handoverFor(cause, platform).where).not.toContain('changed');
      });
    }
  }

  it('the owner’s version names no file', () => {
    for (const cause of FAILURE_CAUSE_ORDER) {
      for (const platform of platforms) {
        expect(handoverFor(cause, platform).owner).not.toMatch(/\.(liquid|php|html|js|css)\b/);
      }
    }
  });

  it('never asks for bot protection to be switched off', () => {
    for (const platform of platforms) {
      const handover = handoverFor('bot_protection', platform);
      expect(handover.owner).toContain('Keep the protection on.');
      for (const sentence of [handover.owner, ...handover.where]) {
        expect(sentence).not.toMatch(/\b(switch|turn)(ing)? (it |the protection )?off\b|\bdisabl/i);
      }
    }
  });

  it('names a vendor’s files only with where and when they were read', () => {
    const file = /[\w-]+\/[\w/-]+\.(liquid|php)\b/;
    for (const cause of FAILURE_CAUSE_ORDER) {
      for (const platform of platforms) {
        const handover = handoverFor(cause, platform);
        const namesFile = handover.where.some((place) => file.test(place));
        if (namesFile) {
          expect(handover.source, `${cause} on ${platform}`).toContain('25 December 2026');
        }
        // A general answer names no vendor's file at all.
        if (platform === 'generic') expect(namesFile).toBe(false);
      }
    }
    expect(HANDOVER_READ_ON).toBe('2026-12-25');
  });

  it('names the files of Dawn for a Shopify theme and of the WooCommerce templates', () => {
    expect(handoverFor('element_not_found', 'shopify').where).toContain(
      'Add to basket button: snippets/buy-buttons.liquid.',
    );
    expect(handoverFor('element_not_found', 'woocommerce').where[0]).toContain(
      'single-product/add-to-cart/simple.php',
    );
    expect(handoverFor('element_not_found', 'shopify').source).toContain('Dawn');
    // WooCommerce's PHP templates are not what a store on blocks uses, and the handover says so.
    expect(handoverFor('element_not_found', 'woocommerce').source).toContain('Cart and Checkout blocks');
  });
});

describe('handoverText', () => {
  it('is the fix and its handover as plain text', () => {
    const fix = suggestFix('element_not_found', signals('shopify'));
    const text = handoverText(fix);
    expect(text.startsWith('What happened\n')).toBe(true);
    for (const heading of ['Who makes the change', 'Where', 'The change', 'Afterwards']) {
      expect(text).toContain(`\n${heading}\n`);
    }
    expect(text).toContain(fix.title);
    expect(text).toContain(fix.summary);
    expect(text).toContain(fix.snippet?.code ?? 'no snippet');
    expect(text).toContain('- Add to basket button: snippets/buy-buttons.liquid.');
    expect(text).toContain('A fix is a starting point, not a guarantee.');
    expect(text.endsWith('\n')).toBe(true);
    // Plain text: no markup of its own beyond the snippet a person is to adapt.
    expect(text.replace(fix.snippet?.code ?? '', '')).not.toMatch(/[<>*#`]/);
  });

  it('lists what to look at before pasting a snippet that carries an address', () => {
    const text = handoverText(suggestFix('bot_protection', signals('generic')));
    expect(text).toContain('Look at these before pasting: https://agentrypoint.com/bot');
  });

  it('has no place to change for a refusal, and says so', () => {
    const text = handoverText(suggestFix('agent_refused', signals('generic')));
    expect(text).not.toContain('\nWhere\n');
    expect(text).toContain('There is nothing to hand over.');
  });
});
