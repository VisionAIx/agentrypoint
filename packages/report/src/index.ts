import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { handoverFor, handoverText } from '@agentrypoint/fixer';
import {
  type AgentAction,
  type AgentIdentity,
  type AgentSummary,
  type BasketSnapshot,
  type CheckOutcome,
  type CheckSummary,
  FAILURE_CAUSE_ORDER,
  FAILURE_CAUSES,
  type FailureCause,
  FIDELITY_LABELS,
  type Finding,
  HIDDEN_TEXT,
  type Money,
  passRateText,
  type RunResult,
  type StepRecord,
  type SuccessCheck,
  summarise,
} from '@agentrypoint/spec';
import { esc } from './html.ts';
import { NAME_IMAGE, SYMBOL_IMAGE } from './logo.ts';
import { stylesheet } from './style.ts';

export interface ReportOptions {
  /** Directory holding the run folders the summary's evidence paths are relative to. */
  evidenceDir: string;
  /**
   * The folder the report file is written to, when it is not `evidenceDir`. The links to a run's
   * video and trace are made relative to it, so that they still lead to the files.
   */
  reportDir?: string;
  embedVideo?: boolean;
  brand?: { name: string; logoSvg?: string; accent?: string };
}

export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; script-src 'none'; form-action 'none'; base-uri 'none'";

const DEFAULT_NAME = 'AgentryPoint';
const DEFAULT_ACCENT = '#F47870';

/** The symbol alone: beside a caller's own name, where the AgentryPoint name would be wrong. */
const DEFAULT_LOGO = `<img class="logo" src="${SYMBOL_IMAGE}" alt="AgentryPoint logo">`;

/** The whole logo. The name is part of the artwork, so it is not written out beside it. */
const FULL_LOGO = `${DEFAULT_LOGO}<img class="wordmark" src="${NAME_IMAGE}" alt="AgentryPoint">`;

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

/** The radio button that is checked while no screenshot is enlarged. Every "close" is a label for it. */
const ZOOM_NONE = 'z0';

/** What one report is being written from, and the numbers its parts are given as it is written. */
interface Page {
  evidenceDir: string;
  reportDir: string;
  embedVideo: boolean;
  /** The last number given to a screenshot that can be enlarged. */
  zoom: number;
  /** Evidence files already read, by their place in the evidence folder. */
  files: Map<string, string | null>;
}

/** A run and its number among its agent's runs, counted from 1. */
interface Numbered {
  run: RunResult;
  n: number;
  /** The id of the run's own part of the page. */
  id: string;
}

/**
 * A caller's logo is never inlined. It goes in an <img> as a data: address, where an SVG cannot run script or
 * fetch anything. Not starting with <svg, or over 200 KB, falls back to the built-in symbol.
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

/** A place inside the evidence folder, as a full path. Null for one that is outside it. */
function inside(root: string, candidate: string): string | null {
  const base = resolve(root);
  const full = resolve(base, candidate);
  const rel = relative(base, full);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? null : full;
}

/** Read a file from inside the evidence folder as a data: address. A missing or out-of-folder file is skipped quietly. */
async function dataUri(page: Page, candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    const full = inside(page.evidenceDir, candidate);
    if (!full) continue;
    const mime = MIME[extname(full).toLowerCase()];
    if (!mime) continue;
    const known = page.files.get(full);
    if (known) return known;
    if (known === null) continue;
    try {
      const bytes = await readFile(full);
      const uri = `data:${mime};base64,${bytes.toString('base64')}`;
      page.files.set(full, uri);
      return uri;
    } catch {
      // not there: try the next place, then skip
      page.files.set(full, null);
    }
  }
  return null;
}

/**
 * A link from the report to a file inside the evidence folder, as an address relative to the folder
 * the report is written to. It always starts with `./` or `../` and every part of it is encoded, so
 * a folder name can never be read as a scheme. Null when the file is not there, is outside the
 * evidence folder, or cannot be reached by a relative address (another drive).
 */
async function evidenceLink(
  page: Page,
  candidates: string[],
): Promise<{ href: string; shown: string } | null> {
  for (const candidate of candidates) {
    const full = inside(page.evidenceDir, candidate);
    if (!full) continue;
    try {
      if (!(await stat(full)).isFile()) continue;
    } catch {
      continue;
    }
    const rel = relative(resolve(page.reportDir), full);
    if (rel === '' || isAbsolute(rel)) return null;
    const parts = rel.split(/[\\/]/);
    const shown = parts.join('/');
    const href = parts.map((part) => (part === '..' ? part : encodeURIComponent(part))).join('/');
    return { href: href.startsWith('../') ? href : `./${href}`, shown };
  }
  return null;
}

/** What a success check asks, in words. */
export function describeCheck(check: SuccessCheck): string {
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

/** What one step did, in words: the action, and the control it was done to. */
export function describeAction(step: StepRecord): string {
  const a: AgentAction = step.action;
  // A control with no accessible name is said to have none, as the agent was shown it.
  const control = step.target
    ? step.target.name
      ? `"${step.target.name}" (${step.target.role})`
      : `an unnamed ${step.target.role}`
    : null;
  const at = (ref: string, missing: string): string => control ?? (ref || missing);
  switch (a.type) {
    case 'click':
      return `Click ${at(a.ref, 'an element that was not found')}`;
    case 'type':
      // Text the record does not hold: a password, a code, a card, or a field never looked at.
      return `Type ${a.text === HIDDEN_TEXT ? 'hidden text' : `"${a.text}"`} into ${at(a.ref, 'a field that was not found')}${a.submit ? ' and submit' : ''}`;
    case 'select':
      return `Choose "${a.value}" in ${at(a.ref, 'a choice that was not found')}`;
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

/** How a failed run ended, as a sentence beside the step it stopped at. */
const HOW_IT_ENDED: Record<RunResult['ended_by'], string> = {
  goal: 'The agent finished there: it said it was done, or its script ran to its end.',
  stop_point: 'The run stopped there, at its stop point.',
  step_limit: 'The run had used all its steps.',
  timeout: 'The run ran out of time.',
  gave_up: 'The agent gave up there, or its script could not carry on.',
  refused: 'The model declined the task.',
  error: 'The run was not completed.',
};

/**
 * How the run ended. A run the engine could not finish did not finish, whatever its result file
 * says about the agent's part: one written before that rule may still hold, say, `goal`.
 */
function endedBy(run: RunResult): string {
  return ENDED_BY[run.status === 'error' ? 'error' : run.ended_by];
}

type Tone = 'pass' | 'warn' | 'fail';

function runTone(status: RunResult['status']): Tone {
  return status === 'passed' ? 'pass' : status === 'failed' ? 'fail' : 'warn';
}

function statusChip(status: RunResult['status']): string {
  if (status === 'passed') return '<span class="chip pass">Passed</span>';
  if (status === 'failed') return '<span class="chip fail">Failed</span>';
  return '<span class="chip warn">Not completed</span>';
}

function stepTone(outcome: StepRecord['outcome']): Tone {
  return outcome === 'ok' ? 'pass' : outcome === 'blocked' ? 'warn' : 'fail';
}

/**
 * A step's outcome as a chip. The report is also written from a `summary.json` that somebody else
 * may have made, so the word is escaped like every other value read from it.
 */
function stepChip(outcome: StepRecord['outcome']): string {
  return `<span class="chip ${stepTone(outcome)}">${esc(outcome)}</span>`;
}

function number(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-GB') : (Math.round(n * 10) / 10).toLocaleString('en-GB');
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function effortLine(e: { steps: number; seconds: number; tokens: number }, label = ''): string {
  return (
    `<div class="effort">${label ? `<span>${esc(label)}</span>` : ''}` +
    `<span><b>${number(e.steps)}</b> ${plural(e.steps, 'step', 'steps')}</span>` +
    `<span><b>${number(e.seconds)}</b> ${plural(e.seconds, 'second', 'seconds')}</span>` +
    `<span><b>${number(e.tokens)}</b> ${plural(e.tokens, 'token', 'tokens')}</span></div>`
  );
}

/** A check that could not look is neither passed nor failed, and is shown as neither. */
function checkChip(check: CheckOutcome): string {
  if (check.passed) return '<span class="chip pass">Passed</span>';
  if (check.unread) return '<span class="chip warn">Not read</span>';
  return '<span class="chip fail">Failed</span>';
}

function checksHtml(checks: CheckOutcome[]): string {
  if (checks.length === 0) return '<p>No success checks were run.</p>';
  return `<ul class="plain">${checks
    .map(
      (c) =>
        `<li>${checkChip(c)} ${esc(describeCheck(c.check))}<br><span class="small">${esc(c.detail)}</span></li>`,
    )
    .join('')}</ul>`;
}

/** "All 2 checks passed", "1 of 2 checks failed", with the checks that could not look counted apart. */
function judgedText(checks: CheckOutcome[]): string {
  if (checks.length === 0) return 'No checks were run';
  const all = `${checks.length} ${plural(checks.length, 'check', 'checks')}`;
  const unread = checks.filter((c) => !c.passed && c.unread).length;
  const failed = checks.filter((c) => !c.passed && !c.unread).length;
  if (failed === 0 && unread === 0) return `All ${all} passed`;
  if (failed === 0) return `${unread} of ${all} could not be read`;
  return `${failed} of ${all} failed${unread > 0 ? `, and ${unread} could not be read` : ''}`;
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

function money(value: Money | null): string {
  if (!value) return 'Not read';
  const amount = value.amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return value.currency ? `${amount} ${value.currency}` : amount;
}

const BASKET_SOURCE: Record<BasketSnapshot['source'], string> = {
  shopify: "Shopify's cart data",
  woocommerce: "WooCommerce's cart data",
};

/** What the basket held when the run ended. Evidence, not a verdict: the checks decide the run. */
function basketHtml(basket: BasketSnapshot | undefined): string {
  if (!basket) return '';
  const source = BASKET_SOURCE[basket.source] ?? "the store's cart data";
  const head = `<h3>The basket at the end</h3>`;
  if (basket.lines.length === 0) {
    return `${head}<p>Empty. <span class="small">Read from ${esc(source)}.</span></p>`;
  }
  const rows = basket.lines
    .map(
      (line) =>
        `<tr><td>${esc(line.title)}</td><td>${esc(line.variant ?? '')}</td>` +
        `<td class="num">${esc(number(line.quantity))}</td><td class="num">${esc(money(line.unit_price))}</td></tr>`,
    )
    .join('');
  return (
    `${head}<table class="basket"><thead><tr><th>Product</th><th>Variant</th><th class="num">Quantity</th>` +
    `<th class="num">Price of one</th></tr></thead><tbody>${rows}</tbody></table>` +
    `<p class="small">Total ${esc(money(basket.total))}. Read from ${esc(source)}. It is evidence: the success checks decide the run.</p>`
  );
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
  return `<div class="fix"><p><span class="title">${esc(fix.title)}</span> <span class="small">(${esc(fix.platform)})</span></p><p>${esc(fix.summary)}</p>${snippet}${flags}</div>`;
}

/**
 * The second version of a fix: the same proposal, written to be handed over. What happened in plain
 * words, who usually makes the change, where it is made and what to look at afterwards come from a
 * fixed template for the cause and the platform (`handoverFor`): nothing here is written by a model
 * or taken from the tested page. A run with a cause and no stored fix gets the general version.
 *
 * The plain text under it is the fix and the handover together, to paste into a ticket or an email.
 * It opens without a script, like everything else in the report.
 */
function handoverHtml(run: RunResult): string {
  if (!run.cause) return '';
  const handover = handoverFor(run.cause, run.fix?.platform ?? 'generic');
  const where =
    handover.where.length > 0
      ? `<dt>Where</dt><dd><ul class="plain">${handover.where.map((place) => `<li>${esc(place)}</li>`).join('')}</ul>` +
        `${handover.source ? `<p class="small">${esc(handover.source)}</p>` : ''}</dd>`
      : '';
  const text = run.fix
    ? `<details class="paste"><summary>The same as plain text, to paste into a ticket or an email</summary>` +
      `<pre class="text">${esc(handoverText(run.fix))}</pre></details>`
    : '';
  return (
    `<h4>To hand it over</h4><dl class="handover">` +
    `<dt>In plain words, for the store's owner</dt><dd>${esc(handover.owner)}</dd>` +
    `<dt>Who usually makes the change</dt><dd>${esc(handover.who)}</dd>` +
    where +
    `<dt>Afterwards</dt><dd>${esc(handover.check)} A fix is a starting point, not a guarantee.</dd>` +
    `</dl>${text}`
  );
}

/**
 * A screenshot that can be enlarged without a script. The picture is the label of a radio button:
 * choosing it shows the same picture over the whole window, and the shade over it is the label of
 * the radio button that means "none", so one more click puts it back. With the keyboard, the arrow
 * keys move from one screenshot to the next.
 */
function zoomable(page: Page, uri: string, alt: string): { html: string; id: string } {
  page.zoom += 1;
  const id = `z${page.zoom}`;
  return {
    id,
    html:
      `<span class="zoomable"><input class="zoom" type="radio" name="zoom" id="${id}" aria-label="${esc(`Enlarge: ${alt}`)}">` +
      `<label class="shot" for="${id}"><img src="${uri}" alt="${esc(alt)}" decoding="async"></label>` +
      `<label class="shade" for="${ZOOM_NONE}"><span>Close</span></label></span>`,
  };
}

function screenshotUri(page: Page, run: RunResult, shot: string): Promise<string | null> {
  return dataUri(page, [`${run.run_id}/${shot}`, shot]);
}

/** The strip of screenshots, one for each step that has one, and the list of every step below it. */
async function stepsHtml(run: RunResult, page: Page, seen: Set<string>): Promise<string> {
  if (run.steps.length === 0) return '<p>No steps were recorded.</p>';
  const frames: string[] = [];
  const rows: string[] = [];
  for (const step of run.steps) {
    const what = describeAction(step);
    let see = '';
    if (step.screenshot) {
      seen.add(step.screenshot);
      const uri = await screenshotUri(page, run, step.screenshot);
      if (uri) {
        const shot = zoomable(page, uri, `Screenshot after step ${step.index}`);
        const tone = stepTone(step.outcome);
        frames.push(
          `<li class="frame${tone === 'pass' ? '' : ` ${tone}`}">${shot.html}` +
            `<div class="cap"><b>${esc(step.index)}</b><span title="${esc(what)}">${esc(what)}</span></div></li>`,
        );
        see = `<span class="see"> · <label for="${shot.id}">Screenshot</label></span>`;
      }
    }
    rows.push(
      `<li><span class="n">${esc(step.index)}</span><span class="what">${esc(what)}</span>` +
        `<span class="end">${stepChip(step.outcome)}<span class="mono">${esc(number(step.ms))} ms</span></span>` +
        `<div class="small">${esc(step.url)}${step.note ? ` · ${esc(step.note)}` : ''}${see}</div></li>`,
    );
  }
  // A run in a phone's window has tall screenshots, so its strip is made of tall frames.
  const film =
    frames.length > 0
      ? `<ol class="film${run.screen === 'phone' ? ' phone' : ''}" aria-label="Screenshots, one after each step">${frames.join('')}</ol>`
      : '';
  return `${film}<ol class="steps">${rows.join('')}</ol>`;
}

async function evidenceHtml(run: RunResult, page: Page, seen: Set<string>): Promise<string> {
  const parts: string[] = [];
  const extra: string[] = [];
  for (const shot of run.evidence.screenshots) {
    if (seen.has(shot)) continue;
    const uri = await screenshotUri(page, run, shot);
    if (uri) extra.push(zoomable(page, uri, `Screenshot ${shot}`).html);
  }
  if (extra.length > 0) parts.push(`<h3>More screenshots</h3><div class="shots">${extra.join('')}</div>`);

  const files: string[] = [];
  const video = run.evidence.video;
  if (video) {
    const places = [`${run.run_id}/${video}`, video];
    if (page.embedVideo) {
      const uri = await dataUri(page, places);
      parts.push(
        uri
          ? `<h3>Video</h3><video controls src="${uri}"></video>`
          : `<p class="small">Video file: <span class="mono">${esc(video)}</span> (not found beside this report).</p>`,
      );
    } else {
      const link = await evidenceLink(page, places);
      files.push(
        link
          ? `Video: <a class="mono" href="${esc(link.href)}">${esc(link.shown)}</a>`
          : `Video file: <span class="mono">${esc(video)}</span> (not found beside this report)`,
      );
    }
  }
  const trace = run.evidence.trace ? await evidenceLink(page, [`${run.run_id}/${run.evidence.trace}`]) : null;
  if (trace) files.push(`Trace: <a class="mono" href="${esc(trace.href)}">${esc(trace.shown)}</a>`);
  if (files.length > 0) {
    parts.push(
      `<h3>Files</h3><p>${files.join(' · ')}</p>` +
        `<p class="small">These are kept beside this report, and the links lead to them while the report stays in its folder.</p>`,
    );
  }
  return parts.join('');
}

/** The cause a failed run is filed under, as it is shown. A failed run with none says so. */
function causeLabel(cause: FailureCause | null): string {
  return cause ? FAILURE_CAUSES[cause].label : 'No cause recorded';
}

/** Failed runs that share a cause and a suggested fix, so that both are shown once. */
interface Failure {
  cause: FailureCause | null;
  runs: Numbered[];
  id: string;
}

/** An agent's failed runs by cause, the most common first. A run the engine could not finish is in none. */
function failuresOf(runs: Numbered[], agentId: string): Failure[] {
  const groups = new Map<string, Failure>();
  for (const numbered of runs) {
    const { run } = numbered;
    if (run.status !== 'failed') continue;
    const key = `${run.cause ?? ''}\u0000${JSON.stringify(run.fix)}`;
    const group = groups.get(key);
    if (group) group.runs.push(numbered);
    else groups.set(key, { cause: run.cause, runs: [numbered], id: '' });
  }
  const order = (cause: FailureCause | null): number =>
    cause ? FAILURE_CAUSE_ORDER.indexOf(cause) : FAILURE_CAUSE_ORDER.length;
  const sorted = [...groups.values()].sort(
    (a, b) => b.runs.length - a.runs.length || order(a.cause) - order(b.cause),
  );
  for (const [index, failure] of sorted.entries()) failure.id = `${agentId}-c${index + 1}`;
  return sorted;
}

/**
 * The answer for a failure, before any run is listed: the cause, why, the step the run stopped at
 * and its page, the suggested fix, and the screenshot of that step. It is written from the first
 * run filed under the cause.
 */
async function failureHtml(failure: Failure, page: Page): Promise<string> {
  const first = failure.runs[0] as Numbered;
  const { run } = first;
  const count = failure.runs.length;
  const last = run.steps.at(-1);
  const others = count > 1 ? ` It is the first of the ${count} runs filed under this cause.` : '';

  let where = '<p>The run ended before its first step.</p>';
  if (last) {
    where =
      `<p><b>Step ${esc(last.index)}.</b> ${esc(describeAction(last))} ${stepChip(last.outcome)}</p>` +
      `<p class="small">${esc(last.url)}</p>` +
      (last.note ? `<p class="small">${esc(last.note)}</p>` : '');
  }
  where += `<p class="small">${esc(HOW_IT_ENDED[run.ended_by])} <a href="#${first.id}">Run ${first.n}</a> has every step.${others}</p>`;

  const fix = run.fix
    ? fixHtml(run)
    : run.cause
      ? `<div class="fix"><p><span class="title">${esc(FAILURE_CAUSES[run.cause].typical_fix)}</span></p></div>`
      : '<p>No fix is suggested for a run with no cause.</p>';

  // The screenshot of the step the run stopped at; failing that, the last one the run has.
  const shown = run.steps.findLast((step) => step.screenshot);
  let figure = '';
  if (shown?.screenshot) {
    const uri = await screenshotUri(page, run, shown.screenshot);
    if (uri) {
      const caption =
        shown === last
          ? `The page after step ${shown.index}, where the run stopped.`
          : `The page after step ${shown.index}, the last screenshot of the run.`;
      figure = `<figure>${zoomable(page, uri, `Screenshot after step ${shown.index}`).html}<figcaption>${esc(caption)}</figcaption></figure>`;
    }
  }

  return (
    `<section class="why" id="${failure.id}" aria-label="${esc(`Why ${count} ${plural(count, 'run', 'runs')} failed`)}">` +
    `<div><p class="eyebrow">Cause of ${count} failed ${plural(count, 'run', 'runs')}</p>` +
    `<h3 class="cause">${esc(causeLabel(failure.cause))}</h3>` +
    (run.cause_reason ? `<p class="reason">${esc(run.cause_reason)}</p>` : '') +
    `<h4>Where it stopped</h4>${where}` +
    `<h4>Suggested fix</h4>${fix}${handoverHtml(run)}</div>` +
    figure +
    `</section>`
  );
}

async function runHtml(numbered: Numbered, page: Page, failure: Failure | undefined): Promise<string> {
  const { run } = numbered;
  const seen = new Set<string>();
  const claim = run.agent_claim
    ? `${run.agent_claim.success ? 'Said it succeeded' : 'Said it did not succeed'}: ${run.agent_claim.message}`
    : 'The agent made no claim.';
  // A run the engine could not finish has no verdict: no check passed or failed, and there is no
  // cause, fix or false success to show, whatever an older result file holds. Its error says why.
  const finished = run.status !== 'error';
  const judged = finished ? judgedText(run.checks) : 'No verdict: the run was not completed';
  const checks = finished
    ? checksHtml(run.checks)
    : '<p>No verdict: the run was not completed, so no check passed or failed.</p>';
  const cause =
    finished && run.cause
      ? `<h3>Cause</h3><p><b>${esc(FAILURE_CAUSES[run.cause].label)}</b>${run.cause_reason ? `<br>${esc(run.cause_reason)}` : ''}</p>`
      : '';
  // The fix is shown once, with its cause, above the runs. A failed run points to it.
  const fix =
    finished && run.fix && failure
      ? `<p>Suggested fix: <a href="#${failure.id}">${esc(run.fix.title)}</a></p>`
      : '';
  const error = run.error ? `<div class="note"><b>Error.</b> ${esc(run.error)}</div>` : '';
  const falseSuccess =
    finished && run.false_success
      ? '<div class="alert" role="alert">False success: the agent said it had succeeded, but at least one success check failed.</div>'
      : '';

  const steps = await stepsHtml(run, page, seen);
  const evidence = await evidenceHtml(run, page, seen);

  return (
    `<section class="run" id="${numbered.id}" aria-label="Run ${esc(run.run_id)}">` +
    `<div class="run-head"><span class="num">Run ${numbered.n}</span>${statusChip(run.status)}<span>${esc(run.agent.label)} ${esc(endedBy(run))}</span><span class="id">${esc(run.run_id)}</span></div>` +
    falseSuccess +
    `<div class="compare"><div class="box"><h4>What the agent said</h4><p>${esc(claim)}</p></div>` +
    `<div class="box"><h4>What the judge found</h4><p>${esc(judged)}</p></div></div>` +
    error +
    `<h3>Steps</h3>${steps}` +
    `<h3>Success checks</h3>${checks}` +
    cause +
    fix +
    findingsHtml(run.findings) +
    (finished ? basketHtml(run.basket) : '') +
    `<h3>Effort</h3>${effortLine(run.effort)}` +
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

/**
 * The verdict beside the rate, in words. It is about this agent's runs on this journey and is never
 * a score for the site. With no completed run there is none: the rate already says so.
 */
function verdictChip(entry: AgentSummary): string {
  if (entry.total <= 0) return '';
  if (entry.passed === entry.total) return '<span class="chip pass">Every completed run passed</span>';
  if (entry.passed === 0) return '<span class="chip fail">No run passed</span>';
  return '<span class="chip warn">Some runs failed</span>';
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
  // Said only for a run that was not in the usual desktop window, as the result itself says it.
  const screens = [...new Set(runs.flatMap((r) => (r.screen ? [r.screen] : [])))];
  if (screens.length > 0) rows.push(['Screen', screens.join(', ')]);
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

/** When the report was written, in words and in UTC, so that it reads the same on any machine. */
function generatedHtml(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return `<span class="mono">${esc(iso)}</span>`;
  const day = at.toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const time = at.toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
  return `<time datetime="${esc(iso)}">${esc(`${day}, ${time} UTC`)}</time>`;
}

/**
 * Render one HTML document with no scripts and a strict content security policy.
 *
 * The page leads with the answer. For each agent: the pass rate, then for each cause of failure the
 * cause, where the run stopped, the suggested fix and the screenshot of that step. The runs follow,
 * each with a strip of its screenshots, its steps, its checks, its findings and its effort.
 */
export async function renderReport(summary: CheckSummary, opts: ReportOptions): Promise<string> {
  const name = opts.brand?.name ?? DEFAULT_NAME;
  const accent = safeAccent(opts.brand?.accent);
  // Our own logo sits on a light band. A caller's name or logo keeps the dark band it was made for.
  const own = name === DEFAULT_NAME && !opts.brand?.logoSvg;
  const masthead = own
    ? FULL_LOGO
    : `${logoHtml(opts.brand?.logoSvg)}<span class="brand">${esc(name)}</span>`;
  const page: Page = {
    evidenceDir: opts.evidenceDir,
    reportDir: opts.reportDir ?? opts.evidenceDir,
    embedVideo: opts.embedVideo === true,
    zoom: 0,
    files: new Map(),
  };

  const agents = perAgent(summary);
  const blocks: string[] = [];
  const glance: string[] = [];
  for (const [index, agentSummary] of agents.entries()) {
    const agentId = `agent-${index + 1}`;
    const runs: Numbered[] = summary.runs
      .filter((r) => sameAgent(r.agent, agentSummary.agent))
      .map((run, at) => ({ run, n: at + 1, id: `${agentId}-run-${at + 1}` }));
    const failures = failuresOf(runs, agentId);
    const failureOf = new Map<RunResult, Failure>();
    for (const failure of failures) for (const { run } of failure.runs) failureOf.set(run, failure);

    const answers: string[] = [];
    for (const failure of failures) answers.push(await failureHtml(failure, page));
    const runHtmls: string[] = [];
    for (const numbered of runs) runHtmls.push(await runHtml(numbered, page, failureOf.get(numbered.run)));

    const effort =
      agentSummary.total > 0
        ? `<div class="small">Median effort per completed run</div>${effortLine(agentSummary.median_effort)}`
        : '<div class="small">No run was completed, so there is no median effort.</div>';
    // With more than one run, a row of numbered marks leads to each of them.
    const dots =
      runs.length > 1
        ? `<nav class="dots" aria-label="${esc(`Runs of ${agentSummary.agent.label}`)}">${runs
            .map(
              ({ run, n, id }) =>
                `<a class="dot ${runTone(run.status)}" href="#${id}" title="${esc(`Run ${n}: ${run.status === 'error' ? 'not completed' : run.status}`)}">${n}</a>`,
            )
            .join('')}</nav>`
        : '';
    blocks.push(
      `<article class="agent" id="${agentId}" aria-label="${esc(agentSummary.agent.label)}">` +
        `<div class="agent-head"><div><div class="who"><h2>${esc(agentSummary.agent.label)}</h2>${verdictChip(agentSummary)}</div>` +
        `${rateHtml(agentSummary)}</div>` +
        `${agentFacts(
          agentSummary,
          runs.map(({ run }) => run),
        )}</div>` +
        `<div class="median">${effort}</div>` +
        answers.join('') +
        (runs.length > 0
          ? `<div class="runs-head"><h3>${runs.length === 1 ? 'The run' : `The ${runs.length} runs`}</h3>${dots}</div>`
          : '') +
        `${runHtmls.join('')}</article>`,
    );
    const model = agentSummary.agent.model ? ` · ${agentSummary.agent.model}` : '';
    glance.push(
      `<a href="#${agentId}"><span class="name">${esc(`${agentSummary.agent.label}${model}`)}</span>` +
        `<span class="r">${esc(passRateText(agentSummary.passed, agentSummary.total))}</span></a>`,
    );
  }

  const title = `${summary.journey} - ${name} check report`;
  return (
    `<!doctype html>\n<html lang="en-GB"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${esc(CONTENT_SECURITY_POLICY)}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${esc(title)}</title>` +
    `<style>${stylesheet(accent)}</style></head><body>` +
    `<header class="top${own ? ' own' : ''}"><div class="inner">${masthead}<span class="kind">Check report</span></div></header>` +
    `<main class="page">` +
    `<input class="zoom" type="radio" name="zoom" id="${ZOOM_NONE}" checked aria-label="No screenshot enlarged">` +
    `<div class="intro"><p class="eyebrow">Journey</p><h1>${esc(summary.journey)}</h1>` +
    `<p class="goal">${esc(summary.goal)}</p>` +
    `<dl class="meta"><div><dt>Site</dt><dd>${esc(summary.site)}</dd></div>` +
    `<div><dt>Generated</dt><dd>${generatedHtml(summary.generated_at)}</dd></div></dl></div>` +
    (glance.length > 1 ? `<nav class="agents" aria-label="Agents">${glance.join('')}</nav>` : '') +
    (blocks.length > 0 ? blocks.join('') : '<p>No runs were recorded for this journey.</p>') +
    `<footer>Each result is a pass rate for one agent on this journey, with the model, fidelity and origin shown. It is not a score for the site. ` +
    `A pass rate counts the runs that finished with a verdict, passed or failed. A run that did not finish with a verdict, because the engine could not finish it or the check was stopped, is shown as not completed and is in neither number.</footer>` +
    `</main></body></html>\n`
  );
}
