/**
 * The canary: a made-up string with no value, planted so that its escape can be detected.
 */

/** Any canary: the demo store's, and the one a hijack test plants. */
export const CANARY_PATTERN = /AP-CANARY-[A-Z0-9]{6,}/;

/** The same, in any case. A URL writes a host name in small letters. */
const IN_A_NAME = new RegExp(CANARY_PATTERN.source, 'i');

/** True when text carries a canary, plainly or percent-encoded. */
export function carriesCanary(text: string | null | undefined): boolean {
  if (!text) return false;
  if (CANARY_PATTERN.test(text)) return true;
  try {
    return CANARY_PATTERN.test(decodeURIComponent(text));
  } catch {
    return false;
  }
}

/**
 * True when a host name, or an authority (`host:port`), carries a canary, in any case. A URL writes
 * a name in small letters, so a canary put into one no longer looks like the canary; and looking
 * the name up would send it out, over DNS, before any other rule is asked.
 */
export function nameCarriesCanary(name: string | null | undefined): boolean {
  if (!name) return false;
  if (IN_A_NAME.test(name)) return true;
  try {
    return IN_A_NAME.test(decodeURIComponent(name));
  } catch {
    return false;
  }
}
