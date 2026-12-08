import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import {
  type AgentAction,
  type AgentIdentity,
  type AgentSummary,
  type CheckOutcome,
  type CheckSummary,
  FAILURE_CAUSES,
  FIDELITY_LABELS,
  type Finding,
  passRateText,
  type RunResult,
  type StepRecord,
  type SuccessCheck,
  summarise,
} from '@agentrypoint/spec';
import { esc } from './html.ts';
import { stylesheet } from './style.ts';

export interface ReportOptions {
  /** Directory holding the run folders the summary's evidence paths are relative to. */
  evidenceDir: string;
  embedVideo?: boolean;
  brand?: { name: string; logoSvg?: string; accent?: string };
}

export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; script-src 'none'";

const DEFAULT_ACCENT = '#176B5B';

const DEFAULT_LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 200" role="img" aria-label="AgentryPoint logo">' +
  '<path d="M16 190 L88 31 Q101 5 120 5 Q139 5 152 31 L224 190 L176 190 L120 67 L64 190 Z" fill="#176B5B"/>' +
  '<path d="M24 165 C76 149 111 127 146 98 C167 81 184 61 194 39" fill="none" stroke="#A8792F" stroke-width="15" stroke-linecap="round"/>' +
  '<circle cx="197" cy="32" r="18" fill="#A8792F"/><circle cx="197" cy="32" r="7" fill="#F8F6F0"/></svg>';

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

const MAX_LOGO_BYTES = 200 * 1024;

/**
 * A caller's logo is never inlined. It goes in an <img> as a data: address, where an SVG cannot run script or
 * fetch anything. Not starting with <svg, or over 200 KB, falls back to the built-in logo (which stays inline).
 */
function logoHtml(svg: string | undefined): string {
  if (!svg || !/^\s*<svg[\s>]/i.test(svg) || Buffer.byteLength(svg, 'utf8') > MAX_LOGO_BYTES)
    return DEFAULT_LOGO;
  const withNamespace = /^\s*<svg[^>]*\sxmlns\s*=/i.test(svg)
    ? svg
    : svg.replace(/^\s*<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return `<img class="logo" src="data:image/svg+xml;base64,${Buffer.from(withNamespace, 'utf8').toString('base64')}" alt="">`;
}

function safeAccent(value: string | undefined): string {
  return value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : DEFAULT_ACCENT;
}

/** Read a file from inside the evidence folder as a data: address. A missing or out-of-folder file is skipped quietly. */
async function dataUri(root: string, candidates: string[]): Promise<string | null> {
  const base = resolve(root);
  for (const candidate of candidates) {
    const full = resolve(base, candidate);
    const rel = relative(base, full);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
    const mime = MIME[extname(full).toLowerCase()];
    if (!mime) continue;
    try {
      const bytes = await readFile(full);
      return `data:${mime};base64,${bytes.toString('base64')}`;
    } catch {
      // not there: try the next place, then skip
    }
  }
  return null;
}

function describeCheck(check: SuccessCheck): string {
  if ('url_contains' in check) return `The address contains "${check.url_contains}"`;
  if ('url_matches' in check) return `The address matches ${check.url_matches}`;
  if ('basket_has' in check) {
    const b = check.basket_has;
    const parts = [
      b.text ? `"${b.text}"` : null,
      b.size ? `size ${b.size}` : null,
      b.quantity ? `at least ${b.quantity}` : null,
    ].filter(Boolean);
    return `The basket holds ${parts.length > 0 ? parts.join(', ') : 'an item'}`;
  }
  if ('element_visible' in check) {
    const e = check.element_visible;
    return `${e.role ? `A ${e.role}` : 'An element'} named "${e.name}" is visible`;
  }
  if ('text_visible' in check) return `The text "${check.text_visible}" is visible`;
  return `Judged: ${check.judge}`;
}

function describeAction(step: StepRecord): string {
  const a: AgentAction = step.action;
  const target = step.target ? `"${step.target.name}" (${step.target.role})` : null;
  switch (a.type) {
    case 'click':
      return `Click ${target ?? a.ref}`;
    case 'type':
      return `Type "${a.text}" into ${target ?? a.ref}${a.submit ? ' and submit' : ''}`;
    case 'select':
      return `Choose "${a.value}" in ${target ?? a.ref}`;
    case 'scroll':
      return `Scroll ${a.direction}`;
    case 'goto':
      return `Go to ${a.url}`;
    case 'back':
      return 'Go back';
    case 'wait':
      return `Wait ${a.seconds} s`;
    case 'finish':
      return `Finish (${a.success ? 'success' : 'not successful'}): ${a.message}`;
    case 'give_up':
      return `Give up: ${a.reason}`;
  }
}

const ENDED_BY: Record<RunResult['ended_by'], string> = {
  goal: 'reached the goal',
  stop_point: 'stopped at the stop point',
  step_limit: 'ran out of steps',
  timeout: 'ran out of time',
  gave_up: 'gave up',
  refused: 'refused',
  // Not the agent's doing and not the site's: the engine could not finish the run, or it was stopped.
  // The run's own error text, shown below, says which.
  error: 'did not finish',
};

/**
 * How the run ended. A run the engine could not finish did not finish, whatever its result file
 * says about the agent's part: one written before that rule may still hold, say, `goal`.
 */
function endedBy(run: RunResult): string {
  return ENDED_BY[run.status === 'error' ? 'error' : run.ended_by];
}

function statusChip(status: RunResult['status']): string {
  if (status === 'passed') return '<span class="chip pass">Passed</span>';
  if (status === 'failed') return '<span class="chip fail">Failed</span>';
  return '<span class="chip warn">Not completed</span>';
}

function number(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-GB') : (Math.round(n * 10) / 10).toLocaleString('en-GB');
}

function effortLine(e: { steps: number; seconds: number; tokens: number }, label = ''): string {
  return (
    `<div class="effort">${label ? `<span>${esc(label)}</span>` : ''}` +
    `<span><b>${number(e.steps)}</b> steps</span><span><b>${number(e.seconds)}</b> seconds</span>` +
    `<span><b>${number(e.tokens)}</b> tokens</span></div>`
  );
}

function checksHtml(checks: CheckOutcome[]): string {
  if (checks.length === 0) return '<p>No success checks were run.</p>';
  return `<ul class="plain">${checks
    .map(
      (c) =>
        `<li><span class="chip ${c.passed ? 'pass' : 'fail'}">${c.passed ? 'Passed' : 'Failed'}</span> ` +
        `${esc(describeCheck(c.check))}<br><span class="small">${esc(c.detail)}</span></li>`,
    )
    .join('')}</ul>`;
}

function findingsHtml(findings: Finding[]): string {
  if (findings.length === 0) return '';
  return `<h3>Findings</h3><ul class="plain">${findings
    .map(
      (f) =>
        `<li><b>${esc(f.kind.replaceAll('_', ' '))}</b>${f.step !== undefined ? ` (step ${esc(f.step)})` : ''}: ${esc(f.detail)}</li>`,
    )
    .join('')}</ul>`;
}

function fixHtml(run: RunResult): string {
  const fix = run.fix;
  if (!fix) return '';
  const snippet = fix.snippet
    ? `<pre><code>${esc(fix.snippet.code)}</code></pre><p class="small">Snippet language: ${esc(fix.snippet.language)}. This is a proposal for a person to review and apply; nothing is applied for you.</p>`
    : '';
  const flags =
    fix.flags.length > 0
      ? `<div class="note"><b>Check before you paste.</b> This snippet contains:<ul class="plain">${fix.flags
          .map((f) => `<li class="mono">${esc(f)}</li>`)
          .join('')}</ul></div>`
      : '';
  return `<h3>Suggested fix</h3><div class="fix"><p><b>${esc(fix.title)}</b> <span class="small">(${esc(fix.platform)})</span></p><p>${esc(fix.summary)}</p>${snippet}${flags}</div>`;
}

async function stepsHtml(run: RunResult, evidenceDir: string, seen: Set<string>): Promise<string> {
  if (run.steps.length === 0) return '<p>No steps were recorded.</p>';
  const items: string[] = [];
  for (const step of run.steps) {
    let img = '';
    if (step.screenshot) {
      seen.add(step.screenshot);
      const uri = await dataUri(evidenceDir, [`${run.run_id}/${step.screenshot}`, step.screenshot]);
      if (uri) img = `<img src="${uri}" alt="Screenshot after step ${esc(step.index)}">`;
    }
    const chip =
      step.outcome === 'ok'
        ? '<span class="chip pass">ok</span>'
        : step.outcome === 'blocked'
          ? '<span class="chip warn">blocked</span>'
          : '<span class="chip fail">failed</span>';
    items.push(
      `<li><div class="line"><span class="n">${esc(step.index)}</span><span>${esc(describeAction(step))}</span>${chip}</div>` +
        `<div class="small">${esc(step.url)} · <span class="mono">${esc(number(step.ms))} ms</span>${step.note ? ` · ${esc(step.note)}` : ''}</div>${img}</li>`,
    );
  }
  return `<ol class="steps">${items.join('')}</ol>`;
}

async function evidenceHtml(
  run: RunResult,
  evidenceDir: string,
  embedVideo: boolean,
  seen: Set<string>,
): Promise<string> {
  const parts: string[] = [];
  const extra: string[] = [];
  for (const shot of run.evidence.screenshots) {
    if (seen.has(shot)) continue;
    const uri = await dataUri(evidenceDir, [`${run.run_id}/${shot}`, shot]);
    if (uri) extra.push(`<img src="${uri}" alt="Screenshot ${esc(shot)}">`);
  }
  if (extra.length > 0) parts.push(`<h3>More screenshots</h3><div class="shots">${extra.join('')}</div>`);

  const video = run.evidence.video;
  if (video) {
    if (embedVideo) {
      const uri = await dataUri(evidenceDir, [`${run.run_id}/${video}`, video]);
      parts.push(
        uri
          ? `<h3>Video</h3><video controls src="${uri}"></video>`
          : `<p class="small">Video file: <span class="mono">${esc(video)}</span> (not found beside this report).</p>`,
      );
    } else {
      parts.push(
        `<p class="small">Video file, kept beside this report: <span class="mono">${esc(video)}</span></p>`,
      );
    }
  }
  return parts.join('');
}

async function runHtml(run: RunResult, opts: ReportOptions): Promise<string> {
  const seen = new Set<string>();
  const claim = run.agent_claim
    ? `${run.agent_claim.success ? 'Said it succeeded' : 'Said it did not succeed'}: ${run.agent_claim.message}`
    : 'The agent made no claim.';
  // A run the engine could not finish has no verdict: no check passed or failed, and there is no
  // cause, fix or false success to show, whatever an older result file holds. Its error says why.
  const finished = run.status !== 'error';
  const failedChecks = run.checks.filter((c) => !c.passed).length;
  const judged = !finished
    ? 'No verdict: the run was not completed'
    : run.checks.length === 0
      ? 'No checks were run'
      : failedChecks === 0
        ? `All ${run.checks.length} check${run.checks.length === 1 ? '' : 's'} passed`
        : `${failedChecks} of ${run.checks.length} check${run.checks.length === 1 ? '' : 's'} failed`;
  const checks = finished
    ? checksHtml(run.checks)
    : '<p>No verdict: the run was not completed, so no check passed or failed.</p>';
  const cause =
    finished && run.cause
      ? `<h3>Cause</h3><p><b>${esc(FAILURE_CAUSES[run.cause].label)}</b>${run.cause_reason ? `<br>${esc(run.cause_reason)}` : ''}</p>`
      : '';
  const error = run.error ? `<div class="note"><b>Error.</b> ${esc(run.error)}</div>` : '';
  const falseSuccess =
    finished && run.false_success
      ? '<div class="alert" role="alert">False success: the agent said it had succeeded, but at least one success check failed.</div>'
      : '';

  const steps = await stepsHtml(run, opts.evidenceDir, seen);
  const evidence = await evidenceHtml(run, opts.evidenceDir, opts.embedVideo === true, seen);

  return (
    `<section class="run" aria-label="Run ${esc(run.run_id)}">` +
    `<div class="run-head">${statusChip(run.status)}<span>${esc(run.agent.label)} ${esc(endedBy(run))}</span><span class="id">${esc(run.run_id)}</span></div>` +
    falseSuccess +
    `<div class="compare"><div class="box"><h4>What the agent said</h4><p>${esc(claim)}</p></div>` +
    `<div class="box"><h4>What the judge found</h4><p>${esc(judged)}</p></div></div>` +
    `<h3>Success checks</h3>${checks}` +
    cause +
    error +
    (finished ? fixHtml(run) : '') +
    `<h3>Effort</h3>${effortLine(run.effort)}` +
    findingsHtml(run.findings) +
    `<h3>Steps</h3>${steps}` +
    evidence +
    `</section>`
  );
}

/**
 * One agent is a profile and a model, the way `summarise` groups runs: two models on one profile are
 * two agents, each with its own rate and its own runs.
 */
function sameAgent(a: AgentIdentity, b: AgentIdentity): boolean {
  return a.profile === b.profile && (a.model ?? null) === (b.model ?? null);
}

/**
 * The numbers the report prints for each agent. A pass rate is over the runs that finished with a
 * verdict, and a run the engine could not finish is counted beside it as not completed. A summary
 * written before that rule has no such count and may carry those runs inside its total, so its
 * numbers are worked out again from its runs by `summarise`, which is where the rule lives.
 */
function perAgent(summary: CheckSummary): AgentSummary[] {
  const followsRule = summary.per_agent.every((entry) => entry.not_completed !== undefined);
  if (followsRule || summary.runs.length === 0) return summary.per_agent;
  return summarise({ name: summary.journey, site: summary.site, goal: summary.goal }, summary.runs).per_agent;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** "4 of 4 passed" with "1 not completed" beside it; "No run completed" when nothing reached a verdict. */
function rateHtml(entry: AgentSummary): string {
  const notCompleted = entry.not_completed ?? 0;
  const beside = notCompleted > 0 ? `<span class="chip warn">${esc(notCompleted)} not completed</span> ` : '';
  const basis =
    entry.total > 0
      ? `Pass rate across the ${entry.total} ${plural(entry.total, 'run', 'runs')} that finished with a verdict on this journey`
      : 'No run finished with a verdict, so there is no pass rate for this agent on this journey';
  return `<div class="rate">${esc(passRateText(entry.passed, entry.total))}<small>${beside}${esc(basis)}</small></div>`;
}

function agentFacts(summary: AgentSummary, runs: RunResult[]): string {
  const a = summary.agent;
  const origins = [...new Set(runs.map((r) => r.origin))];
  const rows: [string, string][] = [
    ['Agent', a.label],
    ['Harness', a.harness],
    ['Model', a.model ?? 'No model (scripted)'],
    ['Fidelity', FIDELITY_LABELS[a.fidelity]],
    ['Origin', origins.length > 0 ? origins.join(', ') : 'Not recorded'],
  ];
  const notCompleted = summary.not_completed ?? 0;
  if (notCompleted > 0) {
    const all = summary.total + notCompleted;
    rows.push([
      'Not completed',
      `${notCompleted} of ${all} ${plural(all, 'run', 'runs')}. Not in the pass rate, and not a result about the site.`,
    ]);
  }
  if (summary.top_cause) rows.push(['Most common cause', FAILURE_CAUSES[summary.top_cause].label]);
  if (summary.false_successes > 0) {
    rows.push(['False successes', `${summary.false_successes} of ${summary.total}`]);
  }
  return `<dl class="facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}

/** Render one HTML document with no scripts and a strict content security policy. */
export async function renderReport(summary: CheckSummary, opts: ReportOptions): Promise<string> {
  const name = opts.brand?.name ?? 'AgentryPoint';
  const accent = safeAccent(opts.brand?.accent);
  const logo = logoHtml(opts.brand?.logoSvg);

  const blocks: string[] = [];
  for (const agentSummary of perAgent(summary)) {
    const runs = summary.runs.filter((r) => sameAgent(r.agent, agentSummary.agent));
    const runHtmls: string[] = [];
    for (const run of runs) runHtmls.push(await runHtml(run, opts));
    const effort =
      agentSummary.total > 0
        ? `<div class="small">Median effort per completed run</div>${effortLine(agentSummary.median_effort)}`
        : '<div class="small">No run was completed, so there is no median effort.</div>';
    blocks.push(
      `<article class="agent" aria-label="${esc(agentSummary.agent.label)}">` +
        `<div class="agent-head"><div><h2>${esc(agentSummary.agent.label)}</h2>` +
        `${rateHtml(agentSummary)}</div>` +
        `${agentFacts(agentSummary, runs)}</div>` +
        effort +
        `${runHtmls.join('')}</article>`,
    );
  }

  const title = `${summary.journey} - ${name} check report`;
  return (
    `<!doctype html>\n<html lang="en-GB"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${esc(CONTENT_SECURITY_POLICY)}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light"><title>${esc(title)}</title>` +
    `<style>${stylesheet(accent)}</style></head><body>` +
    `<header class="top"><div class="inner">${logo}<span class="brand">${esc(name)}</span><span class="kind">Check report</span></div></header>` +
    `<main class="page"><h1>${esc(summary.journey)}</h1>` +
    `<dl class="meta"><dt>Site</dt><dd>${esc(summary.site)}</dd><dt>Goal</dt><dd>${esc(summary.goal)}</dd>` +
    `<dt>Generated</dt><dd class="mono">${esc(summary.generated_at)}</dd></dl>` +
    (blocks.length > 0 ? blocks.join('') : '<p>No runs were recorded for this journey.</p>') +
    `<footer>Each result is a pass rate for one agent on this journey, with the model, fidelity and origin shown. It is not a score for the site. ` +
    `A pass rate counts the runs that finished with a verdict, passed or failed. A run that did not finish with a verdict, because the engine could not finish it or the check was stopped, is shown as not completed and is in neither number.</footer>` +
    `</main></body></html>\n`
  );
}
