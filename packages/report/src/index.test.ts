import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CheckSummary, type RunResult, summarise } from '@agentrypoint/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fiveRuns, journey, makeRun } from './fixture.ts';
import { renderReport } from './index.ts';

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
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; media-src data:; style-src &#39;unsafe-inline&#39;; script-src &#39;none&#39;">',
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
    expect(scripty).toContain('--accent:#176B5B');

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
