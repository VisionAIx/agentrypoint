/**
 * Counts the requests in a web server's access log that name an AI agent.
 *
 * A store's owner cannot see, from inside a shop's admin, how often AI agents come and how the
 * store answers them. The web server's access log has it: every request with the user-agent the
 * visitor gave. This reads such a log one line at a time and counts, for each agent it knows,
 * the requests, what they were for, the days it came on, its visits, and how the store answered.
 *
 * Two layouts are read, and a line in neither is counted as not read and left out of every figure:
 *
 *  - the combined log format that nginx and Apache write, with or without a host name in front:
 *    `client - user [time] "request" status bytes "referrer" "user-agent"`. The common format,
 *    which stops after the bytes, is read too, but it has no user-agent, so no agent is found;
 *  - one JSON object a line, as Caddy writes by default, with the usual names for the fields.
 *
 * What it can and cannot say:
 *
 *  - An agent is recognised by its name in the user-agent field, and nowhere else in the line: a
 *    page address or a referrer that holds the name is not a visit by that agent.
 *  - Anyone can send that name, so these are requests that name an agent, not proof of who sent
 *    them. A tool that imitates an agent to test a store, as AgentryPoint's access check does,
 *    is counted under the agent it imitates.
 *  - Only the agents in `TRAFFIC_AGENTS` are counted. An agent that browses as an ordinary
 *    browser, with no name of its own, cannot be told from a person and is not counted.
 *  - The client address is the one the log gives for the request. Behind a proxy or a CDN that
 *    can be the proxy's own, and then an agent's requests on one day count as one visit.
 *
 * Nothing here opens a file or a connection: a line goes in, counts come out. No part of a line
 * is kept: an address is turned into a number to tell visits apart, and the number alone is held.
 */
import { actionOf, TRAFFIC_ACTIONS, type TrafficAction } from './action.ts';

/**
 * What an agent is for:
 *
 *  - `shopper`: fetches a page because a person asked their assistant to, in the moment;
 *  - `search`: builds the index an assistant answers from;
 *  - `training`: gathers text to train models on;
 *  - `test`: AgentryPoint's own test browser.
 */
export const TRAFFIC_ROLES = ['shopper', 'search', 'training', 'test'] as const;
export type TrafficRole = (typeof TRAFFIC_ROLES)[number];

export interface TrafficAgent {
  /** Lower-case letters, digits and hyphens. */
  id: string;
  /** The name the agent puts in its user-agent, as its maker writes it. */
  token: string;
  maker: string;
  role: TrafficRole;
}

/**
 * The agents that are counted, by the name each maker says its agent sends. Each name was read
 * on its maker's own page on 2026-12-19. Makers change these, so they should be read again
 * whenever this list is touched.
 */
export const TRAFFIC_AGENTS: readonly TrafficAgent[] = [
  { id: 'chatgpt-user', token: 'ChatGPT-User', maker: 'OpenAI', role: 'shopper' },
  { id: 'claude-user', token: 'Claude-User', maker: 'Anthropic', role: 'shopper' },
  { id: 'perplexity-user', token: 'Perplexity-User', maker: 'Perplexity', role: 'shopper' },
  { id: 'google-agent', token: 'Google-Agent', maker: 'Google', role: 'shopper' },
  { id: 'oai-searchbot', token: 'OAI-SearchBot', maker: 'OpenAI', role: 'search' },
  { id: 'claude-searchbot', token: 'Claude-SearchBot', maker: 'Anthropic', role: 'search' },
  { id: 'perplexitybot', token: 'PerplexityBot', maker: 'Perplexity', role: 'search' },
  { id: 'gptbot', token: 'GPTBot', maker: 'OpenAI', role: 'training' },
  { id: 'claudebot', token: 'ClaudeBot', maker: 'Anthropic', role: 'training' },
  { id: 'agentrypointbot', token: 'AgentryPointBot', maker: 'AgentryPoint', role: 'test' },
];

/** How many requests were for each thing (`actionOf`). Together they are all the requests counted. */
export type ActionCounts = Record<TrafficAction, number>;

export interface AgentTraffic {
  id: string;
  token: string;
  maker: string;
  role: TrafficRole;
  /** Lines whose user-agent names this agent. */
  requests: number;
  /**
   * Visits: the agent from one client address on one day counts once. A line with no address or
   * no date counts as the same visit as every other such line of that agent.
   */
  visits: number;
  /** The different days it came on, among the lines that have a date. */
  days: number;
  /** Requests the store answered with a page or a redirect (status below 400). */
  answered: number;
  /** Requests the store turned away: 401, 403 or 429. */
  refused: number;
  /** Requests that ended in a fault of the store's: 500 and above. */
  failed: number;
  /** Requests with any other status (404 and the like), or a status that could not be read. */
  other: number;
  /** What its requests were for. */
  actions: ActionCounts;
}

export interface TrafficReport {
  /** Every line that was not empty. */
  lines: number;
  /** Lines in neither layout this reads. They are in no other figure. */
  unread: number;
  /** Lines that were read and carry no user-agent field, so no agent could be found in them. */
  no_user_agent: number;
  /** The first and last day found in the log, `YYYY-MM-DD`. Null when no line has a date. */
  from: string | null;
  to: string | null;
  /** The days from the first to the last, both counted. 0 when no line has a date. */
  days: number;
  /** The hours from the first request to the last, to one decimal place. 0 when fewer than two have a time. */
  hours: number;
  /** Lines whose user-agent names any of the agents. */
  agent_requests: number;
  /** The agents that were seen, in the order of `TRAFFIC_AGENTS`. */
  agents: AgentTraffic[];
  /**
   * Every other line that was read: people, agents with no name of their own and other machines,
   * which cannot be told apart, and the lines that carry no user-agent.
   */
  unnamed: { requests: number; actions: ActionCounts };
}

export interface TrafficCounter {
  /** Count one line of the log. */
  add(line: string): void;
  /** Count a line that could not be read at all, such as one too long to be a request. */
  skip(): void;
  /** The counts so far. */
  report(): TrafficReport;
}

/** A line longer than this is not a request line. It is counted as not read. */
export const TRAFFIC_MAX_LINE = 16 * 1024;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** What one line says, as far as this reads it. */
interface Parsed {
  /** The user-agent, in lower case. Null when the line has no such field. */
  agent: string | null;
  status: number | null;
  /** When the request was made, in milliseconds since 1970. */
  time: number | null;
  /** The day as the log writes it: year x 10000 + month x 100 + day. */
  day: number | null;
  /** The client address, used once to tell visits apart. */
  client: string;
  /** What the request was for. */
  action: TrafficAction;
}

/** A date as a day number and the milliseconds at its start, or null when there is no such day since 2000. */
function dayOf(year: number, month: number, date: number): { day: number; start: number } | null {
  const start = Date.UTC(year, month - 1, date);
  const back = new Date(start);
  if (year < 2000 || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== date) return null;
  return { day: year * 10000 + month * 100 + date, start };
}

/** `19/Dec/2026:10:31:07 +0000`, as the common log format writes a time. */
const CLF_TIME = /(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})/;

function clfTime(text: string): { time: number; day: number } | null {
  const match = CLF_TIME.exec(text);
  if (!match) return null;
  const month = MONTHS.indexOf((match[2] ?? '').toLowerCase()) + 1;
  const found = month > 0 ? dayOf(Number(match[3]), month, Number(match[1])) : null;
  if (!found) return null;
  const clock = (Number(match[4]) * 60 + Number(match[5])) * 60 + Number(match[6]);
  const offset = (match[7] === '-' ? -1 : 1) * (Number(match[8]) * 60 + Number(match[9])) * 60;
  return { time: found.start + (clock - offset) * 1000, day: found.day };
}

/** What a request was for, from its first line: `GET /cart HTTP/1.1`. */
function requested(request: string): TrafficAction {
  const [method = '', path = ''] = request.split(' ', 2);
  return actionOf(method, path);
}

/** The quoted field that opens at `start`, with `\"` inside it read as part of it. */
function quoted(line: string, start: number): { value: string; end: number } | null {
  for (let at = start + 1; at < line.length; at += 1) {
    const code = line.charCodeAt(at);
    if (code === 92) at += 1;
    else if (code === 34) return { value: line.slice(start + 1, at), end: at + 1 };
  }
  return null;
}

/** A line of the common or combined log format, or null. */
function fromText(line: string): Parsed | null {
  // The time in square brackets, then the request in quotes: the two together mark the layout.
  const open = line.indexOf('[');
  if (open === -1) return null;
  const close = line.indexOf('] "', open);
  if (close === -1 || close - open > 40) return null;
  const when = clfTime(line.slice(open + 1, close));
  const request = quoted(line, close + 2);
  if (!request) return null;
  const after = /^ (\d{3})(?: |$)/.exec(line.slice(request.end, request.end + 5));
  if (!after) return null;
  // Before the time come the client, the identity and the user; a host name may come first of all.
  const before = line.slice(0, open).trimEnd().split(' ');
  const client = before.length >= 3 ? (before[before.length - 3] ?? '') : '';
  // After the status and the bytes: the referrer in quotes, then the user-agent in quotes.
  const fields: string[] = [];
  let at = line.indexOf('"', request.end + 4);
  while (at !== -1 && fields.length < 2) {
    const field = quoted(line, at);
    if (!field) break;
    fields.push(field.value);
    at = line.indexOf('"', field.end);
  }
  return {
    agent: fields.length === 2 ? (fields[1] ?? '').toLowerCase() : null,
    status: Number(after[1]),
    time: when?.time ?? null,
    day: when?.day ?? null,
    client,
    action: requested(request.value),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A field's name with its case and punctuation taken out: `User-Agent`, `user_agent` and `userAgent` are one name. */
const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const AGENT_NAMES = ['useragent', 'httpuseragent', 'clientrequestuseragent', 'ua'];
const STATUS_NAMES = ['status', 'statuscode', 'responsecode', 'scstatus', 'edgeresponsestatus'];
const TIME_NAMES = [
  'ts',
  'time',
  'timestamp',
  'timeiso8601',
  'timelocal',
  'datetime',
  'date',
  'edgestarttimestamp',
];
const CLIENT_NAMES = ['clientip', 'remoteip', 'remoteaddr', 'clientrequestip', 'ip'];
const METHOD_NAMES = ['method', 'requestmethod', 'httpmethod', 'clientrequestmethod', 'csmethod'];
const PATH_NAMES = ['uri', 'requesturi', 'clientrequesturi', 'requesturl', 'url', 'requestpath', 'path'];

/** A time as JSON logs write it: a number of seconds (or a finer unit) since 1970, or text. */
function jsonTime(value: unknown): { time: number; day: number } | null {
  let time: number | null = null;
  let written: { day: number } | null = null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    time = value > 1e17 ? value / 1e6 : value > 1e14 ? value / 1e3 : value > 1e11 ? value : value * 1000;
  } else if (typeof value === 'string') {
    const clf = clfTime(value);
    if (clf) return clf;
    const iso = /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}/.exec(value);
    const parsed = iso ? Date.parse(value.replace(' ', 'T')) : Number.NaN;
    if (iso && Number.isFinite(parsed)) {
      time = parsed;
      written = dayOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    }
  }
  if (time === null) return null;
  const at = new Date(time);
  const found = written ?? dayOf(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
  return found ? { time, day: found.day } : null;
}

/** A line that is one JSON object, or null when it is not one or names neither a status nor a user-agent. */
function fromJson(line: string): Parsed | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const request = isRecord(value.request) ? value.request : null;
  const places = [value, request, request?.headers, value.headers, value.httpRequest, value.response].filter(
    isRecord,
  );
  // The first of the names, in the order given, wherever it is. A list (a header's values) gives its first.
  const pick = (names: readonly string[]): unknown => {
    for (const name of names) {
      for (const place of places) {
        for (const [key, held] of Object.entries(place)) {
          if (plain(key) === name) return Array.isArray(held) ? held[0] : held;
        }
      }
    }
    return undefined;
  };
  const agent = pick(AGENT_NAMES);
  const code = Number(pick(STATUS_NAMES));
  const status = Number.isInteger(code) && code >= 100 && code <= 599 ? code : null;
  if (typeof agent !== 'string' && status === null) return null;
  const when = jsonTime(pick(TIME_NAMES));
  const client = pick(CLIENT_NAMES);
  const method = pick(METHOD_NAMES);
  const path = pick(PATH_NAMES);
  return {
    agent: typeof agent === 'string' ? agent.toLowerCase() : null,
    status,
    time: when?.time ?? null,
    day: when?.day ?? null,
    client: typeof client === 'string' ? client : '',
    // The method and the address in fields of their own, or the request's first line in one.
    action:
      typeof path !== 'string' && typeof value.request === 'string'
        ? requested(value.request)
        : actionOf(typeof method === 'string' ? method : '', typeof path === 'string' ? path : ''),
  };
}

/** A client address and a day as one number below 2^53, so that no part of the line is held. */
function visitKey(client: string, day: number | null): number {
  let a = 0x811c9dc5 ^ (day ?? 0);
  let b = 0x9e3779b9;
  for (let at = 0; at < client.length; at += 1) {
    const code = client.charCodeAt(at);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13);
  }
  b = Math.imul(b ^ (day ?? 0), 0xc2b2ae35);
  return (a >>> 0) * 0x200000 + ((b >>> 0) >>> 11);
}

const two = (n: number): string => String(n).padStart(2, '0');
const dayText = (day: number): string =>
  `${Math.floor(day / 10000)}-${two(Math.floor(day / 100) % 100)}-${two(day % 100)}`;
const dayStart = (day: number): number =>
  Date.UTC(Math.floor(day / 10000), (Math.floor(day / 100) % 100) - 1, day % 100);

const noActions = (): ActionCounts =>
  Object.fromEntries(TRAFFIC_ACTIONS.map((action) => [action, 0])) as ActionCounts;

/** Start a count. Feed it the log's lines in any order, then ask for the report. */
export function createTrafficCounter(): TrafficCounter {
  const tokens = TRAFFIC_AGENTS.map((agent) => agent.token.toLowerCase());
  const counts = TRAFFIC_AGENTS.map(() => ({ requests: 0, answered: 0, refused: 0, failed: 0, other: 0 }));
  const visits = TRAFFIC_AGENTS.map(() => new Set<number>());
  const days = TRAFFIC_AGENTS.map(() => new Set<number>());
  const actions = TRAFFIC_AGENTS.map(noActions);
  const unnamed = { requests: 0, actions: noActions() };
  let lines = 0;
  let unread = 0;
  let noUserAgent = 0;
  let firstDay: number | null = null;
  let lastDay: number | null = null;
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  return {
    add(line) {
      const text = line.trim();
      if (text === '') return;
      lines += 1;
      const parsed =
        text.length > TRAFFIC_MAX_LINE ? null : text.charCodeAt(0) === 123 ? fromJson(text) : fromText(text);
      if (parsed === null) {
        unread += 1;
        return;
      }
      const { day, time } = parsed;
      if (day !== null) {
        if (firstDay === null || day < firstDay) firstDay = day;
        if (lastDay === null || day > lastDay) lastDay = day;
      }
      if (time !== null) {
        if (firstTime === null || time < firstTime) firstTime = time;
        if (lastTime === null || time > lastTime) lastTime = time;
      }
      const agent = parsed.agent;
      if (agent === null) noUserAgent += 1;
      const index = agent === null ? -1 : tokens.findIndex((token) => agent.includes(token));
      const count = counts[index];
      const done = actions[index];
      if (!count || !done) {
        unnamed.requests += 1;
        unnamed.actions[parsed.action] += 1;
        return;
      }
      count.requests += 1;
      done[parsed.action] += 1;
      visits[index]?.add(visitKey(parsed.client, day));
      if (day !== null) days[index]?.add(day);
      const status = parsed.status;
      if (status === null) count.other += 1;
      else if (status < 400) count.answered += 1;
      else if (status === 401 || status === 403 || status === 429) count.refused += 1;
      else if (status >= 500) count.failed += 1;
      else count.other += 1;
    },
    skip() {
      lines += 1;
      unread += 1;
    },
    report() {
      const agents: AgentTraffic[] = [];
      for (const [index, agent] of TRAFFIC_AGENTS.entries()) {
        const count = counts[index];
        if (!count || count.requests === 0) continue;
        agents.push({
          ...agent,
          ...count,
          visits: visits[index]?.size ?? 0,
          days: days[index]?.size ?? 0,
          actions: { ...noActions(), ...actions[index] },
        });
      }
      return {
        lines,
        unread,
        no_user_agent: noUserAgent,
        from: firstDay === null ? null : dayText(firstDay),
        to: lastDay === null ? null : dayText(lastDay),
        days:
          firstDay === null || lastDay === null
            ? 0
            : Math.round((dayStart(lastDay) - dayStart(firstDay)) / 86_400_000) + 1,
        hours:
          firstTime === null || lastTime === null ? 0 : Math.round((lastTime - firstTime) / 360_000) / 10,
        agent_requests: agents.reduce((sum, agent) => sum + agent.requests, 0),
        agents,
        unnamed: { requests: unnamed.requests, actions: { ...unnamed.actions } },
      };
    },
  };
}

/** The shortest log a rate is taken from. Less than a day says too little about a month. */
export const TRAFFIC_MIN_HOURS = 24;

/**
 * A count over the time the log covers, as a count over 30 days, rounded. Null when the log
 * covers less than a day, or has no times: such a count cannot be turned into a rate.
 */
export function perMonth(count: number, hours: number): number | null {
  return hours >= TRAFFIC_MIN_HOURS ? Math.round((count / hours) * 24 * 30) : null;
}

const ROLE_HEADINGS: Record<TrafficRole, string> = {
  shopper: 'Agents acting for a person',
  search: 'Assistants’ search crawlers',
  training: 'Model training crawlers',
  test: 'AgentryPoint’s own test browser',
};

function whole(n: number): string {
  return n.toLocaleString('en-GB');
}

function plural(n: number, one: string, many: string): string {
  return `${whole(n)} ${n === 1 ? one : many}`;
}

/** What could not be read, in one sentence, or null when every line was read. */
export function unreadSentence(report: TrafficReport): string | null {
  if (report.unread === 0) return null;
  const layouts = 'the combined log format, or one JSON object a line';
  return report.unread === report.lines
    ? `None of the ${plural(report.lines, 'line', 'lines')} is in a layout this reads: ${layouts}.`
    : `${plural(report.unread, 'line is', 'lines are')} not in a layout this reads (${layouts}) and ${report.unread === 1 ? 'is' : 'are'} left out.`;
}

/** The report as lines of text, for a terminal. */
export function trafficLines(report: TrafficReport): string[] {
  const out: string[] = [];
  const read = report.lines - report.unread;
  const unread = unreadSentence(report);
  if (read === 0) return [unread ?? 'The log is empty.'];
  const span =
    report.from === null || report.to === null
      ? 'No date could be read in it.'
      : report.from === report.to
        ? `All on ${report.from}.`
        : `From ${report.from} to ${report.to}: ${plural(report.days, 'day', 'days')}.`;
  out.push(`${plural(read, 'request', 'requests')} read. ${span}`);
  if (unread) out.push(unread);
  if (report.no_user_agent === read) {
    out.push(
      'These lines carry no user-agent, so no agent can be found. Log in the combined format to count agents.',
    );
    return out;
  }
  if (report.agents.length === 0) {
    out.push('None of them names an AI agent this command knows.');
    return out;
  }
  out.push(`${plural(report.agent_requests, 'request names', 'requests name')} an AI agent.`);
  for (const role of TRAFFIC_ROLES) {
    const agents = report.agents.filter((agent) => agent.role === role);
    if (agents.length === 0) continue;
    out.push('', ROLE_HEADINGS[role]);
    const width = Math.max(...agents.map((agent) => agent.token.length));
    for (const agent of agents) {
      const parts = [
        plural(agent.requests, 'request', 'requests'),
        plural(agent.visits, 'visit', 'visits'),
        `on ${plural(agent.days, 'day', 'days')}`,
        `${whole(agent.answered)} answered`,
        `${whole(agent.refused)} turned away`,
        `${whole(agent.failed)} failed`,
      ];
      if (agent.other > 0) parts.push(`${whole(agent.other)} other`);
      out.push(`  ${agent.token.padEnd(width)}  ${parts.join(', ')}`);
    }
    if (role === 'shopper') {
      const visits = agents.reduce((sum, agent) => sum + agent.visits, 0);
      const monthly = perMonth(visits, report.hours);
      out.push(
        monthly === null
          ? '  The log covers less than a day, so no rate over 30 days is given.'
          : `  That is about ${plural(monthly, 'visit', 'visits')} in 30 days at this rate.`,
      );
    }
  }
  const refused = report.agents
    .filter((agent) => agent.role !== 'test' && agent.refused > 0 && agent.refused * 2 >= agent.requests)
    .map((agent) => agent.token);
  if (refused.length > 0) {
    out.push(
      '',
      `Turned away half the time or more: ${refused.join(', ')}. "Turned away" is an answer of 401, 403 or 429, which a firewall or a bot rule gives.`,
    );
  }
  out.push(
    '',
    'An agent is recognised by the name in its user-agent, which anyone can send. A visit is one agent from one client address on one day.',
  );
  return out;
}
