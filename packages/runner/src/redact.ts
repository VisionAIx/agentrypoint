/**
 * Keeping secrets out of everything a run writes or hands on.
 *
 * A run's result carries error text, and error text comes from other code: a model client, a
 * browser, a page. None of it is trusted to leave a key out. So every result, every trace and every
 * event passes through one function before it is written or emitted, and that function removes the
 * value of every key the run was configured with. Pure: no browser and no files.
 */

import { PROVIDERS } from '@agentrypoint/models';
import { dropTrailing } from '@agentrypoint/spec';

export const REMOVED = '[removed]';

type Env = Record<string, string | undefined>;

/** Names that say a setting is a secret, whoever it belongs to. */
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/i;
/** A setting that is only named like a secret, or only sits beside one, is left alone if it is this short. */
const SHORTEST_LIKELY_SECRET = 8;
/**
 * No key is this short. A value shorter than this is not a secret that could be told from ordinary
 * text, and cutting it out would cut the same few letters out of every message.
 */
const SHORTEST_KEY = 6;

function collect(env: Env, override?: { baseUrl: string; apiKey: string }): string[] {
  const secrets = new Set<string>();
  const add = (value: string | undefined, shortest = SHORTEST_KEY): void => {
    if (value === undefined || value.length < shortest) return;
    secrets.add(value);
    // The same value as it would look inside an address.
    const encoded = encodeURIComponent(value);
    if (encoded !== value) secrets.add(encoded);
  };

  // A provider's key is removed whatever it looks like. The settings beside it (an account, an
  // address) are removed too, unless they are too short to be anything but an everyday word.
  for (const provider of Object.values(PROVIDERS)) {
    if (provider.keyEnv) add(env[provider.keyEnv]);
    for (const name of provider.extraEnv ?? []) add(env[name], SHORTEST_LIKELY_SECRET);
  }
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name)) add(value, SHORTEST_LIKELY_SECRET);
  }

  if (override) {
    add(override.apiKey);
    const address = override.baseUrl.trim();
    add(address);
    add(dropTrailing(address, '/'));
    try {
      const url = new URL(address);
      add(url.host, SHORTEST_LIKELY_SECRET);
      add(dropTrailing(`${url.pathname}${url.search}`, '/'), SHORTEST_LIKELY_SECRET);
    } catch {
      // Not an address: the text itself has been added.
    }
  }
  // Longest first, so a secret that contains another is removed whole.
  return [...secrets].sort((a, b) => b.length - a.length);
}

/**
 * Build the function that cleans what a run writes. It returns a copy with every secret replaced,
 * through every level of an object or a list. With nothing to hide it returns the value itself.
 */
export function redactor(env: Env, override?: { baseUrl: string; apiKey: string }): <T>(value: T) => T {
  const secrets = collect(env, override);
  if (secrets.length === 0) return (value) => value;

  const text = (input: string): string => {
    let output = input;
    for (const secret of secrets) {
      if (output.includes(secret)) output = output.split(secret).join(REMOVED);
    }
    return output;
  };
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === 'object') {
      const copy: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) copy[key] = clean(entry);
      return copy;
    }
    return value;
  };
  return <T>(value: T): T => clean(value) as T;
}
