import { type AgentAction, HIDDEN_TEXT, type StepRecord } from '@agentrypoint/spec';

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
