import { type RunResult, summarise } from '@agentrypoint/spec';
import { describe, expect, it } from 'vitest';
import { renderJUnit, renderMarkdownSummary } from './ci.ts';
import { fiveRuns, journey, makeRun } from './fixture.ts';

/** A run that failed at a control whose name the page chose. */
function failedAt(name: string, over: Partial<RunResult> = {}): RunResult {
  return makeRun({
    run_id: 'run-failed',
    status: 'failed',
    ended_by: 'gave_up',
    cause: 'consent_banner',
    cause_reason: 'A cookie or consent banner covered the page and the agent could not get past it.',
    steps: [
      {
        index: 2,
        at: '2026-12-06T10:00:05Z',
        url: 'https://shop.example/collections/all?ref=1',
        action: { type: 'click', ref: 'e7' },
        target: { ref: 'e7', role: 'link', name },
        outcome: 'failed',
        ms: 16,
        tokens_in: 0,
        tokens_out: 0,
      },
    ],
    ...over,
  });
}

/**
 * Reads the document as a parser would, far enough to say that it is well formed: every tag closes
 * the one opened last, every attribute is quoted, and no `<` or bare `&` is left in text.
 */
function elements(xml: string): { name: string; attributes: Record<string, string>; text: string }[] {
  const found: { name: string; attributes: Record<string, string>; text: string }[] = [];
  const open: number[] = [];
  const body = xml.replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n/, '');
  expect(body).not.toBe(xml);
  const tag = /<(\/?)([A-Za-z]+)((?:\s+[A-Za-z_-]+="[^"<]*")*)\s*(\/?)>/y;
  let at = 0;
  while (at < body.length) {
    const next = body.indexOf('<', at);
    const text = body.slice(at, next === -1 ? body.length : next);
    expect(text).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos);)/);
    expect(text).not.toContain('>');
    const last = open.at(-1);
    if (last !== undefined) (found[last] as { text: string }).text += text;
    else expect(text.trim()).toBe('');
    if (next === -1) break;
    tag.lastIndex = next;
    const match = tag.exec(body);
    expect(match, `a tag at ${next}: ${body.slice(next, next + 60)}`).not.toBeNull();
    const [whole, closing, name, attributeText, selfClosing] = match as RegExpExecArray;
    if (closing) {
      const opened = open.pop();
      expect(opened === undefined ? null : found[opened]?.name).toBe(name);
    } else {
      const attributes: Record<string, string> = {};
      for (const [, key, value] of (attributeText ?? '').matchAll(/([A-Za-z_-]+)="([^"]*)"/g)) {
        expect(value).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos);)/);
        attributes[key as string] = (value as string)
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>')
          .replaceAll('&quot;', '"')
          .replaceAll('&apos;', "'")
          .replaceAll('&amp;', '&');
      }
      found.push({ name: name as string, attributes, text: '' });
      if (!selfClosing) open.push(found.length - 1);
    }
    at = next + (whole as string).length;
  }
  expect(open).toEqual([]);
  return found;
}

const unescaped = (text: string): string =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');

describe('renderJUnit', () => {
  it('gives one suite for each agent and one case for each run, with the counts a build system adds up', () => {
    const all = elements(renderJUnit(fiveRuns()));
    const [root] = all;
    expect(root).toMatchObject({
      name: 'testsuites',
      attributes: { name: 'AgentryPoint: Buy a medium T-shirt', tests: '5', failures: '1', errors: '0' },
    });
    const suites = all.filter((element) => element.name === 'testsuite');
    expect(suites).toHaveLength(1);
    expect(suites[0]?.attributes).toMatchObject({
      name: 'generic-claude (anthropic/claude-opus-5-5)',
      tests: '5',
      failures: '1',
      errors: '0',
      skipped: '0',
    });
    const cases = all.filter((element) => element.name === 'testcase');
    expect(cases.map((element) => element.attributes.name)).toEqual([
      'run 1 of 5',
      'run 2 of 5',
      'run 3 of 5',
      'run 4 of 5',
      'run 5 of 5',
    ]);
    for (const element of cases) {
      expect(element.attributes.classname).toBe('Buy a medium T-shirt');
      expect(element.attributes.time).toBe('41.300');
    }
    // Five runs of 41.3 seconds.
    expect(root?.attributes.time).toBe('206.500');
    expect(suites[0]?.attributes.time).toBe('206.500');
  });

  it('files a failed run under its cause, and says where it stopped, why, and what to fix', () => {
    const all = elements(renderJUnit(fiveRuns()));
    const failures = all.filter((element) => element.name === 'failure');
    expect(failures).toHaveLength(1);
    expect(failures[0]?.attributes).toEqual({
      message: 'Element not found or not labelled',
      type: 'element_not_found',
    });
    expect(unescaped(failures[0]?.text ?? '').split('\n')).toEqual([
      'Stopped at: step 1, Click "Add to basket" (button)',
      'Page: https://shop.example/',
      'Why: The agent could not find the size selector.',
      'Fix: Add accessible names to buttons and form fields. Give the size selector a label.',
    ]);
  });

  it('gives the typical fix of the cause for a run that has none of its own', () => {
    const xml = renderJUnit(summarise(journey, [failedAt('Blue cotton t-shirt')]));
    const [failure] = elements(xml).filter((element) => element.name === 'failure');
    expect(failure?.attributes).toEqual({
      message: 'Cookie or consent banner covers the page',
      type: 'consent_banner',
    });
    expect(unescaped(failure?.text ?? '').split('\n')).toEqual([
      'Stopped at: step 2, Click "Blue cotton t-shirt" (link): failed',
      'Page: https://shop.example/collections/all',
      'Why: A cookie or consent banner covered the page and the agent could not get past it.',
      'Typical fix: Make the banner dismissible by keyboard and label its buttons.',
    ]);
  });

  it('a run the engine could not finish is an error, never a failure of the store', () => {
    const runs = [
      makeRun({ run_id: 'a' }),
      makeRun({
        run_id: 'b',
        status: 'error',
        ended_by: 'error',
        error: 'The model could not be reached.',
        steps: [],
      }),
    ];
    const all = elements(renderJUnit(summarise(journey, runs)));
    expect(all[0]?.attributes).toMatchObject({ tests: '2', failures: '0', errors: '1' });
    const errors = all.filter((element) => element.name === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.attributes).toEqual({
      message: 'The run was not completed. It is not a result about the site.',
      type: 'not_completed',
    });
    expect(errors[0]?.text).toBe('The model could not be reached.');
    expect(all.filter((element) => element.name === 'failure')).toEqual([]);
  });

  it('keeps two agents apart: two models on one profile are two suites, each counted on its own', () => {
    const other = { ...makeRun().agent, model: 'openai/some-model' };
    const runs = [
      makeRun({ run_id: 'a' }),
      makeRun({ run_id: 'b', agent: other }),
      failedAt('Shop all', { run_id: 'c', agent: other }),
    ];
    const all = elements(renderJUnit(summarise(journey, runs)));
    const suites = all.filter((element) => element.name === 'testsuite');
    expect(suites.map((suite) => suite.attributes.name)).toEqual([
      'generic-claude (anthropic/claude-opus-5-5)',
      'generic-claude (openai/some-model)',
    ]);
    expect(suites.map((suite) => [suite.attributes.tests, suite.attributes.failures])).toEqual([
      ['1', '0'],
      ['2', '1'],
    ]);
    expect(
      all.filter((element) => element.name === 'testcase').map((element) => element.attributes.name),
    ).toEqual(['run 1 of 1', 'run 1 of 2', 'run 2 of 2']);
  });

  it('an agent with no model is named as one', () => {
    const scripted = { ...makeRun().agent, profile: 'scripted', model: null };
    const all = elements(renderJUnit(summarise(journey, [makeRun({ agent: scripted })])));
    expect(all.find((element) => element.name === 'testsuite')?.attributes.name).toBe('scripted (no model)');
  });

  it('stays one well-formed document whatever a page named its controls', () => {
    const hostile = `"]]></failure><testcase name='x'/> & \u0000\u0007\u001b[31m \ud800 \ufffe end`;
    const xml = renderJUnit(
      summarise({ ...journey, name: 'A & B <journey> "quoted"' }, [
        failedAt(hostile, { cause_reason: `Why ${hostile}`, error: hostile }),
      ]),
    );
    const all = elements(xml);
    expect(all.filter((element) => element.name === 'testcase')).toHaveLength(1);
    expect(all[0]?.attributes.name).toBe('AgentryPoint: A & B <journey> "quoted"');
    // Nothing a parser of XML 1.0 refuses: no control character but a line break, no lone surrogate.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the characters XML does not allow are the point
    expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/);
    expect(xml.isWellFormed()).toBe(true);
    const [failure] = all.filter((element) => element.name === 'failure');
    expect(unescaped(failure?.text ?? '')).toContain(`"]]></failure><testcase name='x'/> &`);
  });

  it('leaves out what an address carries after its path, in a page and in a step that went to one', () => {
    // A query string, a fragment or a name before the host can hold a token. A build system shows
    // these files to everyone who can see the build.
    const went = (url: string, to: string): RunResult =>
      failedAt('x', {
        steps: [
          {
            index: 1,
            at: '2026-12-06T10:00:05Z',
            url,
            action: { type: 'goto', url: to },
            outcome: 'blocked',
            ms: 1,
            tokens_in: 0,
            tokens_out: 0,
          },
        ],
      });
    const runs = [
      went(
        'https://user:secret-a@shop.example/cart?token=secret-b#secret-c',
        'https://user:secret-d@shop.example/checkout?key=secret-e#secret-f',
      ),
      // An address that is not a whole one is read as the browser reads it: from the page it was on.
      went('https://shop.example/cart?token=secret-g', '/checkout?key=secret-h#secret-i'),
      // So are the ways a browser lets a host be written: backslashes, and blanks or control characters first.
      went('https://shop.example/', '\\\\user:secret-j@other.example\\a?secret-k'),
      went('https://shop.example/', ' \t\u0001//user:secret-l@other.example/b?secret-m'),
      // With no page to read it from, only what one parser makes of it is said.
      went('not an address ?secret-n', '//user:secret-o@other.example/c?secret-p'),
      went('/cart?token=secret-q', '/checkout?key=secret-r'),
      went('about:blank?secret-s', 'data:text/html,secret-t'),
      went('https://shop.example/', 'https://exa mple.example/secret-u?secret-v'),
      // A whole address is read as one before it is read from the page: with a page of the same
      // kind, an address without its two slashes would otherwise be taken for a path.
      went('https://shop.example/', 'https:user:secret-w@other.example/d'),
      went('https://shop.example/', 'https:/user:secret-x@other.example/e'),
      // What is written like a name and a password inside a path is left out as well.
      went('https://shop.example/a/user:secret-y@b/c', '/user:secret-z@other.example/f'),
    ];
    const summary = summarise(journey, runs);
    for (const text of [renderJUnit(summary), renderMarkdownSummary(summary)]) {
      expect(text).not.toMatch(/secret-[a-z]/);
    }
    const failures = elements(renderJUnit(summary)).filter((element) => element.name === 'failure');
    expect(failures.map((failure) => unescaped(failure.text).split('\n').slice(0, 2))).toEqual([
      ['Stopped at: step 1, Go to https://shop.example/checkout: blocked', 'Page: https://shop.example/cart'],
      ['Stopped at: step 1, Go to https://shop.example/checkout: blocked', 'Page: https://shop.example/cart'],
      ['Stopped at: step 1, Go to https://other.example/a: blocked', 'Page: https://shop.example/'],
      ['Stopped at: step 1, Go to https://other.example/b: blocked', 'Page: https://shop.example/'],
      ['Stopped at: step 1, Go to //other.example/c: blocked', 'Page: /not%20an%20address%20'],
      ['Stopped at: step 1, Go to /checkout: blocked', 'Page: /cart'],
      ['Stopped at: step 1, Go to data:: blocked', 'Page: about:blank'],
      ['Stopped at: step 1, Go to an address that could not be read: blocked', 'Page: https://shop.example/'],
      ['Stopped at: step 1, Go to https://other.example/d: blocked', 'Page: https://shop.example/'],
      ['Stopped at: step 1, Go to https://other.example/e: blocked', 'Page: https://shop.example/'],
      [
        'Stopped at: step 1, Go to https://shop.example/other.example/f: blocked',
        'Page: https://shop.example/a/b/c',
      ],
    ]);
    // A path may hold an `@` that is no password: it is kept.
    const scoped = summarise(journey, [went('https://shop.example/@shop/a', '/package/@scope/name')]);
    expect(renderJUnit(scoped)).toContain(
      'Go to https://shop.example/package/@scope/name: blocked\nPage: https://shop.example/@shop/a',
    );
  });

  it('cuts what a page wrote to a length a page of results can hold', () => {
    // A job summary has a size limit, and one long name must not be what fills it.
    const long = failedAt('n'.repeat(5000), { cause_reason: 'Why.' });
    const last = long.steps.at(-1);
    if (last) last.url = `https://shop.example/${'p'.repeat(5000)}`;
    const summary = summarise(journey, [long]);
    const [failure] = elements(renderJUnit(summary)).filter((element) => element.name === 'failure');
    const lines = unescaped(failure?.text ?? '').split('\n');
    expect(lines[0]).toBe(`Stopped at: step 2, Click "${'n'.repeat(292)}…: failed`);
    expect(lines[1]).toBe(`Page: https://shop.example/${'p'.repeat(278)}…`);
    for (const line of renderMarkdownSummary(summary).split('\n')) expect(line.length).toBeLessThan(400);
  });

  it('is still a document when no run was made', () => {
    const all = elements(renderJUnit(summarise(journey, [])));
    expect(all).toHaveLength(1);
    expect(all[0]?.attributes).toMatchObject({ tests: '0', failures: '0', errors: '0', time: '0.000' });
  });
});

/**
 * The text outside every code span: what a reader of Markdown would take as markup. A backtick after
 * a backslash is a backtick and opens nothing, so the pair is kept as text.
 */
function outsideCode(markdown: string): string {
  let out = '';
  let at = 0;
  while (at < markdown.length) {
    const character = markdown[at] as string;
    if (character === '\\') {
      out += markdown.slice(at, at + 2);
      at += 2;
      continue;
    }
    if (character !== '`') {
      out += character;
      at += 1;
      continue;
    }
    let length = 0;
    while (markdown[at + length] === '`') length += 1;
    const fence = '`'.repeat(length);
    // The span ends at the next run of exactly as many.
    let end = at + length;
    for (;;) {
      end = markdown.indexOf(fence, end);
      expect(end, 'every code span is closed').not.toBe(-1);
      if (markdown[end + length] !== '`' && markdown[end - 1] !== '`') break;
      while (markdown[end] === '`') end += 1;
    }
    expect(markdown.slice(at, end)).not.toContain('\n');
    at = end + length;
  }
  return out;
}

describe('renderMarkdownSummary', () => {
  it('names the journey, and gives each agent its pass rate in a table', () => {
    const lines = renderMarkdownSummary(fiveRuns()).split('\n');
    expect(lines.slice(0, 9)).toEqual([
      '## Agent check: Buy a medium T-shirt',
      '',
      // The address as a browser reads it, so a site with no path has the path of its home page.
      'Site: `https://shop.example/`',
      '',
      'Goal: Add a medium T-shirt to the basket',
      '',
      '| Agent | Model | Fidelity | Result |',
      '| --- | --- | --- | --- |',
      '| generic-claude | anthropic/claude-opus-5-5 | Generic agent | 4 of 5 passed |',
    ]);
  });

  it('says for an agent with a failed run what stopped it, where, why and what to fix', () => {
    const text = renderMarkdownSummary(fiveRuns());
    expect(text).toContain(
      [
        '### generic-claude (anthropic/claude-opus-5-5): Element not found or not labelled',
        '',
        '- Stopped at: step 1, `Click "Add to basket" (button)`',
        '- Page: `https://shop.example/`',
        '- Why: The agent could not find the size selector.',
        '- Fix: Add accessible names to buttons and form fields. Give the size selector a label.',
        '- 1 run claimed success that the checks did not confirm.',
      ].join('\n'),
    );
    expect(text.trimEnd().split('\n').at(-1)).toBe(
      'The report is `report.html` in the same folder as this file, with a video and a trace of each run.',
    );
    expect(text.endsWith('\n')).toBe(true);
  });

  it('has no failure to describe when every run passed', () => {
    const text = renderMarkdownSummary(summarise(journey, [makeRun(), makeRun({ run_id: 'run-2' })]));
    expect(text).toContain('| generic-claude | anthropic/claude-opus-5-5 | Generic agent | 2 of 2 passed |');
    expect(text).not.toContain('###');
  });

  it('counts a run that was not completed beside the rate, and says it is not about the site', () => {
    const runs = [
      makeRun(),
      makeRun({ run_id: 'b', status: 'error', ended_by: 'error', error: 'No model.' }),
    ];
    const text = renderMarkdownSummary(summarise(journey, runs));
    expect(text).toContain('| 1 of 1 passed (1 not completed) |');
    expect(text).toContain(
      '1 run was not completed. It is not in the pass rate and is not a result about the site.',
    );
  });

  it('gives the typical fix of the cause, and the other causes with their counts', () => {
    const runs = [
      failedAt('Shop all', { run_id: 'a' }),
      failedAt('Shop all', { run_id: 'b' }),
      failedAt('Sign in', { run_id: 'c', cause: 'login_wall', cause_reason: 'Asked to sign in.' }),
    ];
    const text = renderMarkdownSummary(summarise(journey, runs));
    expect(text).toContain(
      '### generic-claude (anthropic/claude-opus-5-5): Cookie or consent banner covers the page',
    );
    expect(text).toContain('- Stopped at: step 2, `Click "Shop all" (link)`: failed');
    expect(text).toContain('- Page: `https://shop.example/collections/all`');
    expect(text).toContain('- Typical fix: Make the banner dismissible by keyboard and label its buttons.');
    expect(text).toContain('- That is the first of 2 runs with this cause. The report has each of them.');
    expect(text).toContain('- Other causes: Login wall before checkout (1 run).');
  });

  it('never lets text from a page be markup: it is shown as code, on one line', () => {
    // The name a page gave a control, as a step's record holds it.
    const hostile =
      'x` ``<img src=x onerror=alert(1)> [click](https://evil.example) | @someone\n# heading\n- item ```';
    const text = renderMarkdownSummary(summarise(journey, [failedAt(hostile)]));
    expect(text).toContain('evil.example');
    const plain = outsideCode(text);
    expect(plain).not.toMatch(/<img|\]\(|evil\.example|someone|heading|item/);
    // The span is closed by more backticks than the page wrote in a row, so it ends where it should.
    expect(plain).toContain(
      '- Stopped at: step 2, : failed\n- Page: \n- Why: A cookie or consent banner covered the page',
    );
    const line = text.split('\n').find((candidate) => candidate.startsWith('- Stopped at:'));
    expect(line).toBe(
      '- Stopped at: step 2, ````Click "x` ``<img src=x onerror=alert(1)> [click](https://evil.example) | @someone # heading - item ```" (link)````: failed',
    );
  });

  it('writes the sentences of a result as text, whatever they hold', () => {
    // A reason and a fix are the engine's own words. They are still not trusted to be free of markup.
    const markup = 'x` ``<img src=x onerror=alert(1)> [click](target) | @someone\n# heading\n- item ```';
    const text = renderMarkdownSummary(
      summarise(journey, [
        failedAt('Shop all', {
          cause_reason: `Why ${markup}`,
          fix: {
            cause: 'consent_banner',
            title: `Title ${markup}`,
            summary: `Summary ${markup}`,
            platform: 'generic',
            snippet: null,
            flags: [],
          },
        }),
      ]),
    );
    expect(text).not.toMatch(/<img|(?<!\\)\]|(?<!\\)`{2}|@someone/);
    expect(text).not.toMatch(/^# heading/m);
    expect(text).not.toMatch(/^- item/m);
    expect(text).toContain(
      '- Why: Why x\\` \\`\\`&lt;img src=x onerror=alert\\(1\\)&gt; \\[click\\]\\(target\\) \\| &#64;someone \\# heading - item \\`\\`\\`',
    );
    // Every line is one the summary wrote: a heading, a table row, a list item, a sentence, or empty.
    for (const line of text.split('\n')) {
      expect(line).toMatch(/^(## Agent check: |Site: |Goal: |\| |### |- |The report is |$)/);
    }
  });

  it('writes what the journey file says as text, not as markup', () => {
    const text = renderMarkdownSummary(
      summarise(
        {
          name: 'Buy <b>now</b> | [x](https://evil.example)',
          site: 'https://shop.example/`',
          goal: 'Add *one* <img src=x> to the basket\n## and more',
        },
        [makeRun()],
      ),
    );
    const plain = outsideCode(text);
    expect(plain).not.toMatch(/<b>|<img|\]\(https/);
    expect(plain).toContain('&lt;b&gt;now&lt;/b&gt;');
    expect(text).not.toMatch(/^## and more/m);
    // A star that would have made italics is written as a star.
    expect(plain).toContain('\\*one\\*');
  });

  it('gives the site as far as its path: no name, no password, and nothing that follows a ?', () => {
    // A journey for a copy of a store kept for testing can hold the way in: a name and a password
    // before the host, or a key after a ?. The summary is for a job's page, which more people can
    // read than the journey file.
    const keyed = { ...journey, site: 'https://someone:A-PASSWORD@staging.shop.example/shop/?key=A-KEY#top' };
    const text = renderMarkdownSummary(summarise(keyed, [makeRun()]));
    expect(text).toContain('\nSite: `https://staging.shop.example/shop/`\n');
    for (const secret of ['someone', 'A-PASSWORD', 'A-KEY', '#top'])
      expect(text, secret).not.toContain(secret);
    // The JUnit file, which a build system shows too, names no site at all.
    const xml = renderJUnit(summarise(keyed, [makeRun(), failedAt('consent_banner')]));
    for (const secret of ['someone', 'A-PASSWORD', 'A-KEY']) expect(xml, secret).not.toContain(secret);
  });

  it('is still a summary when no run was made', () => {
    const text = renderMarkdownSummary(summarise(journey, []));
    expect(text).toContain('No run was made.');
    expect(text).not.toContain('| --- |');
  });
});
