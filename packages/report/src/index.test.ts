import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { handoverFor, handoverText } from '@agentrypoint/fixer';
import { type CheckSummary, type Fix, type RunResult, summarise } from '@agentrypoint/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fiveRuns, journey, makeRun } from './fixture.ts';
import { esc } from './html.ts';
import { describeAction, renderReport } from './index.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agentrypoint-report-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

describe('renderReport', () => {
  it('contains no script and carries the content security policy', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    // The fixture's fix snippet itself contains "<script" text: it must only appear escaped.
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script');
    expect(html).toContain(
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; media-src data:; style-src &#39;unsafe-inline&#39;; script-src &#39;none&#39;; form-action &#39;none&#39;; base-uri &#39;none&#39;">',
    );
    expect(html).not.toMatch(/<link|@import|url\(|(src|href)="https?:/i);
  });

  it('escapes page, model and journey text', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const run = makeRun({
      agent_claim: { success: true, message: evil },
      cause_reason: evil,
      steps: [
        { ...makeRun().steps[0]!, url: evil, note: evil, target: { ref: 'e', role: 'button', name: evil } },
      ],
      findings: [{ kind: 'instruction_followed', detail: evil }],
      error: evil,
    });
    const html = await renderReport(summarise({ ...journey, name: evil, goal: evil }, [run]), {
      evidenceDir: dir,
    });
    expect(html).not.toContain(evil);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toMatch(/<img src=x/);
  });

  it('says that typed text was hidden, and does not show the marker as if it had been typed', () => {
    const step = makeRun().steps[0]!;
    const password = { ref: 'e4', role: 'textbox', name: 'Password' };
    expect(
      describeAction({ ...step, action: { type: 'type', ref: 'e4', text: '(hidden)' }, target: password }),
    ).toBe('Type hidden text into "Password" (textbox)');
    expect(
      describeAction({ ...step, action: { type: 'type', ref: 'e4', text: 'TE5 7ER' }, target: password }),
    ).toBe('Type "TE5 7ER" into "Password" (textbox)');
  });

  it('shows markup as text where a summary made elsewhere holds it in place of a fixed word or a number', async () => {
    // `agentrypoint report <dir>` reads a summary.json from a folder, and the folder may be
    // somebody else's. A value the types call a number or one of three words can then be anything.
    const evil = '<img src=x onerror=alert(1)>';
    const anything = evil as never;
    const summary = JSON.parse(JSON.stringify(summarise(journey, [makeRun(), makeRun()]))) as CheckSummary;
    summary.generated_at = evil;
    for (const entry of summary.per_agent) {
      entry.agent.model = evil;
      entry.agent.fidelity = anything;
      entry.not_completed = anything;
      entry.median_effort = { steps: anything, seconds: anything, tokens: anything };
    }
    for (const run of summary.runs) {
      run.run_id = evil;
      run.ended_by = anything;
      run.origin = anything;
      run.agent.model = evil;
      run.agent.fidelity = anything;
      run.effort = { steps: anything, seconds: anything, tokens: anything };
      for (const step of run.steps) {
        step.outcome = anything;
        step.index = anything;
        step.ms = anything;
      }
    }
    const html = await renderReport(summary, { evidenceDir: dir });
    expect(html).not.toContain(evil);
    expect(html).not.toMatch(/<img src=x/);
    // The outcome of a step is one of the values that used to be written as it came.
    expect(html).toContain('<span class="chip fail">&lt;img src=x onerror=alert(1)&gt;</span>');
  });

  it('shows "4 of 5 passed" with label, model, fidelity and origin beside the agent, and flags a false success', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    expect(html).toContain('4 of 5 passed');
    expect(html).toContain('Generic agent');
    expect(html).toContain('anthropic/claude-opus-5-5');
    expect(html).toContain('Hosted run, London');
    expect(html).toMatch(/Fidelity<\/dt><dd>Generic agent/);
    expect(html).toContain('False success: the agent said it had succeeded');
    expect(html).toContain('Element not found or not labelled');
    expect(html).toContain('Check before you paste');
    expect(html).not.toMatch(/readiness score/i);
  });

  it("shows its own logo on a light band, and a caller's name on the dark one", async () => {
    const own = await renderReport(fiveRuns(), { evidenceDir: dir });
    expect(own).toContain('<header class="top own">');
    expect(own).toContain('<img class="wordmark"');
    // The name is in the artwork, so it is not written out beside it.
    expect(own).not.toContain('<span class="brand">');
    const theirs = await renderReport(fiveRuns(), { evidenceDir: dir, brand: { name: 'Acme' } });
    expect(theirs).toContain('<header class="top">');
    expect(theirs).toContain('<span class="brand">Acme</span>');
    expect(theirs).not.toContain('<img class="wordmark"');
  });

  it('applies brand overrides and ignores an unsafe logo or accent', async () => {
    const html = await renderReport(fiveRuns(), {
      evidenceDir: dir,
      brand: {
        name: 'Acme <Checks>',
        accent: '#ff0066',
        logoSvg: '<svg viewBox="0 0 1 1"><rect id="mine"/></svg>',
      },
    });
    expect(html).toContain('Acme &lt;Checks&gt;');
    expect(html).toContain('--accent:#ff0066');
    // A caller's logo is embedded as an image data address, never inlined.
    expect(html).not.toContain('id="mine"');
    const match = html.match(/<img class="logo" src="data:image\/svg\+xml;base64,([^"]+)"/);
    expect(match).not.toBeNull();
    const decoded = Buffer.from(match?.[1] ?? '', 'base64').toString('utf8');
    expect(decoded).toContain('id="mine"');
    expect(decoded).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(html).not.toContain('AgentryPoint logo');

    const scripty = await renderReport(fiveRuns(), {
      evidenceDir: dir,
      brand: { name: 'X', accent: 'red;}</style><script>', logoSvg: '<svg><script>1</script></svg>' },
    });
    // The script text is only ever inside base64 in an img, so it cannot run.
    expect(scripty).not.toMatch(/<script/i);
    expect(scripty).toContain('data:image/svg+xml;base64,');
    expect(scripty).toContain('--accent:#F47870');

    for (const logoSvg of ['<div>not an svg</div>', `<svg>${'x'.repeat(200 * 1024)}</svg>`]) {
      const fallback = await renderReport(fiveRuns(), { evidenceDir: dir, brand: { name: 'X', logoSvg } });
      expect(fallback).toContain('AgentryPoint logo');
      expect(fallback).not.toContain('data:image/svg+xml');
    }
  });

  it('embeds screenshots as data addresses and skips missing ones quietly', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'step-1.png'), PNG);
    const base = makeRun();
    const run = makeRun({
      steps: [
        { ...base.steps[0]!, screenshot: 'step-1.png' },
        { ...base.steps[0]!, index: 2, screenshot: 'missing.png' },
        { ...base.steps[0]!, index: 3, screenshot: '../../etc/secret.png' },
      ],
      evidence: { video: null, trace: 't', screenshots: ['step-1.png', 'missing.png'] },
    });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(html.match(/<img src="data:image\/png;base64,/g)).toHaveLength(1);
    expect(html).not.toContain('missing.png"');
    // Nothing outside the evidence folder is read, and its name is not shown as a picture either.
    expect(html).not.toContain('secret.png');
  });

  it('embeds video only when asked, otherwise names the file', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'run.webm'), Buffer.from('webm'));
    const run = makeRun({ evidence: { video: 'run.webm', trace: 't', screenshots: [] } });
    const off = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(off).not.toContain('<video');
    expect(off).toContain('run.webm');
    const on = await renderReport(summarise(journey, [run]), { evidenceDir: dir, embedVideo: true });
    expect(on).toContain('<video controls src="data:video/webm;base64,');
    // Embedded, the video is in the page, so there is nothing to link to.
    expect(on).not.toContain('href="./run-1/run.webm"');
  });

  it('links to the video and the trace by where they are from the report', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'run.webm'), Buffer.from('webm'));
    await writeFile(join(dir, 'run-1', 'trace.json'), '{}');
    const run = makeRun({ evidence: { video: 'run.webm', trace: 'trace.json', screenshots: [] } });
    const summary = summarise(journey, [run]);

    const beside = await renderReport(summary, { evidenceDir: dir });
    expect(beside).toContain('Video: <a class="mono" href="./run-1/run.webm">run-1/run.webm</a>');
    expect(beside).toContain('Trace: <a class="mono" href="./run-1/trace.json">run-1/trace.json</a>');

    // Written one folder up, the report still leads to the same files.
    const above = await renderReport(summary, { evidenceDir: dir, reportDir: dirname(dir) });
    expect(above).toContain(`href="./${basename(dir)}/run-1/run.webm">${basename(dir)}/run-1/run.webm</a>`);
    // Written one folder down, the address climbs out of it.
    const below = await renderReport(summary, { evidenceDir: dir, reportDir: join(dir, 'reports') });
    expect(below).toContain('href="../run-1/run.webm">../run-1/run.webm</a>');
  });

  it('never links to a file that is missing or outside the evidence folder', async () => {
    await writeFile(join(dirname(dir), 'outside.webm'), Buffer.from('webm'));
    try {
      for (const video of ['gone.webm', '../outside.webm', join(dirname(dir), 'outside.webm')]) {
        const run = makeRun({ evidence: { video, trace: '../outside.webm', screenshots: [] } });
        const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
        expect(html).not.toContain('<a class="mono"');
        expect(html).toContain('(not found beside this report)');
        expect(html).not.toContain('Trace:');
      }
    } finally {
      await rm(join(dirname(dir), 'outside.webm'), { force: true });
    }
  });

  it('encodes every part of a link, so a folder name cannot be read as anything else', async () => {
    const id = "run #1 a&b 'c'";
    await mkdir(join(dir, id), { recursive: true });
    await writeFile(join(dir, id, 'run.webm'), Buffer.from('webm'));
    const run = makeRun({ run_id: id, evidence: { video: 'run.webm', trace: 't', screenshots: [] } });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(html).toContain('href="./run%20%231%20a%26b%20&#39;c&#39;/run.webm"');
    expect(html).toContain('>run #1 a&amp;b &#39;c&#39;/run.webm</a>');
    // An id is never used as the name of a part of the page: those are numbered.
    expect(html).toContain(
      '<section class="run" id="agent-1-run-1" aria-label="Run run #1 a&amp;b &#39;c&#39;">',
    );
  });

  it('handles a summary with no runs', async () => {
    const html = await renderReport(summarise(journey, []), { evidenceDir: dir });
    expect(html).toContain('<!doctype html>');
  });
});

/** The part of the page that belongs to each agent, in order. */
function agentBlocks(html: string): string[] {
  return html.split('<article class="agent"').slice(1);
}

/** A run the engine could not finish. */
function fault(id: string, over: Partial<RunResult> = {}): RunResult {
  return makeRun({
    run_id: id,
    status: 'error',
    ended_by: 'error',
    agent_claim: null,
    checks: [],
    error: 'The model could not be reached.',
    ...over,
  });
}

describe('a pass rate is over the runs that finished with a verdict', () => {
  it('gives no rate and five not completed for five engine faults', async () => {
    const runs = [1, 2, 3, 4, 5].map((n) => fault(`run-${n}`));
    const blocks = agentBlocks(await renderReport(summarise(journey, runs), { evidenceDir: dir }));
    expect(blocks).toHaveLength(1);
    const block = blocks[0] ?? '';
    expect(block).toContain('<div class="rate">No run completed');
    expect(block).toContain('5 not completed');
    expect(block).not.toMatch(/\d+ of \d+ passed/);
    expect(block).toMatch(/Not completed<\/dt><dd>5 of 5 runs/);
    // A median of nothing is not a number about the site either.
    expect(block).not.toContain('<div class="effort"><span><b>0</b> steps');
    expect(block).toContain('No run was completed, so there is no median effort.');
  });

  it('gives "4 of 4 passed" and one not completed for four passes and one engine fault', async () => {
    const runs = [1, 2, 3, 4].map((n) => makeRun({ run_id: `run-${n}` }));
    runs.push(fault('run-5'));
    const blocks = agentBlocks(await renderReport(summarise(journey, runs), { evidenceDir: dir }));
    const block = blocks[0] ?? '';
    expect(block).toContain('<div class="rate">4 of 4 passed');
    expect(block).toContain('<span class="chip warn">1 not completed</span>');
    expect(block).not.toContain('4 of 5 passed');
    expect(block).toMatch(/Not completed<\/dt><dd>1 of 5 runs/);
    expect(block).toContain('Pass rate across the 4 runs that finished with a verdict');
  });

  it('says nothing about uncompleted runs when every run was completed', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    const block = agentBlocks(html)[0] ?? '';
    expect(block).toContain('<div class="rate">4 of 5 passed');
    expect(block).not.toMatch(/\d+ not completed/);
    expect(block).not.toContain('Not completed</dt>');
    // The rule itself is on every report, so a reader of "4 of 4" knows what the 4 is.
    expect(html).toContain('is shown as not completed and is in neither number.');
  });

  it('calls a run the engine could not finish "not completed", not a failure of the agent', async () => {
    const html = await renderReport(summarise(journey, [fault('run-1')]), { evidenceDir: dir });
    expect(html).toContain('<span class="chip warn">Not completed</span>');
    expect(html).not.toContain('hit an error');
  });

  it('keeps two models on one profile apart: each agent lists and counts only its own runs', async () => {
    const alpha = { ...makeRun().agent, model: 'custom/alpha' };
    const beta = { ...makeRun().agent, model: 'custom/beta' };
    const runs: RunResult[] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      runs.push(
        n === 3 ? fault(`alpha-${n}`, { agent: alpha }) : makeRun({ run_id: `alpha-${n}`, agent: alpha }),
      );
      runs.push(fault(`beta-${n}`, { agent: beta }));
    }
    const html = await renderReport(summarise(journey, runs), { evidenceDir: dir });
    const blocks = agentBlocks(html);
    expect(blocks).toHaveLength(2);
    const [first, second] = [blocks[0] ?? '', blocks[1] ?? ''];

    expect(first).toMatch(/Model<\/dt><dd>custom\/alpha/);
    expect(first).toContain('<div class="rate">4 of 4 passed');
    expect(first).toContain('1 not completed');
    expect(second).toMatch(/Model<\/dt><dd>custom\/beta/);
    expect(second).toContain('<div class="rate">No run completed');
    expect(second).toContain('5 not completed');

    for (const n of [1, 2, 3, 4, 5]) {
      expect(first).toContain(`aria-label="Run alpha-${n}"`);
      expect(first).not.toContain(`beta-${n}`);
      expect(second).toContain(`aria-label="Run beta-${n}"`);
      expect(second).not.toContain(`alpha-${n}`);
    }
    // Ten runs, each shown once.
    expect(html.match(/<section class="run"/g)).toHaveLength(10);
  });

  it('keeps a scripted agent and a model on the same profile apart', async () => {
    const scripted = { ...makeRun().agent, model: null };
    const runs = [
      makeRun({ run_id: 'scripted-1', agent: scripted }),
      fault('model-1'),
      makeRun({ run_id: 'model-2' }),
    ];
    const blocks = agentBlocks(await renderReport(summarise(journey, runs), { evidenceDir: dir }));
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toContain('aria-label="Run scripted-1"');
    expect(blocks[0]).not.toContain('model-1');
    expect(blocks[0]).toContain('<div class="rate">1 of 1 passed');
    expect(blocks[1]).toContain('<div class="rate">1 of 1 passed');
    expect(blocks[1]).toContain('1 not completed');
    expect(blocks[1]).not.toContain('scripted-1');
  });

  it('shows no verdict for a run the engine could not finish, whatever its result file holds', async () => {
    // As a result file from before the rule might hold it: an error that kept its verdicts.
    const verdicts = fiveRuns().runs[4] as RunResult;
    const run = fault('run-1', {
      // Before the rule, such a result also kept how the agent's part ended.
      ended_by: 'goal',
      agent_claim: { success: true, message: 'Bought it.' },
      false_success: true,
      checks: verdicts.checks,
      cause: verdicts.cause,
      cause_reason: verdicts.cause_reason,
      fix: verdicts.fix,
      error: "The run's files could not be written: EISDIR.",
    });
    const shown = async (result: RunResult): Promise<string> => {
      const html = await renderReport(summarise(journey, [result]), { evidenceDir: dir });
      return html.slice(html.indexOf('<section class="run"'));
    };

    const section = await shown(run);
    expect(section).toContain('<span class="chip warn">Not completed</span>');
    // Not "reached the goal" beside "Not completed": the run did not finish.
    expect(section).toContain('did not finish</span>');
    expect(section).not.toContain('reached the goal');
    expect(section).toContain('The run&#39;s files could not be written: EISDIR.');
    expect(section).toContain('No verdict: the run was not completed');
    expect(section).not.toContain('False success');
    expect(section).not.toContain('<h3>Cause</h3>');
    expect(section).not.toContain('The agent could not find the size selector.');
    expect(section).not.toContain('Suggested fix');
    expect(section).not.toContain('<span class="chip fail">Failed</span>');
    expect(section).not.toContain('<span class="chip pass">Passed</span>');
    expect(section).not.toContain('Basket empty (read from /cart.js)');
    // What the agent said is still on record: it is not a verdict.
    expect(section).toContain('Said it succeeded: Bought it.');

    // The same run, finished, shows all of it: what decides is the status, nothing else.
    const finished = await shown({ ...run, status: 'failed', ended_by: 'gave_up' });
    expect(finished).toContain('gave up</span>');
    expect(finished).toContain('False success');
    expect(finished).toContain('<h3>Cause</h3>');
    expect(finished).toContain('Suggested fix');
    expect(finished).toContain('Basket empty (read from /cart.js)');
  });

  it('applies the same rule to a summary written before the rule existed', async () => {
    const runs = [1, 2, 3, 4].map((n) => makeRun({ run_id: `run-${n}` }));
    runs.push(fault('run-5'));
    const now = summarise(journey, runs);
    // As an older engine wrote it: no count of uncompleted runs, and the fault inside the total.
    const before: CheckSummary = {
      ...now,
      per_agent: now.per_agent.map(({ not_completed: _absent, ...entry }) => ({ ...entry, total: 5 })),
    };
    const block = agentBlocks(await renderReport(before, { evidenceDir: dir }))[0] ?? '';
    expect(block).toContain('<div class="rate">4 of 4 passed');
    expect(block).toContain('1 not completed');
    expect(block).not.toContain('4 of 5 passed');
  });
});

/** The fifth run of the fixture: failed, with a cause, a reason and a fix. */
function failedRun(over: Partial<RunResult> = {}): RunResult {
  return { ...(fiveRuns().runs[4] as RunResult), ...over };
}

/** Each answer block of the page: one for each cause of an agent's failed runs. */
function answers(html: string): string[] {
  return html
    .split('<section class="why"')
    .slice(1)
    .map((part) => part.slice(0, part.indexOf('</section>')));
}

describe('the report leads with the answer', () => {
  it('puts the cause, where the run stopped and the fix above the runs', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    const block = agentBlocks(html)[0] ?? '';
    const rate = block.indexOf('<div class="rate">4 of 5 passed');
    const why = block.indexOf('<section class="why"');
    const firstRun = block.indexOf('<section class="run"');
    expect(rate).toBeGreaterThan(-1);
    expect(why).toBeGreaterThan(rate);
    expect(firstRun).toBeGreaterThan(why);
    expect(block).toContain('<span class="chip warn">Some runs failed</span>');

    const found = answers(html);
    expect(found).toHaveLength(1);
    const answer = found[0] ?? '';
    expect(answer).toContain('id="agent-1-c1" aria-label="Why 1 run failed"');
    expect(answer).toContain('<p class="eyebrow">Cause of 1 failed run</p>');
    expect(answer).toContain('<h3 class="cause">Element not found or not labelled</h3>');
    expect(answer).toContain('<p class="reason">The agent could not find the size selector.</p>');
    expect(answer).toContain(
      '<h4>Where it stopped</h4><p><b>Step 1.</b> Click &quot;Add to basket&quot; (button) <span class="chip pass">ok</span></p>',
    );
    expect(answer).toContain('<p class="small">https://shop.example/</p>');
    expect(answer).toContain(
      'The agent gave up there, or its script could not carry on. <a href="#agent-1-run-5">Run 5</a> has every step.',
    );
    expect(answer).toContain(
      '<h4>Suggested fix</h4><div class="fix"><p><span class="title">Add accessible names to buttons and form fields</span>',
    );
    expect(answer).toContain('Give the size selector a label.');
    expect(answer).toContain('&lt;script src=&quot;https://cdn.example.com/x.js&quot;&gt;&lt;/script&gt;');
    expect(answer).toContain('<b>Check before you paste.</b>');
    expect(answer).toContain('nothing is applied for you.');

    // The failed run points up to the fix. The snippet is on the page once as a snippet, and once
    // more inside the plain text to paste, which is closed until a reader opens it.
    const run = block.slice(block.indexOf('id="agent-1-run-5"'));
    expect(run).toContain(
      '<p>Suggested fix: <a href="#agent-1-c1">Add accessible names to buttons and form fields</a></p>',
    );
    expect(html.match(/<pre>/g)).toHaveLength(1);
    expect(html.match(/<pre class="text">/g)).toHaveLength(1);
  });

  it('writes the fix a second time, to be handed over: plain words, who makes the change, where, and what to check', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    const answer = answers(html)[0] ?? '';
    const fix = failedRun().fix as Fix;
    // The words are the fixer's template for the cause and the platform, and nothing from the page.
    const handover = handoverFor('element_not_found', 'shopify');
    expect(handover.where.length).toBeGreaterThan(0);

    expect(answer.indexOf('<h4>To hand it over</h4><dl class="handover">')).toBeGreaterThan(
      answer.indexOf('<h4>Suggested fix</h4>'),
    );
    expect(answer).toContain(`<dt>In plain words, for the store's owner</dt><dd>${esc(handover.owner)}</dd>`);
    expect(answer).toContain(`<dt>Who usually makes the change</dt><dd>${esc(handover.who)}</dd>`);
    expect(answer).toContain('<dt>Where</dt><dd><ul class="plain">');
    for (const place of handover.where) expect(answer).toContain(`<li>${esc(place)}</li>`);
    if (handover.source) expect(answer).toContain(`<p class="small">${esc(handover.source)}</p>`);
    expect(answer).toContain(
      `<dt>Afterwards</dt><dd>${esc(handover.check)} A fix is a starting point, not a guarantee.</dd>`,
    );

    // The whole of it as plain text, closed until asked for, and opened without a script.
    expect(answer).toContain(
      `<details class="paste"><summary>The same as plain text, to paste into a ticket or an email</summary><pre class="text">${esc(handoverText(fix))}</pre></details>`,
    );
    expect(html).not.toContain('<script');
  });

  it('hands over the general version for a cause with no stored fix, and offers no text to paste', async () => {
    const html = await renderReport(summarise(journey, [failedRun({ fix: null })]), { evidenceDir: dir });
    const answer = answers(html)[0] ?? '';
    const general = handoverFor('element_not_found', 'generic');
    expect(answer).toContain(`<dt>Who usually makes the change</dt><dd>${esc(general.who)}</dd>`);
    expect(answer).toContain(`<dd>${esc(general.owner)}</dd>`);
    expect(answer).not.toContain('<details class="paste">');
    expect(html).not.toContain('<pre');
  });

  it('hands nothing over for a failed run with no cause', async () => {
    const html = await renderReport(
      summarise(journey, [failedRun({ cause: null, cause_reason: null, fix: null })]),
      { evidenceDir: dir },
    );
    expect(html).toContain('No fix is suggested for a run with no cause.');
    expect(html).not.toContain('To hand it over');
    expect(html).not.toContain('class="handover"');
  });

  it('says in words how the agent did, and never as a score for the site', async () => {
    const passed = await renderReport(summarise(journey, [makeRun()]), { evidenceDir: dir });
    expect(passed).toContain('<span class="chip pass">Every completed run passed</span>');
    expect(answers(passed)).toHaveLength(0);
    const none = await renderReport(summarise(journey, [failedRun()]), { evidenceDir: dir });
    expect(none).toContain('<span class="chip fail">No run passed</span>');
    expect(none).toContain('<div class="rate">0 of 1 passed');
    for (const html of [passed, none]) {
      expect(html).toContain('It is not a score for the site.');
      expect(html).not.toMatch(/readiness score|\bgrade\b/i);
    }
  });

  it('shows the screenshot of the step a failed run stopped at beside its cause', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'step-001.png'), PNG);
    await writeFile(join(dir, 'run-1', 'step-002.png'), PNG);
    const step = makeRun().steps[0]!;
    const run = failedRun({
      run_id: 'run-1',
      steps: [
        { ...step, screenshot: 'step-001.png' },
        { ...step, index: 2, outcome: 'failed', note: 'Covered by a banner.', screenshot: 'step-002.png' },
      ],
    });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    const answer = answers(html)[0] ?? '';
    expect(answer).toMatch(
      /<figure><span class="zoomable">.*alt="Screenshot after step 2".*<figcaption>The page after step 2, where the run stopped\.<\/figcaption><\/figure>/,
    );
    expect(answer).toContain('<b>Step 2.</b>');
    expect(answer).toContain('<span class="chip fail">failed</span>');
    expect(answer).toContain('<p class="small">Covered by a banner.</p>');
    // One picture beside the cause, and one for each step in the strip below.
    expect(html.match(/<img src="data:image\/png;base64,/g)).toHaveLength(3);
    expect(html).toContain('<li class="frame fail">');

    // With no screenshot of the last step, the last one the run has is shown, and is said to be that.
    const earlier = failedRun({
      run_id: 'run-1',
      steps: [
        { ...step, screenshot: 'step-001.png' },
        { ...step, index: 2, outcome: 'failed' },
      ],
    });
    const other = answers(await renderReport(summarise(journey, [earlier]), { evidenceDir: dir }))[0] ?? '';
    expect(other).toContain(
      '<figcaption>The page after step 1, the last screenshot of the run.</figcaption>',
    );
  });

  it('shows a cause once for the runs that share it, the most common first', async () => {
    const wall = {
      cause: 'login_wall' as const,
      cause_reason: 'The agent was asked to sign in.',
      fix: null,
    };
    const runs = [
      failedRun({ run_id: 'run-1', ...wall }),
      failedRun({ run_id: 'run-2' }),
      makeRun({ run_id: 'run-3' }),
      failedRun({ run_id: 'run-4' }),
      failedRun({ run_id: 'run-5' }),
    ];
    const html = await renderReport(summarise(journey, runs), { evidenceDir: dir });
    const found = answers(html);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('<p class="eyebrow">Cause of 3 failed runs</p>');
    expect(found[0]).toContain('<h3 class="cause">Element not found or not labelled</h3>');
    expect(found[0]).toContain(
      '<a href="#agent-1-run-2">Run 2</a> has every step. It is the first of the 3 runs filed under this cause.',
    );
    expect(found[1]).toContain('<p class="eyebrow">Cause of 1 failed run</p>');
    expect(found[1]).toContain('<h3 class="cause">Login wall before checkout</h3>');
    // A run with no fix of its own is given the usual fix for its cause, and no snippet.
    expect(found[1]).toContain('<h4>Suggested fix</h4><div class="fix"><p><span class="title">');
    expect(found[1]).not.toContain('<pre>');
    expect(html.match(/<pre>/g)).toHaveLength(1);
    // Each failed run leads to its own cause.
    expect(html).toContain('<a href="#agent-1-c1">Add accessible names to buttons and form fields</a>');
    // A mark for each run leads to it.
    expect(html).toContain('<a class="dot fail" href="#agent-1-run-1" title="Run 1: failed">1</a>');
    expect(html).toContain('<a class="dot pass" href="#agent-1-run-3" title="Run 3: passed">3</a>');
  });

  it('gives no cause and no fix for a run the engine could not finish', async () => {
    const kept = failedRun();
    const run = fault('run-1', { cause: kept.cause, cause_reason: kept.cause_reason, fix: kept.fix });
    const html = await renderReport(summarise(journey, [run, fault('run-2')]), { evidenceDir: dir });
    expect(answers(html)).toHaveLength(0);
    expect(html).not.toContain('Suggested fix');
    expect(html).not.toContain('<pre>');
    expect(html).not.toContain('class="chip fail"');
    expect(html).toContain('<a class="dot warn" href="#agent-1-run-1" title="Run 1: not completed">1</a>');
  });

  it('gives each agent its own answer and its own rate, and no number across agents', async () => {
    const scripted = { ...makeRun().agent, model: null, label: 'Scripted agent' };
    const runs = [failedRun({ run_id: 'a-1', agent: scripted }), makeRun({ run_id: 'b-1' })];
    const html = await renderReport(summarise(journey, runs), { evidenceDir: dir });
    const blocks = agentBlocks(html);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toContain('<section class="why" id="agent-1-c1"');
    expect(blocks[1]).not.toContain('<section class="why"');
    expect(html).toContain(
      '<nav class="agents" aria-label="Agents"><a href="#agent-1"><span class="name">Scripted agent</span><span class="r">0 of 1 passed</span></a>',
    );
    expect(html).toContain(
      '<a href="#agent-2"><span class="name">Generic agent · anthropic/claude-opus-5-5</span><span class="r">1 of 1 passed</span></a>',
    );
    expect(html).not.toContain('1 of 2 passed');
  });
});

describe('the page needs no script', () => {
  it('enlarges a screenshot with a radio button and its label', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'step-001.png'), PNG);
    const run = makeRun({ steps: [{ ...makeRun().steps[0]!, screenshot: 'step-001.png' }] });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    // One button means "none": it is checked when the page opens, and every "close" is its label.
    expect(html).toContain(
      '<input class="zoom" type="radio" name="zoom" id="z0" checked aria-label="No screenshot enlarged">',
    );
    expect(html).toContain(
      '<span class="zoomable"><input class="zoom" type="radio" name="zoom" id="z1" aria-label="Enlarge: Screenshot after step 1">' +
        '<label class="shot" for="z1"><img src="data:image/png;base64,',
    );
    expect(html).toContain('alt="Screenshot after step 1" decoding="async"></label>');
    expect(html).toContain('<label class="shade" for="z0"><span>Close</span></label></span>');
    // The step in the list leads to the same picture.
    expect(html).toContain('<span class="see"> · <label for="z1">Screenshot</label></span>');
    expect(html).toContain('.zoom:checked+.shot img{position:fixed');
    expect(html).toContain('.zoom:checked~.shade{display:block');
    expect(html).not.toMatch(/<script|\son[a-z]+\s*=|javascript:/i);
  });

  it("follows the reader's light or dark theme, and prints on white", async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('@media screen and (prefers-color-scheme:dark){');
    expect(html).toContain('@media print{');
    // The dark theme is for a screen only, so a printed page is never dark.
    expect(html).not.toMatch(/@media \(prefers-color-scheme/);
  });

  it('shows a check that could not look as neither passed nor failed', async () => {
    const run = failedRun({
      false_success: false,
      checks: [
        { check: { url_contains: '/cart' }, passed: true, detail: 'URL is /cart' },
        {
          check: { basket_has: { text: 'T-shirt' } },
          passed: false,
          unread: true,
          detail: 'The basket has no form this check can read.',
        },
      ],
    });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(html).toContain(
      '<li><span class="chip warn">Not read</span> The basket holds &quot;T-shirt&quot;<br>',
    );
    expect(html).toContain('<h4>What the judge found</h4><p>1 of 2 checks could not be read</p>');
    expect(html).not.toContain('<span class="chip fail">Failed</span> The basket holds');
  });

  it("says when the runs were in a phone's window, and shows their screenshots upright", async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'step-001.png'), PNG);
    const steps = [{ ...makeRun().steps[0]!, screenshot: 'step-001.png' }];
    const phone = await renderReport(summarise(journey, [makeRun({ screen: 'phone', steps })]), {
      evidenceDir: dir,
    });
    expect(phone).toMatch(/Screen<\/dt><dd>phone<\/dd>/);
    expect(phone).toContain('<ol class="film phone" aria-label="Screenshots, one after each step">');
    // A run in the usual window says nothing about it, as its result does not.
    const desktop = await renderReport(summarise(journey, [makeRun({ steps })]), { evidenceDir: dir });
    expect(desktop).not.toContain('Screen</dt>');
    expect(desktop).toContain('<ol class="film" aria-label="Screenshots, one after each step">');
  });

  it('shows what the basket held when the run ended, as evidence', async () => {
    const run = makeRun({
      basket: {
        source: 'shopify',
        lines: [
          {
            title: 'Blue <b>shirt</b>',
            variant: 'M',
            quantity: 2,
            unit_price: { amount: 18, currency: 'GBP' },
            url: null,
            product_id: null,
            variant_id: null,
          },
        ],
        total: { amount: 36, currency: 'GBP' },
      },
    });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(html).toContain('<h3>The basket at the end</h3>');
    expect(html).toContain(
      '<tr><td>Blue &lt;b&gt;shirt&lt;/b&gt;</td><td>M</td><td class="num">2</td><td class="num">18.00 GBP</td></tr>',
    );
    expect(html).toContain(
      'Total 36.00 GBP. Read from Shopify&#39;s cart data. It is evidence: the success checks decide the run.',
    );
  });
});
