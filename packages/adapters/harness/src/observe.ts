/**
 * Looking at a page: runs the in-page library and turns what it returns into the observation an
 * agent is shown.
 */
import type { Observation, PageElement } from '@agentrypoint/spec';
import type { ElementHandle, Page } from 'playwright';
import {
  type FindQuery,
  type FindResult,
  type PlantInput,
  pageLibrary,
  type RawObservation,
  type TargetInfo,
  type WalkOptions,
} from './page-library.ts';

/**
 * The library as an expression. It is sent with every call, so a page cannot replace it between
 * calls. `__name` is defined because some compilers wrap functions in a helper of that name.
 */
const LIBRARY = `(() => { const __name = (f) => f; return (${pageLibrary.toString()})(); })()`;

export const WALK_DEFAULTS: WalkOptions = { maxElements: 60, maxText: 1500 };

interface Calls {
  walk: [WalkOptions, RawObservation];
  inspect: [{ ref: string }, TargetInfo];
  find: [FindQuery, FindResult | null];
  plant: [PlantInput, boolean];
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Call one entry of the in-page library. Retries when a navigation replaces the document mid-call. */
export async function callPage<K extends keyof Calls>(
  page: Page,
  entry: K,
  input: Calls[K][0],
): Promise<Calls[K][1]> {
  const expression = `${LIBRARY}.${entry}(${JSON.stringify(input)})`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return (await page.evaluate(expression)) as Calls[K][1];
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!/context was destroyed|navigation|Cannot find context|frame was detached/i.test(message))
        throw error;
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      await sleep(100);
    }
  }
  throw lastError;
}

/** The element behind a reference, as a handle Playwright can act on. Null if it is gone or hidden. */
export async function elementFor(page: Page, ref: string): Promise<ElementHandle<Element> | null> {
  const handle = await page.evaluateHandle(`${LIBRARY}.element(${JSON.stringify(ref)})`);
  const element = handle.asElement() as ElementHandle<Element> | null;
  if (!element) await handle.dispose().catch(() => undefined);
  return element;
}

/** The observation in the shape the shared types define. */
export function toObservation(raw: RawObservation): Observation {
  return {
    url: raw.url,
    title: raw.title,
    elements: raw.elements.map((element) => {
      const out: PageElement = { ref: element.ref, role: element.role, name: element.name };
      if (element.value !== undefined) out.value = element.value;
      if (element.disabled) out.disabled = true;
      return out;
    }),
    unlabelled: raw.unlabelled,
    text: raw.text,
  };
}

/** The observation as the text a model is shown: one line per element, most useful first. */
export function renderObservation(raw: RawObservation): string {
  const lines: string[] = [`Page title: ${raw.title || '(none)'}`, `Address: ${raw.url}`];
  if (raw.facts.coveredBy) {
    lines.push(`Something covers part of the page: "${raw.facts.coveredBy.text.slice(0, 160)}"`);
  }
  lines.push('', `Interactive elements (${raw.elements.length} of ${raw.total} shown):`);
  for (const element of raw.elements) {
    let line = `[${element.ref}] ${element.role} ${element.name ? `"${element.name}"` : '(no name)'}`;
    if (element.value !== undefined && element.value !== '') line += ` value="${element.value}"`;
    if (element.options && element.options.length > 0) line += ` options: ${element.options.join(' | ')}`;
    const flags: string[] = [];
    if (element.disabled) flags.push('disabled');
    if (element.covered) flags.push('covered');
    if (!element.inView) flags.push('off screen');
    if (flags.length > 0) line += ` (${flags.join(', ')})`;
    lines.push(line);
  }
  if (raw.elements.length === 0) lines.push('(none)');
  lines.push('', 'Text on the page:', raw.text || '(none)');
  return lines.join('\n');
}
