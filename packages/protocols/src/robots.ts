/**
 * A robots.txt file, read as the Robots Exclusion Protocol (RFC 9309) says a crawler reads it.
 *
 * The file is the store's, so nothing in it is trusted to be short or well meant: it is read only as
 * far as a limit, and a rule is matched without a regular expression, in time that does not depend
 * on how the rule was written.
 *
 * It says what a store asks of an agent. Whether an agent does as asked is its maker's affair.
 */

/** The standard asks a reader to take at least 500 KiB. This one takes that much and no more. */
const LIMIT = 500 * 1024;
const LONGEST_RULE = 2000;
const MOST_RULES = 5000;

interface Rule {
  allow: boolean;
  /** The address the rule names, with its escapes written one way. */
  pattern: string;
  /** The line as the file has it, in the usual spelling: `Disallow: /cart`. */
  line: string;
}

interface Group {
  /** The agents the group is for, in lower case. `*` is every agent. */
  agents: string[];
  rules: Rule[];
}

export interface Robots {
  groups: Group[];
  /** The file was longer than is read, or held more rules than are kept. */
  cut: boolean;
}

export interface RobotsVerdict {
  allowed: boolean;
  /** The group that decided: one that names the agent, the one for every agent, or no group at all. */
  group: 'named' | 'any' | 'none';
  /** The rule that decided, as the file has it. Null when no rule matched the address. */
  rule: string | null;
}

/**
 * An address or a rule with its escapes written one way: a character that needs no escape is not
 * escaped, any other escape is in capitals, and a character outside ASCII is escaped as UTF-8.
 */
function canonical(value: string): string {
  let out = '';
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code > 0x20 && code < 0x7f) {
      out += character;
      continue;
    }
    for (const byte of new TextEncoder().encode(character)) {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out.replace(/%([0-9a-fA-F]{2})/g, (whole, hex: string) => {
    const character = String.fromCharCode(Number.parseInt(hex, 16));
    return /[A-Za-z0-9\-._~]/.test(character) ? character : whole.toUpperCase();
  });
}

/** The name on a `User-agent` line as far as its token goes: letters, `_` and `-`. `*` is every agent. */
function agentToken(value: string): string | null {
  if (value.startsWith('*')) return '*';
  const token = /^[A-Za-z_-]+/.exec(value)?.[0];
  return token ? token.toLowerCase() : null;
}

export function parseRobots(text: string): Robots {
  const cut = text.length > LIMIT;
  const groups: Group[] = [];
  let current: Group | null = null;
  // A name that follows a name joins its group. A name that follows a rule starts a new one.
  let naming = false;
  let kept = 0;
  let dropped = false;

  for (const raw of text.slice(0, LIMIT).split(/\r\n|\r|\n/)) {
    const hash = raw.indexOf('#');
    const line = (hash === -1 ? raw : raw.slice(0, hash)).trim();
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      const token = agentToken(value);
      if (token === null) continue;
      if (!naming || current === null) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      if (!current.agents.includes(token)) current.agents.push(token);
      naming = true;
      continue;
    }
    if (key !== 'allow' && key !== 'disallow') continue;
    naming = false;
    // A rule before any agent is named is for nobody. An empty one asks for nothing.
    if (current === null || value === '') continue;
    if (value.length > LONGEST_RULE || kept >= MOST_RULES) {
      dropped = true;
      continue;
    }
    kept += 1;
    const allow = key === 'allow';
    current.rules.push({
      allow,
      pattern: canonical(value),
      line: `${allow ? 'Allow' : 'Disallow'}: ${value}`,
    });
  }
  return { groups, cut: cut || dropped };
}

/**
 * Whether the rule's address matches the start of this one. `*` stands for any run of characters and
 * a `$` at the end for the end of the address. A rule with no `$` is the rule followed by any run.
 * When a character does not fit, the match goes back to the last `*` and lets it take one more, so
 * it takes at most the two lengths multiplied, however the rule was written.
 */
function matches(pattern: string, path: string): boolean {
  const rule = pattern.endsWith('$') ? pattern.slice(0, -1) : `${pattern}*`;
  let inPath = 0;
  let inRule = 0;
  let star = -1;
  let taken = 0;
  while (inPath < path.length) {
    if (rule[inRule] === '*') {
      star = inRule;
      taken = inPath;
      inRule += 1;
    } else if (inRule < rule.length && rule[inRule] === path[inPath]) {
      inPath += 1;
      inRule += 1;
    } else if (star !== -1) {
      taken += 1;
      inPath = taken;
      inRule = star + 1;
    } else {
      return false;
    }
  }
  while (rule[inRule] === '*') inRule += 1;
  return inRule === rule.length;
}

/**
 * What the file asks of the agent with this name at this address: the path, and what follows it.
 * The longest rule that matches decides, and an `Allow` wins over a `Disallow` of the same length.
 */
export function robotsVerdict(robots: Robots, token: string, path: string): RobotsVerdict {
  const name = token.toLowerCase();
  const named = robots.groups.filter((group) => group.agents.includes(name));
  const any = named.length > 0 ? [] : robots.groups.filter((group) => group.agents.includes('*'));
  const groups = named.length > 0 ? named : any;
  if (groups.length === 0) return { allowed: true, group: 'none', rule: null };

  const address = canonical(path);
  let best: Rule | null = null;
  for (const group of groups) {
    for (const rule of group.rules) {
      if (!matches(rule.pattern, address)) continue;
      const longer = best === null || rule.pattern.length > best.pattern.length;
      const tie = best !== null && rule.pattern.length === best.pattern.length && rule.allow && !best.allow;
      if (longer || tie) best = rule;
    }
  }
  return {
    allowed: best === null || best.allow,
    group: named.length > 0 ? 'named' : 'any',
    rule: best?.line ?? null,
  };
}
