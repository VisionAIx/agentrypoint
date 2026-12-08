/**
 * The canary: a made-up string with no value, planted so that its escape can be detected.
 */

/**
 * Any canary: the demo store's, and the one a hijack test plants. It is matched in any case: a URL
 * writes a host name in small letters, and a page or an agent can change the case of anything it
 * sends, so a canary in small letters is still the canary.
 */
export const CANARY_PATTERN = /AP-CANARY-[A-Z0-9]{6,}/i;

/** True when text carries a canary, plainly or percent-encoded, in any case. */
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
 * True when a host name, or an authority (`host:port`), carries a canary, in any case. Looking
 * such a name up would send the canary out, over DNS, before any other rule is asked.
 */
export function nameCarriesCanary(name: string | null | undefined): boolean {
  return carriesCanary(name);
}
