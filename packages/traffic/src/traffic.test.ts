import { describe, expect, test } from 'vitest';
import { createLineFeeder, sniffLog } from './read.ts';
import {
  createTrafficCounter,
  perMonth,
  TRAFFIC_AGENTS,
  TRAFFIC_MAX_LINE,
  TRAFFIC_ROLES,
  trafficLines,
} from './traffic.ts';

const CHATGPT =
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const GPTBOT =
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.3; +https://openai.com/gptbot';
const PERSON = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36';

/** One line of the combined log format. */
function line(
  ip: string,
  day: string,
  path: string,
  status: number,
  agent: string,
  clock = '10:31:07',
): string {
  return `${ip} - - [${day}:${clock} +0000] "GET ${path} HTTP/1.1" ${status} 5120 "-" "${agent}"`;
}

function count(lines: string[]) {
  const counter = createTrafficCounter();
  for (const one of lines) counter.add(one);
  return counter.report();
}

describe('the agents that are counted', () => {
  test('each has a name of its own that is not part of another', () => {
    const tokens = TRAFFIC_AGENTS.map((agent) => agent.token.toLowerCase());
    expect(new Set(tokens).size).toBe(tokens.length);
    for (const token of tokens) {
      expect(tokens.filter((other) => other.includes(token))).toEqual([token]);
    }
    for (const agent of TRAFFIC_AGENTS) {
      expect(agent.id).toMatch(/^[a-z0-9-]+$/);
      expect(TRAFFIC_ROLES).toContain(agent.role);
    }
  });
});

describe('counting a log in the combined format', () => {
  test('requests, visits, days and how the store answered, for each agent that is named', () => {
    const report = count([
      line('203.0.113.7', '18/Dec/2026', '/', 200, CHATGPT),
      line('203.0.113.7', '18/Dec/2026', '/products/tea', 200, CHATGPT),
      line('203.0.113.7', '19/Dec/2026', '/cart', 403, CHATGPT),
      line('203.0.113.9', '19/Dec/2026', '/', 429, CHATGPT),
      line('198.51.100.2', '19/Dec/2026', '/robots.txt', 301, GPTBOT),
      line('198.51.100.2', '19/Dec/2026', '/missing', 404, GPTBOT),
      line('198.51.100.2', '19/Dec/2026', '/broken', 502, GPTBOT),
      line('192.0.2.44', '17/Dec/2026', '/', 200, PERSON),
      '',
    ]);
    expect(report).toMatchObject({
      lines: 8,
      unread: 0,
      no_user_agent: 0,
      from: '2026-12-17',
      to: '2026-12-19',
      days: 3,
      hours: 48,
      agent_requests: 7,
    });
    expect(report.agents.map((agent) => agent.id)).toEqual(['chatgpt-user', 'gptbot']);
    expect(report.agents[0]).toMatchObject({
      token: 'ChatGPT-User',
      role: 'shopper',
      requests: 4,
      // One address on the 18th, the same one on the 19th, and another on the 19th.
      visits: 3,
      days: 2,
      answered: 2,
      refused: 2,
      failed: 0,
      other: 0,
    });
    expect(report.agents[1]).toMatchObject({
      requests: 3,
      visits: 1,
      days: 1,
      answered: 1,
      failed: 1,
      other: 1,
    });
  });

  test('a name counts only in the user-agent: not in the page address, and not in the referrer', () => {
    const report = count([
      line('192.0.2.44', '19/Dec/2026', '/blog/chatgpt-user-agent-explained', 200, PERSON),
      `192.0.2.44 - - [19/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 5 "https://blog.example/how-to-block-claudebot" "${PERSON}"`,
      // A training crawler reading a page about a shopper agent is still the training crawler.
      line('198.51.100.2', '19/Dec/2026', '/blog/chatgpt-user-agent-explained', 200, GPTBOT),
    ]);
    expect(report.agents.map((agent) => [agent.id, agent.requests])).toEqual([['gptbot', 1]]);
  });

  test('a name is found whatever its case, and a person’s browser is never counted', () => {
    const report = count([
      line('203.0.113.7', '19/Dec/2026', '/', 200, 'claudebot/1.0'),
      line('203.0.113.7', '19/Dec/2026', '/', 200, PERSON),
      line('203.0.113.7', '19/Dec/2026', '/', 200, 'Mozilla/5.0 Chrome/143.0 AgentryPointBot/0.1'),
    ]);
    expect(report.agents.map((agent) => [agent.id, agent.role])).toEqual([
      ['claudebot', 'training'],
      ['agentrypointbot', 'test'],
    ]);
  });

  test('the status is the one after the request, whatever the request or the page address holds', () => {
    const report = count([
      // A quote and a number inside the request itself, as Apache writes a broken request.
      `203.0.113.7 - - [19/Dec/2026:10:00:00 +0000] "GET /a\\" 200 b HTTP/1.1" 403 12 "-" "${CHATGPT}"`,
      // A date in the page address is not the request's date.
      line('203.0.113.7', '19/Dec/2026', '/slots?from=2024-01-01T09:00', 200, CHATGPT),
    ]);
    expect(report).toMatchObject({ from: '2026-12-19', to: '2026-12-19', days: 1 });
    expect(report.agents[0]).toMatchObject({ requests: 2, answered: 1, refused: 1 });
  });

  test('with a host name in front, the client is still the address before the identity and the user', () => {
    const vhost = (ip: string) =>
      `shop.example:443 ${ip} - - [19/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 5 "-" "${CHATGPT}"`;
    expect(count([vhost('203.0.113.1'), vhost('203.0.113.2'), vhost('203.0.113.2')]).agents[0]?.visits).toBe(
      2,
    );
  });

  test('the common format, which has no user-agent, is read and says it holds none', () => {
    const report = count(['203.0.113.7 - - [19/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 5120']);
    expect(report).toMatchObject({ lines: 1, unread: 0, no_user_agent: 1, agent_requests: 0 });
    expect(trafficLines(report)).toEqual([
      '1 request read. All on 2026-12-19.',
      'These lines carry no user-agent, so no agent can be found. Log in the combined format to count agents.',
    ]);
  });

  test('a date that is no day, or before 2000, is not taken for the log’s date', () => {
    const report = count([
      line('203.0.113.7', '99/Dec/2026', '/', 200, CHATGPT),
      line('203.0.113.7', '01/Jan/1970', '/', 200, CHATGPT),
      line('203.0.113.7', '19/Dec/2026', '/', 200, CHATGPT),
    ]);
    expect(report).toMatchObject({ from: '2026-12-19', to: '2026-12-19', days: 1, hours: 0 });
    expect(report.agents[0]).toMatchObject({ requests: 3, days: 1 });
  });

  test('the time is read with its offset', () => {
    const report = count([
      `203.0.113.7 - - [19/Dec/2026:23:30:00 -0500] "GET / HTTP/1.1" 200 5 "-" "${CHATGPT}"`,
      `203.0.113.7 - - [20/Dec/2026:05:30:00 +0000] "GET / HTTP/1.1" 200 5 "-" "${CHATGPT}"`,
    ]);
    // 23:30 at five hours behind is 04:30 the next day: one hour before the second line.
    expect(report).toMatchObject({ from: '2026-12-19', to: '2026-12-20', days: 2, hours: 1 });
  });
});

describe('counting a log of JSON lines', () => {
  test('reads what Caddy writes: a number for the time, the user-agent as a list in the request’s headers', () => {
    const caddy = (ts: number, ip: string, status: number, agent: string, uri = '/') =>
      JSON.stringify({
        level: 'info',
        ts,
        logger: 'http.log.access',
        msg: 'handled request',
        request: { remote_ip: ip, client_ip: ip, method: 'GET', uri, headers: { 'User-Agent': [agent] } },
        status,
      });
    const day = Date.UTC(2026, 11, 17, 12) / 1000;
    const report = count([
      caddy(day + 0.123, '203.0.113.7', 200, CHATGPT),
      caddy(day + 86400, '203.0.113.7', 403, CHATGPT, '/blog/gptbot?from=2024-01-01T09:00'),
      caddy(day + 172800, '203.0.113.7', 200, CHATGPT),
      caddy(day + 172800, '192.0.2.44', 200, PERSON),
    ]);
    expect(report).toMatchObject({
      lines: 4,
      unread: 0,
      from: '2026-12-17',
      to: '2026-12-19',
      days: 3,
      hours: 48,
    });
    expect(report.agents).toHaveLength(1);
    // One address on three days is three visits.
    expect(report.agents[0]).toMatchObject({
      id: 'chatgpt-user',
      requests: 3,
      visits: 3,
      answered: 2,
      refused: 1,
    });
  });

  test('reads the usual flat names too, and a time as text', () => {
    const report = count([
      `{"time":"2026-12-19T10:31:07Z","remote_addr":"203.0.113.7","status":"403","http_user_agent":"${CHATGPT}"}`,
      `{"timestamp":"2026-12-20 08:00:00","clientIp":"2001:db8::1","statusCode":200,"userAgent":"Perplexity-User/1.0"}`,
    ]);
    expect(report).toMatchObject({ from: '2026-12-19', to: '2026-12-20', days: 2 });
    expect(report.agents.map((agent) => [agent.id, agent.refused, agent.answered, agent.visits])).toEqual([
      ['chatgpt-user', 1, 0, 1],
      ['perplexity-user', 0, 1, 1],
    ]);
  });

  test('a JSON line that is not a request is not read', () => {
    expect(
      count(['{"level":"info","msg":"server started; ChatGPT-User welcome"}', '[1,2]', '{broken']),
    ).toMatchObject({
      lines: 3,
      unread: 3,
      agent_requests: 0,
    });
  });
});

describe('what the requests were for', () => {
  const none = { discovery: 0, basket: 0, account: 0, checkout: 0, other: 0 };

  test('is counted for each agent, and for every request that names none', () => {
    const post = (path: string, agent: string) =>
      line('203.0.113.7', '19/Dec/2026', path, 200, agent).replace('"GET ', '"POST ');
    const report = count([
      line('203.0.113.7', '19/Dec/2026', '/', 200, CHATGPT),
      line('203.0.113.7', '19/Dec/2026', '/en-gb/products/tea?ref=a', 200, CHATGPT),
      post('/cart/add.js', CHATGPT),
      line('203.0.113.7', '19/Dec/2026', '/checkout', 403, CHATGPT),
      line('198.51.100.2', '19/Dec/2026', '/robots.txt', 200, GPTBOT),
      line('192.0.2.44', '19/Dec/2026', '/warenkorb', 200, PERSON),
      line('192.0.2.44', '19/Dec/2026', '/account/login', 200, PERSON),
      // A line with no user-agent names no agent either.
      '192.0.2.44 - - [19/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 5120',
      'not a request at all',
    ]);
    expect(report.agents.map((agent) => [agent.id, agent.actions])).toEqual([
      ['chatgpt-user', { ...none, discovery: 2, basket: 1, checkout: 1 }],
      ['gptbot', { ...none, discovery: 1 }],
    ]);
    expect(report.unnamed).toEqual({
      requests: 3,
      actions: { ...none, discovery: 1, basket: 1, account: 1 },
    });
    // Every line that was read is in exactly one place, under exactly one action.
    expect(report.agent_requests + report.unnamed.requests).toBe(report.lines - report.unread);
    for (const { requests, actions } of [...report.agents, report.unnamed]) {
      expect(Object.values(actions).reduce((sum, n) => sum + n, 0)).toBe(requests);
    }
  });

  test('a log of nothing has every count at nought', () => {
    expect(count([]).unnamed).toEqual({ requests: 0, actions: none });
  });

  test('is read from JSON lines too: the method and the address apart, or the request whole', () => {
    const report = count([
      `{"status":200,"http_user_agent":"${CHATGPT}","request_method":"POST","request_uri":"/cart/add"}`,
      `{"status":200,"http_user_agent":"${CHATGPT}","request":"GET /checkout HTTP/1.1"}`,
      JSON.stringify({
        status: 200,
        request: { method: 'GET', uri: '/products/tea', headers: { 'User-Agent': [CHATGPT] } },
      }),
      `{"EdgeResponseStatus":200,"ClientRequestUserAgent":"${CHATGPT}","ClientRequestMethod":"GET","ClientRequestURI":"/account"}`,
      // An address with no method, and neither: what the request did is not known.
      `{"status":200,"http_user_agent":"${CHATGPT}","url":"/products/tea"}`,
      `{"status":200,"http_user_agent":"${CHATGPT}"}`,
    ]);
    expect(report.agents[0]?.actions).toEqual({
      discovery: 1,
      basket: 1,
      account: 1,
      checkout: 1,
      other: 2,
    });
  });

  test('a request that is not a method and an address is counted as something else', () => {
    const broken = `203.0.113.7 - - [19/Dec/2026:10:00:00 +0000] "\\x16\\x03" 400 0 "-" "${CHATGPT}"`;
    expect(count([broken]).agents[0]?.actions).toEqual({ ...none, other: 1 });
  });
});

describe('what is not read', () => {
  test('a line in another layout is counted as not read, and is searched for no agent', () => {
    const report = count([
      'ChatGPT-User came by',
      // A load balancer's layout: the status comes before the request.
      `h2 2026-12-19T10:00:00.000Z app/lb 203.0.113.7:443 10.0.0.1:80 0.001 0.002 0.000 403 403 34 366 "GET https://shop.example:443/ HTTP/2.0" "${CHATGPT}" - -`,
      'x'.repeat(TRAFFIC_MAX_LINE + 1),
      line('203.0.113.7', '19/Dec/2026', '/', 200, CHATGPT),
    ]);
    expect(report).toMatchObject({ lines: 4, unread: 3, agent_requests: 1 });
    expect(trafficLines(report)[1]).toBe(
      '3 lines are not in a layout this reads (the combined log format, or one JSON object a line) and are left out.',
    );
  });

  test('a file in which nothing is read says so, and an empty one says it is empty', () => {
    expect(trafficLines(count(['\u0000\u0001garbage', 'more']))).toEqual([
      'None of the 2 lines is in a layout this reads: the combined log format, or one JSON object a line.',
    ]);
    expect(trafficLines(count([]))).toEqual(['The log is empty.']);
  });

  test('the report holds no address, and no line', () => {
    const report = count([line('203.0.113.7', '19/Dec/2026', '/secret-page', 200, CHATGPT)]);
    expect(JSON.stringify(report)).not.toContain('203.0.113.7');
    expect(JSON.stringify(report)).not.toContain('secret-page');
  });

  test('many visits are told apart: a number stands for each address and day', () => {
    const counter = createTrafficCounter();
    for (let n = 0; n < 20_000; n += 1) {
      const ip = `10.${n % 250}.${Math.floor(n / 250) % 250}.${n % 7}`;
      counter.add(line(ip, `${String(10 + (n % 20)).padStart(2, '0')}/Dec/2026`, '/', 200, CHATGPT));
    }
    const seen = new Set<string>();
    for (let n = 0; n < 20_000; n += 1) {
      seen.add(`10.${n % 250}.${Math.floor(n / 250) % 250}.${n % 7} ${10 + (n % 20)}`);
    }
    expect(counter.report().agents[0]?.visits).toBe(seen.size);
  });
});

describe('a count as a rate', () => {
  test('is the count over the hours from the first request to the last, taken to 30 days', () => {
    expect(perMonth(14, 7 * 24)).toBe(60);
    expect(perMonth(24, 24)).toBe(720);
    expect(perMonth(1, 90 * 24)).toBe(0);
  });

  test('is not given for less than a day, however many visits', () => {
    expect(perMonth(5, 0)).toBeNull();
    expect(perMonth(2, 1)).toBeNull();
    expect(perMonth(500, 23.9)).toBeNull();
  });

  test('a day’s log that turns over in the morning touches two days and is still one day long', () => {
    const lines = Array.from({ length: 24 }, (_, hour) => {
      const at = new Date(Date.UTC(2026, 11, 18, 6, 25) + hour * 3_600_000 + (hour === 23 ? 3_600_000 : 0));
      const day = `${String(at.getUTCDate()).padStart(2, '0')}/Dec/2026`;
      const clock = `${String(at.getUTCHours()).padStart(2, '0')}:25:00`;
      return line(`203.0.113.${hour}`, day, '/', 200, CHATGPT, clock);
    });
    const report = count(lines);
    expect(report).toMatchObject({ days: 2, hours: 24 });
    expect(trafficLines(report)).toContain('  That is about 720 visits in 30 days at this rate.');
  });
});

describe('the report as text', () => {
  test('says what was read, each agent under what it is for, and what the figures are', () => {
    const text = trafficLines(
      count([
        line('203.0.113.7', '18/Dec/2026', '/', 200, CHATGPT),
        line('203.0.113.9', '19/Dec/2026', '/', 403, CHATGPT),
        line('203.0.113.9', '19/Dec/2026', '/cart', 403, CHATGPT),
        line('198.51.100.2', '19/Dec/2026', '/', 200, GPTBOT),
        line('192.0.2.44', '19/Dec/2026', '/', 200, PERSON),
      ]),
    );
    expect(text[0]).toBe('5 requests read. From 2026-12-18 to 2026-12-19: 2 days.');
    expect(text[1]).toBe('4 requests name an AI agent.');
    expect(text).toContain('Agents acting for a person');
    expect(text).toContain(
      '  ChatGPT-User  3 requests, 2 visits, on 2 days, 1 answered, 2 turned away, 0 failed',
    );
    expect(text).toContain('  That is about 60 visits in 30 days at this rate.');
    expect(text).toContain('Model training crawlers');
    expect(text.join('\n')).toContain('Turned away half the time or more: ChatGPT-User.');
    expect(text.at(-1)).toContain('which anyone can send');
    expect(text.at(-1)).toContain('one client address on one day');
    expect(text.join('\n')).not.toContain('%');
  });

  test('gives no rate for a log shorter than a day, and says so', () => {
    const text = trafficLines(
      count([
        line('203.0.113.7', '19/Dec/2026', '/', 200, CHATGPT, '10:00:00'),
        line('203.0.113.8', '19/Dec/2026', '/', 200, CHATGPT, '11:00:00'),
      ]),
    );
    expect(text).toContain('  The log covers less than a day, so no rate over 30 days is given.');
    expect(text.join('\n')).not.toContain('at this rate');
  });

  test('says so when no line names an agent', () => {
    expect(trafficLines(count([line('192.0.2.44', '19/Dec/2026', '/', 200, PERSON)]))).toEqual([
      '1 request read. All on 2026-12-19.',
      'None of them names an AI agent this command knows.',
    ]);
  });
});

describe('reading a file’s bytes', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const LOG = [
    line('203.0.113.7', '18/Dec/2026', '/', 200, CHATGPT),
    line('203.0.113.8', '19/Dec/2026', '/', 403, CHATGPT),
    line('198.51.100.2', '19/Dec/2026', '/', 200, GPTBOT),
  ].join('\r\n');

  function fed(chunks: Uint8Array[], encoding?: 'utf-8' | 'utf-16le' | 'utf-16be') {
    const counter = createTrafficCounter();
    const feeder = createLineFeeder(counter, encoding);
    for (const chunk of chunks) feeder.feed(chunk);
    feeder.end();
    return counter.report();
  }

  test('tells a gzip file, a zip archive and UTF-16 from plain text by the first bytes', () => {
    expect(sniffLog(Uint8Array.of(0x1f, 0x8b, 8, 0))).toBe('gzip');
    expect(sniffLog(Uint8Array.of(0x50, 0x4b, 3, 4))).toBe('zip');
    expect(sniffLog(Uint8Array.of(0xff, 0xfe, 0x32, 0))).toBe('utf-16le');
    expect(sniffLog(Uint8Array.of(0xfe, 0xff, 0, 0x32))).toBe('utf-16be');
    expect(sniffLog(bytes('203.0.113.7 - -'))).toBe('text');
    expect(sniffLog(new Uint8Array())).toBe('text');
  });

  test('gives the same count however the file is cut into pieces', () => {
    const whole = fed([bytes(LOG)]);
    expect(whole).toMatchObject({ lines: 3, unread: 0, agent_requests: 3 });
    const all = bytes(LOG);
    for (const size of [1, 7, 64, 200]) {
      const chunks: Uint8Array[] = [];
      for (let at = 0; at < all.length; at += size) chunks.push(all.subarray(at, at + size));
      expect(fed(chunks), `pieces of ${size}`).toEqual(whole);
    }
  });

  test('reads UTF-16, as Windows PowerShell writes a redirected file', () => {
    const text = `\ufeff${LOG}\r\n`;
    const le = new Uint8Array(text.length * 2);
    for (let at = 0; at < text.length; at += 1) {
      le[at * 2] = text.charCodeAt(at) & 0xff;
      le[at * 2 + 1] = text.charCodeAt(at) >> 8;
    }
    expect(sniffLog(le)).toBe('utf-16le');
    expect(fed([le], 'utf-16le')).toEqual(fed([bytes(LOG)]));
  });

  test('a stretch with no line break is counted once as not read, and never held', () => {
    const counter = createTrafficCounter();
    const feeder = createLineFeeder(counter);
    const piece = bytes('x'.repeat(8192));
    const started = Date.now();
    for (let n = 0; n < 4000; n += 1) feeder.feed(piece);
    feeder.feed(bytes(`\n${line('203.0.113.7', '19/Dec/2026', '/', 200, CHATGPT)}\n`));
    feeder.end();
    expect(counter.report()).toMatchObject({ lines: 2, unread: 1, agent_requests: 1 });
    // 32 MB with no line break: a moment, not the half minute a growing buffer takes.
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
