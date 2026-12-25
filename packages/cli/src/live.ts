/**
 * The lines printed while runs are in flight: one for each step as it happens, and one for each
 * run when it ends. Everything a page could have written is made safe to print first.
 */
import { FAILURE_CAUSES, HIDDEN_TEXT, type RunResult, type StepRecord } from '@agentrypoint/spec';
import { clip, type Paint, printable, wrap } from './terminal.ts';

/** The control a step was done to, as the agent was shown it. One with no accessible name has none. */
function control(step: StepRecord, missing: string): string {
  const target = step.target;
  if (target) {
    const name = printable(target.name);
    return name ? `"${clip(name, 40)}" (${printable(target.role)})` : `an unnamed ${printable(target.role)}`;
  }
  const ref = 'ref' in step.action ? printable(step.action.ref) : '';
  return ref || missing;
}

/** What a step did: the action in one word, and what it was done to. */
export function stepWords(step: StepRecord): { verb: string; what: string } {
  const action = step.action;
  switch (action.type) {
    case 'click':
      return { verb: 'click', what: control(step, 'an element that was not found') };
    case 'type': {
      const field = control(step, 'a field that was not found');
      // Text the record does not hold: a password, a code, a card, or a field never looked at.
      const text = action.text === HIDDEN_TEXT ? 'hidden text' : `"${clip(printable(action.text), 28)}"`;
      const typed = `${text} in ${field}`;
      return { verb: 'type', what: action.submit ? `${typed}, then submit` : typed };
    }
    case 'select': {
      const choice = control(step, 'a choice that was not found');
      return { verb: 'select', what: `"${clip(printable(action.value), 28)}" in ${choice}` };
    }
    case 'scroll':
      return { verb: 'scroll', what: action.direction };
    case 'goto':
      return { verb: 'go to', what: printable(action.url) };
    case 'back':
      return { verb: 'back', what: '' };
    case 'wait':
      return { verb: 'wait', what: `${action.seconds} s` };
    case 'finish':
      return {
        verb: 'finish',
        what: `${action.success ? 'success' : 'not successful'}: ${printable(action.message)}`,
      };
    case 'give_up':
      return { verb: 'give up', what: printable(action.reason) };
  }
}

function took(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
}

/** The page a step was on: its path on the tested site, with the host in front when it is another one. */
export function placeOf(url: string, site: string): string {
  try {
    const at = new URL(url);
    return printable(at.host === new URL(site).host ? at.pathname : `${at.host}${at.pathname}`);
  } catch {
    return printable(url);
  }
}

/** The line that says which page the steps below it were on. Printed when the page changes. */
export function placeLine(place: string, paint: Paint, width: number): string {
  return `       ${paint.dim('on')} ${paint.place(clip(place, Math.max(20, width - 12)))}`;
}

/**
 * One step: its number, the action, the control's name, the outcome and the time it took. A note
 * the harness left on the step, such as what covered the control, follows on lines of its own.
 */
export function stepLines(step: StepRecord, paint: Paint, width: number): string[] {
  const { verb, what } = stepWords(step);
  // Wide enough for a control's name, and no wider: the outcome should sit near what was done.
  const room = Math.min(54, Math.max(28, width - 33));
  const tint = step.outcome === 'ok' ? paint.good : step.outcome === 'blocked' ? paint.warn : paint.bad;
  const lines = [
    `  ${paint.dim(String(step.index).padStart(3))}  ${verb.padEnd(7)} ${clip(what, room).padEnd(room)}` +
      `  ${tint(step.outcome.padEnd(7))} ${paint.dim(took(step.ms).padStart(7))}`,
  ];
  if (step.note) {
    for (const line of wrap(printable(step.note), width - 16))
      lines.push(`${' '.repeat(15)}${paint.dim(line)}`);
  }
  return lines;
}

/** One finished run: its number, how it ended, whose it was, its effort, and for a failure the cause. */
export function runLine(result: RunResult, done: number, total: number, paint: Paint): string {
  // The profile and, when there is one, the model: two models on one profile are two agents.
  const who = `${result.agent.profile}${result.agent.model ? ` (${result.agent.model})` : ''}`;
  const tint = result.status === 'passed' ? paint.good : result.status === 'failed' ? paint.bad : paint.warn;
  const head = `  run ${done} of ${total}  ${tint(result.status.padEnd(6))}  ${who}`;
  const effort = `${result.effort.steps} ${result.effort.steps === 1 ? 'step' : 'steps'}, ${result.effort.seconds} s`;
  if (result.status === 'error') return `${head}  ${printable(result.error ?? '') || 'engine fault'}`;
  if (result.status === 'passed') return `${head}  ${effort}`;
  const cause = result.cause ? FAILURE_CAUSES[result.cause].label : 'no cause recorded';
  return `${head}  ${effort}  ${cause}${result.false_success ? ' (the agent claimed success)' : ''}`;
}
