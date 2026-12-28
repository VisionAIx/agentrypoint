/**
 * A check's result in the two forms a build system reads: JUnit XML, which most of them show as test
 * results, and a short summary in Markdown, which GitHub shows on a job's page. Both are made from
 * the summary alone.
 *
 * Words in a result can come from the tested page: the name of a control, an address, what a model
 * said. In neither file can they be markup. The XML holds them escaped. The Markdown shows them as
 * code, on one line, where nothing is read as a link, a mention or a tag.
 */
import {
  type AgentIdentity,
  type CheckSummary,
  FAILURE_CAUSES,
  FIDELITY_LABELS,
  passRateText,
  type RunResult,
  type StepRecord,
} from '@agentrypoint/spec';
import { describeAction } from './action.ts';

/** One agent is a profile and a model, the way the summary groups runs. */
function sameAgent(a: AgentIdentity, b: AgentIdentity): boolean {
  return a.profile === b.profile && (a.model ?? null) === (b.model ?? null);
}

/** An address that holds nothing: what an address with no page to be read from is read against. */
const NOWHERE = new URL('https://nowhere.invalid/');

/**
 * A path without what is written in it like a name and a password, `name:password@`: an address
 * that was taken for a path may have been meant as one with a host. An `@` with no colon before it
 * in its part of the path is kept, as in `/@scope/name`.
 */
function withoutPassword(path: string): string {
  return path
    .split('/')
    .map((part) => {
      const colon = part.indexOf(':');
      const at = part.lastIndexOf('@');
      return colon !== -1 && at > colon ? part.slice(at + 1) : part;
    })
    .join('/');
}

/**
 * An address as far as its path. What comes after it, and a name before the host, can hold a token,
 * and a build system shows these files to everyone who can see the build. The report keeps the whole
 * address.
 *
 * One parser reads every address, the one a browser uses, so that what is left out here is what a
 * browser would have taken for the host and the rest. A whole address is read as one. Only an
 * address that is not whole is read from `from`, the page a step was on, as the browser read it.
 * One that cannot be read at all is not shown.
 */
export function pageOf(address: string, from?: string): string {
  const read = (source: string, base?: URL): URL | null => {
    try {
      return new URL(source, base);
    } catch {
      return null;
    }
  };
  const page = from === undefined ? null : read(from);
  const whole = read(address) ?? (page ? read(address, page) : null);
  const at = whole ?? read(address, NOWHERE);
  if (!at) return 'an address that could not be read';
  // No host to speak of: `about:blank` is said whole, and of any other only what kind it is.
  if (at.origin === 'null') return at.protocol === 'about:' ? `about:${at.pathname}` : at.protocol;
  const path = withoutPassword(at.pathname);
  if (whole) return `${at.origin}${path}`;
  // It named no page of its own and there was none to read it from: a path, or a host and a path.
  return at.origin === NOWHERE.origin ? path : `//${at.host}${path}`;
}

/** What a step did, in the report's words. Where it went to an address, the address as far as its path. */
function actionOf(step: StepRecord): string {
  const action =
    step.action.type === 'goto' ? { ...step.action, url: pageOf(step.action.url, step.url) } : step.action;
  return flat(describeAction({ ...step, action }));
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** On one line: every control character and line break is a space, and spaces are not repeated. */
function flat(value: string): string {
  // `Cc` is the control characters, a line break among them. The two separators are line breaks too.
  return value
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** The most of a page's own words that one line holds. A summary has a size limit. */
const LONGEST = 300;
const short = (words: string): string => (words.length > LONGEST ? `${words.slice(0, LONGEST - 1)}…` : words);

/** What stopped a failed run, a label and its words at a time. `action` is the page's own words. */
interface Stopped {
  step: string;
  action: string | null;
  outcome: string;
  page: string | null;
  why: string | null;
  fix: { label: 'Fix' | 'Typical fix'; text: string } | null;
}

function stopped(run: RunResult): Stopped {
  const last = run.steps.at(-1);
  let fix: Stopped['fix'] = null;
  if (run.fix)
    fix = { label: 'Fix', text: `${sentence(flat(run.fix.title))} ${flat(run.fix.summary)}`.trim() };
  else if (run.cause) fix = { label: 'Typical fix', text: `${FAILURE_CAUSES[run.cause].typical_fix}.` };
  return {
    step: last ? `step ${last.index}` : 'before the first step',
    action: last ? short(actionOf(last)) : null,
    outcome: !last || last.outcome === 'ok' ? '' : `: ${last.outcome}`,
    page: last ? short(flat(pageOf(last.url))) : null,
    why: run.cause_reason ? flat(run.cause_reason) : null,
    fix,
  };
}

const causeLabel = (run: RunResult): string =>
  run.cause ? FAILURE_CAUSES[run.cause].label : 'No cause recorded';

const agentName = (agent: AgentIdentity): string => `${agent.profile} (${agent.model ?? 'no model'})`;

/** The runs of each agent, in the summary's own order of agents. */
function byAgent(summary: CheckSummary): { agent: AgentIdentity; runs: RunResult[] }[] {
  return summary.per_agent.map((entry) => ({
    agent: entry.agent,
    runs: summary.runs.filter((run) => sameAgent(run.agent, entry.agent)),
  }));
}

/**
 * Text as XML holds it. A character XML 1.0 does not allow, such as a control character or half of
 * a surrogate pair, is left out: a parser would refuse the whole file for one of them.
 */
function xml(value: string): string {
  let out = '';
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const allowed =
      code === 0x9 ||
      code === 0xa ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000;
    if (!allowed) continue;
    if (character === '&') out += '&amp;';
    else if (character === '<') out += '&lt;';
    else if (character === '>') out += '&gt;';
    else if (character === '"') out += '&quot;';
    else if (character === "'") out += '&apos;';
    else out += character;
  }
  return out;
}

const seconds = (value: number): string => (Number.isFinite(value) && value > 0 ? value : 0).toFixed(3);

function attributes(values: Record<string, string | number>): string {
  return Object.entries(values)
    .map(([name, value]) => ` ${name}="${xml(flat(String(value)))}"`)
    .join('');
}

/**
 * The check as JUnit XML: a suite for each agent and a case for each run. A failed run is a
 * `failure` filed under its cause, with where it stopped, why, and the fix. A run the engine could
 * not finish is an `error`: it says nothing about the site, and a build system counts it apart.
 */
export function renderJUnit(summary: CheckSummary): string {
  const groups = byAgent(summary);
  const count = (runs: RunResult[], status: RunResult['status']): number =>
    runs.filter((run) => run.status === status).length;
  const time = (runs: RunResult[]): string => seconds(runs.reduce((sum, run) => sum + run.effort.seconds, 0));
  const all = groups.flatMap((group) => group.runs);

  const lines = ['<?xml version="1.0" encoding="UTF-8"?>'];
  const head = attributes({
    name: `AgentryPoint: ${summary.journey}`,
    tests: all.length,
    failures: count(all, 'failed'),
    errors: count(all, 'error'),
    time: time(all),
  });
  if (groups.length === 0) {
    lines.push(`<testsuites${head}/>`);
    return `${lines.join('\n')}\n`;
  }
  lines.push(`<testsuites${head}>`);
  for (const { agent, runs } of groups) {
    const suite = attributes({
      name: agentName(agent),
      tests: runs.length,
      failures: count(runs, 'failed'),
      errors: count(runs, 'error'),
      skipped: 0,
      time: time(runs),
      timestamp: summary.generated_at,
    });
    lines.push(`  <testsuite${suite}>`);
    runs.forEach((run, index) => {
      const testcase = attributes({
        classname: summary.journey,
        name: `run ${index + 1} of ${runs.length}`,
        time: seconds(run.effort.seconds),
      });
      if (run.status === 'passed') {
        lines.push(`    <testcase${testcase}/>`);
        return;
      }
      lines.push(`    <testcase${testcase}>`);
      if (run.status === 'error') {
        const error = attributes({
          message: 'The run was not completed. It is not a result about the site.',
          type: 'not_completed',
        });
        lines.push(`      <error${error}>${xml(flat(run.error ?? ''))}</error>`);
      } else {
        const failure = attributes({ message: causeLabel(run), type: run.cause ?? 'no_cause' });
        lines.push(`      <failure${failure}>${xml(stoppedText(run))}</failure>`);
      }
      lines.push('    </testcase>');
    });
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>');
  return `${lines.join('\n')}\n`;
}

/** What stopped a run, a line for each part, as plain text. */
function stoppedText(run: RunResult): string {
  const at = stopped(run);
  const lines = [`Stopped at: ${at.step}${at.action ? `, ${at.action}` : ''}${at.outcome}`];
  if (at.page) lines.push(`Page: ${at.page}`);
  if (at.why) lines.push(`Why: ${at.why}`);
  if (at.fix) lines.push(`${at.fix.label}: ${at.fix.text}`);
  return lines.join('\n');
}

/**
 * Words that are not markup, as Markdown holds them. What would open a tag, a link, a code span, a
 * table cell, emphasis or a mention is written so that it is shown and does nothing.
 */
function text(value: string): string {
  return flat(value).replace(/[\\`*_[\]()<>&|#~@]/g, (character) => {
    if (character === '<') return '&lt;';
    if (character === '>') return '&gt;';
    if (character === '&') return '&amp;';
    if (character === '@') return '&#64;';
    return `\\${character}`;
  });
}

/**
 * Words from a page, as code: nothing inside a code span is read as markup, and an address in one
 * is not made into a link. The span is fenced by more backticks than the words hold in a row.
 */
export function code(value: string): string {
  const words = flat(value);
  if (words === '') return '(nothing)';
  const longest = Math.max(0, ...(words.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = words.startsWith('`') || words.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${words}${pad}${fence}`;
}

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/**
 * The check as a short summary in Markdown: a pass rate for each agent and, for an agent with a
 * failed run, the most common cause with where the first such run stopped, why, and the fix. It
 * says what the command prints at the end of a check, for a page that shows Markdown.
 */
export function renderMarkdownSummary(summary: CheckSummary): string {
  const lines = [
    `## Agent check: ${text(summary.journey)}`,
    '',
    // As far as its path: a journey's site can hold a name and a password, or a key after a `?`.
    `Site: ${code(pageOf(summary.site))}`,
    '',
    `Goal: ${text(summary.goal)}`,
    '',
  ];
  if (summary.per_agent.length === 0) {
    lines.push('No run was made.', '');
    return `${lines.join('\n')}`;
  }

  lines.push('| Agent | Model | Fidelity | Result |', '| --- | --- | --- | --- |');
  for (const entry of summary.per_agent) {
    const notCompleted = entry.not_completed ?? 0;
    const beside = notCompleted > 0 ? ` (${notCompleted} not completed)` : '';
    lines.push(
      `| ${text(entry.agent.profile)} | ${text(entry.agent.model ?? 'none')} | ${FIDELITY_LABELS[entry.agent.fidelity]} | ${passRateText(entry.passed, entry.total)}${beside} |`,
    );
  }
  lines.push('');

  for (const entry of summary.per_agent) {
    const notCompleted = entry.not_completed ?? 0;
    if (notCompleted === 0) continue;
    lines.push(
      `${text(agentName(entry.agent))}: ${
        notCompleted === 1
          ? '1 run was not completed. It is not in the pass rate and is not a result about the site.'
          : `${notCompleted} runs were not completed. They are not in the pass rate and are not results about the site.`
      }`,
      '',
    );
  }

  for (const entry of summary.per_agent) {
    if (!entry.top_cause) continue;
    const cause = FAILURE_CAUSES[entry.top_cause];
    lines.push(
      `### ${text(entry.agent.profile)} (${text(entry.agent.model ?? 'no model')}): ${cause.label}`,
      '',
    );
    const failed = summary.runs.filter((run) => run.status === 'failed' && sameAgent(run.agent, entry.agent));
    const shared = failed.filter((run) => run.cause === entry.top_cause);
    const example = shared[0];
    if (example) {
      const at = stopped(example);
      lines.push(`- Stopped at: ${at.step}${at.action ? `, ${code(at.action)}` : ''}${at.outcome}`);
      if (at.page) lines.push(`- Page: ${code(at.page)}`);
      if (at.why) lines.push(`- Why: ${text(at.why)}`);
      if (at.fix) lines.push(`- ${at.fix.label}: ${text(at.fix.text)}`);
      if (shared.length > 1) {
        lines.push(
          `- That is the first of ${shared.length} runs with this cause. The report has each of them.`,
        );
      }
    } else {
      // A summary with no such run in it, as an older one might be: the cause's usual fix is still true.
      lines.push(`- Typical fix: ${cause.typical_fix}.`);
    }
    const others = new Map<string, number>();
    for (const run of failed) {
      if (run.cause === entry.top_cause) continue;
      others.set(causeLabel(run), (others.get(causeLabel(run)) ?? 0) + 1);
    }
    if (others.size > 0) {
      const list = [...others].map(([label, count]) => `${label} (${count} ${plural(count, 'run', 'runs')})`);
      lines.push(`- Other causes: ${list.join(', ')}.`);
    }
    if (entry.false_successes > 0) {
      lines.push(
        `- ${entry.false_successes} ${plural(entry.false_successes, 'run', 'runs')} claimed success that the checks did not confirm.`,
      );
    }
    lines.push('');
  }

  lines.push(
    'The report is `report.html` in the same folder as this file, with a video and a trace of each run.',
    '',
  );
  return lines.join('\n');
}
