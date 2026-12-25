/**
 * The ending of a check: a pass rate for each agent and, for a failure, where the run stopped,
 * the cause, the reason and the fix. A person should not need to open a file to learn what went
 * wrong.
 */
import {
  type AgentIdentity,
  type AgentSummary,
  type CheckSummary,
  FAILURE_CAUSES,
  FIDELITY_LABELS,
  passRateText,
  type RunResult,
} from '@agentrypoint/spec';
import { stepWords } from './live.ts';
import { type Paint, printable, wrap } from './terminal.ts';

/** Where a run on this machine comes from. A report always says so. */
export const ORIGIN = 'local';

/** Who ran: the agent, its model and whether it is the real product. Printed beside every pass rate. */
function describeAgent(agent: AgentIdentity): string {
  return `agent ${agent.profile}, model ${agent.model ?? 'none'}, fidelity "${FIDELITY_LABELS[agent.fidelity]}", origin ${ORIGIN}`;
}

/** One agent is a profile and a model, the way the summary groups runs. */
function sameAgent(a: AgentIdentity, b: AgentIdentity): boolean {
  return a.profile === b.profile && (a.model ?? null) === (b.model ?? null);
}

/** A page's address without its query string, which the report keeps and a terminal need not show. */
function pageOf(url: string): string {
  try {
    const at = new URL(url);
    return printable(`${at.origin}${at.pathname}`);
  } catch {
    return printable(url);
  }
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** The width of the widest label below, so that what follows each of them starts in one column. */
const LABEL = 'Stopped at:'.length;

/** A label and its text, wrapped, with the lines after the first set under the text. */
function keyed(
  indent: string,
  label: string,
  text: string,
  paint: Paint,
  width: number,
  tint: (line: string) => string = (line) => line,
): string[] {
  const head = label.padEnd(LABEL);
  const under = ' '.repeat(head.length + 1);
  return wrap(text, width - indent.length - under.length).map(
    (line, index) => `${indent}${index === 0 ? `${paint.dim(head)} ` : under}${tint(line)}`,
  );
}

/**
 * What stopped a failed run: the step it stopped at and its page, the reason, and the fix with its
 * summary. `cause` adds the cause's name, for where it has not just been printed.
 */
export function stoppedLines(
  run: RunResult,
  paint: Paint,
  width: number,
  options: { indent: string; cause: boolean },
): string[] {
  const { indent } = options;
  const lines: string[] = [];
  const last = run.steps.at(-1);
  if (last) {
    const { verb, what } = stepWords(last);
    const did = `step ${last.index}, ${verb}${what ? ` ${what}` : ''}${last.outcome === 'ok' ? '' : `: ${last.outcome}`}`;
    lines.push(...keyed(indent, 'Stopped at:', did, paint, width));
    lines.push(...keyed(indent, 'Page:', pageOf(last.url), paint, width));
  } else {
    lines.push(...keyed(indent, 'Stopped at:', 'before the first step', paint, width));
  }
  if (options.cause) {
    const label = run.cause ? FAILURE_CAUSES[run.cause].label : 'No cause recorded';
    lines.push(...keyed(indent, 'Cause:', label, paint, width, paint.bold));
  }
  if (run.cause_reason) lines.push(...keyed(indent, 'Why:', printable(run.cause_reason), paint, width));
  if (run.fix) {
    lines.push(...keyed(indent, 'Fix:', sentence(printable(run.fix.title)), paint, width, paint.bold));
    lines.push(...keyed(indent, '', printable(run.fix.summary), paint, width));
    if (run.fix.snippet) {
      lines.push(...keyed(indent, '', 'The report has a snippet to start from.', paint, width, paint.dim));
    }
  } else if (run.cause) {
    lines.push(...keyed(indent, 'Typical fix:', `${FAILURE_CAUSES[run.cause].typical_fix}.`, paint, width));
  }
  return lines;
}

/**
 * A pass rate is over the runs that finished with a verdict, passed or failed. A run the engine
 * could not finish is in neither number: it is counted beside the rate as not completed, and with
 * no completed run there is no rate to print. The numbers are the summary's own, which is one entry
 * for each profile and model.
 */
export function resultsLines(summary: CheckSummary, paint: Paint, width: number): string[] {
  const lines = ['', paint.bold('Results')];
  for (const entry of summary.per_agent) {
    lines.push(...agentLines(summary, entry, paint, width));
  }
  return lines;
}

function agentLines(summary: CheckSummary, entry: AgentSummary, paint: Paint, width: number): string[] {
  const lines: string[] = [];
  const notCompleted = entry.not_completed ?? 0;
  const beside = notCompleted > 0 ? ` (${notCompleted} not completed)` : '';
  const tint =
    entry.total <= 0
      ? paint.warn
      : entry.passed === entry.total
        ? paint.good
        : entry.passed === 0
          ? paint.bad
          : paint.warn;
  lines.push(
    `  ${tint(paint.bold(passRateText(entry.passed, entry.total)))}${beside}: ${describeAgent(entry.agent)}`,
  );
  if (notCompleted > 0) {
    lines.push(
      notCompleted === 1
        ? '      1 run was not completed. It is not in the pass rate and is not a result about the site.'
        : `      ${notCompleted} runs were not completed. They are not in the pass rate and are not results about the site.`,
    );
  }
  if (entry.top_cause) {
    const cause = FAILURE_CAUSES[entry.top_cause];
    lines.push(`      Most common cause: ${paint.bold(cause.label)}.`);
    const failed = summary.runs.filter((run) => run.status === 'failed' && sameAgent(run.agent, entry.agent));
    const shared = failed.filter((run) => run.cause === entry.top_cause);
    const example = shared[0];
    if (example) {
      lines.push(...stoppedLines(example, paint, width, { indent: '      ', cause: false }));
      if (shared.length > 1) {
        lines.push(
          `      ${paint.dim(`That is the first of ${shared.length} runs with this cause. The report has each of them.`)}`,
        );
      }
    } else {
      // A summary with no such run in it, as an older one might be: the cause's usual fix is still true.
      lines.push(...keyed('      ', 'Typical fix:', `${cause.typical_fix}.`, paint, width));
    }
    const others = new Map<string, number>();
    for (const run of failed) {
      if (run.cause === entry.top_cause) continue;
      const label = run.cause ? FAILURE_CAUSES[run.cause].label : 'No cause recorded';
      others.set(label, (others.get(label) ?? 0) + 1);
    }
    if (others.size > 0) {
      const list = [...others].map(([label, count]) => `${label} (${count} ${count === 1 ? 'run' : 'runs'})`);
      lines.push(...keyed('      ', 'Other causes:', `${list.join(', ')}.`, paint, width));
    }
  }
  if (entry.false_successes > 0) {
    lines.push(
      `      ${entry.false_successes} ${entry.false_successes === 1 ? 'run' : 'runs'} claimed success that the checks did not confirm.`,
    );
  }
  return lines;
}
