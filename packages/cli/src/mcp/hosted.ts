/**
 * The tools of `agentrypoint mcp` that use AgentryPoint's hosted service: the same journeys, run
 * from its servers. They are offered only when an API token of a workspace is set, and they are the
 * only tools here that send anything anywhere but the store under test.
 *
 * Three rules hold the token:
 * - It goes to one address, written below, and no setting moves it. A redirect is an error.
 * - It is sent only if it is shaped like a token, so a password put in its place by mistake stays
 *   on this machine.
 * - It is never part of an answer, whatever the service or the network says back.
 *
 * What the service says back is another party's words given to a model, so each value is kept to
 * one line of a set length and can never be read as a line of this tool's own.
 */
import { ENGINE_VERSION } from '@agentrypoint/runner';
import { z } from 'zod';
import { brief } from '../io.ts';
import { define, type Tool, type ToolResult } from './protocol.ts';

/** The one address the token is ever sent to. */
export const HOSTED_ORIGIN = 'https://app.agentrypoint.com';
/** The setting the token is read from. */
export const TOKEN_NAME = 'AGENTRYPOINT_TOKEN';

const TOKEN_SHAPE = /^ap_live_[A-Za-z0-9_-]{43}$/;
/** How long one request may take. */
const REQUEST_SECONDS = 20;
/** How long between two readings of a check that has not ended. */
const POLL_SECONDS = 5;
const DEFAULT_WAIT_SECONDS = 45;
const MAX_WAIT_SECONDS = 600;
/** The most failed runs one answer lists. The check's page has them all. */
const FAILED_RUNS_SHOWN = 20;

export interface HostedContext {
  /** What `AGENTRYPOINT_TOKEN` holds. */
  token: string;
  fetch: typeof fetch;
}

const Refusal = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

const Journeys = z.object({
  journeys: z.array(
    z.object({ id: z.string(), name: z.string(), site_host: z.string(), site_verified: z.boolean() }),
  ),
});

const Started = z.object({ check_id: z.uuid(), url: z.string() });

const CheckRead = z.object({
  id: z.string(),
  status: z.string(),
  journey_name: z.string(),
  site_host: z.string(),
  total_runs: z.number(),
  passed_runs: z.number(),
  completed_runs: z.number(),
  not_completed_runs: z.number(),
  agents: z.array(
    z.object({
      label: z.string(),
      model: z.string().nullable(),
      passed: z.number(),
      total: z.number(),
      not_completed: z.number(),
    }),
  ),
  runs: z.array(
    z.object({ status: z.string(), cause: z.string().nullable(), cause_reason: z.string().nullable() }),
  ),
  url: z.string(),
});
type CheckRead = z.infer<typeof CheckRead>;

/** One line of at most `max` characters, whatever was sent. */
function line(value: string, max = 300): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const failed = (text: string): ToolResult => ({ text, isError: true });

/** A check's page, if the address given for it is on the service's own site. */
function page(url: string): string | null {
  return url.startsWith(`${HOSTED_ORIGIN}/`) ? line(url, 200) : null;
}

type Asked = { ok: true; body: unknown } | { ok: false; result: ToolResult };

/** Ask the service one thing. Every way it can go wrong comes back as a tool's answer. */
async function ask(
  context: HostedContext,
  signal: AbortSignal,
  method: 'GET' | 'POST',
  path: string,
  send?: unknown,
): Promise<Asked> {
  const { token } = context;
  if (!TOKEN_SHAPE.test(token)) {
    return {
      ok: false,
      result: failed(
        `${TOKEN_NAME} is set, but what it holds is not an AgentryPoint API token: ap_live_ followed by 43 characters. Nothing was sent. Make a token on the API page of your workspace, at ${HOSTED_ORIGIN}, and set it again.`,
      ),
    };
  }
  let response: Response;
  let text: string;
  try {
    response = await context.fetch(`${HOSTED_ORIGIN}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'user-agent': `agentrypoint-mcp/${ENGINE_VERSION}`,
        ...(send === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(send === undefined ? {} : { body: JSON.stringify(send) }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_SECONDS * 1000)]),
    });
    text = await response.text();
  } catch (error) {
    const why = line(brief(error).replaceAll(token, '(the token)'), 200);
    return { ok: false, result: failed(`AgentryPoint's service could not be reached: ${why}`) };
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Left as null: said below as an answer this tool cannot read.
  }
  if (response.ok) return { ok: true, body };
  if (response.status === 401) {
    return {
      ok: false,
      result: failed(
        `The API token in ${TOKEN_NAME} was not accepted. A token stops working when it is revoked, or when the person who made it leaves the workspace. Make a new one on the API page of the workspace, at ${HOSTED_ORIGIN}.`,
      ),
    };
  }
  const refusal = Refusal.safeParse(body);
  if (!refusal.success) return { ok: false, result: unreadable(response.status) };
  const { code, message } = refusal.data.error;
  return {
    ok: false,
    result: failed(`AgentryPoint refused this (${response.status} ${line(code, 60)}): ${line(message)}`),
  };
}

function unreadable(status: number): ToolResult {
  return failed(`AgentryPoint answered ${status}, and not in a form this tool reads. Try again in a minute.`);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted || ms <= 0) {
      done();
      return;
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}

const ended = (check: CheckRead): boolean => check.status === 'completed' || check.status === 'cancelled';

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * A hosted check in words, counted as the service counts it: the pass rate is of the runs that
 * finished with a verdict, and a run that was not completed is said beside it, never inside it.
 */
function describeHostedCheck(check: CheckRead): string {
  const out = [
    `Hosted check of "${line(check.journey_name, 120)}" on ${line(check.site_host, 120)}: ${line(check.status, 20)}.`,
  ];
  if (!ended(check)) {
    const closed = check.completed_runs + check.not_completed_runs;
    out.push(
      `${closed} of ${plural(check.total_runs, 'run has', 'runs have')} ended. Call hosted_read_check again to wait for the rest.`,
    );
  }
  if (check.completed_runs > 0) {
    out.push(
      `${check.passed_runs} of ${check.completed_runs} passed${ended(check) ? '' : ' so far'}, counting the runs that finished with a verdict.`,
    );
  } else if (ended(check)) {
    out.push('No run finished with a verdict, so there is no pass rate.');
  }
  if (check.not_completed_runs > 0) {
    out.push(
      `${plural(check.not_completed_runs, 'run was', 'runs were')} not completed: a fault of the service or the model, which says nothing about the store and is not counted as a failure.`,
    );
  }
  const agents = check.agents.filter((agent) => agent.total > 0 || agent.not_completed > 0);
  if (agents.length > 0) {
    out.push('', 'By agent');
    for (const agent of agents) {
      const model = agent.model === null ? '' : `, ${line(agent.model, 80)}`;
      const beside = agent.not_completed > 0 ? ` (${agent.not_completed} not completed)` : '';
      out.push(`  ${agent.passed} of ${agent.total} passed  ${line(agent.label, 80)}${model}${beside}`);
    }
  }
  const failures = check.runs.filter((run) => run.status === 'failed');
  if (failures.length > 0) {
    out.push('', 'Failed runs, each with its cause');
    for (const run of failures.slice(0, FAILED_RUNS_SHOWN)) {
      const cause = line(run.cause ?? 'unknown', 40);
      out.push(run.cause_reason === null ? `  ${cause}` : `  ${cause}: ${line(run.cause_reason)}`);
    }
    if (failures.length > FAILED_RUNS_SHOWN) {
      out.push(`  and ${failures.length - FAILED_RUNS_SHOWN} more, on the check's page.`);
    }
  }
  const where = page(check.url);
  if (where) out.push('', `Each run's steps, pictures and suggested fix are on the check's page: ${where}`);
  return out.join('\n');
}

export function hostedTools(context: HostedContext): Tool[] {
  return [
    define({
      name: 'hosted_list_journeys',
      title: "List the workspace's journeys on the hosted service",
      description:
        "List the journeys of the AgentryPoint workspace the API token belongs to: each one's name, its store, and the id that hosted_start_check takes. It reads from AgentryPoint's service and changes nothing.",
      input: z.strictObject({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      run: async (_args, call) => {
        const asked = await ask(context, call.signal, 'GET', '/api/v1/journeys');
        if (!asked.ok) return asked.result;
        const read = Journeys.safeParse(asked.body);
        if (!read.success) return unreadable(200);
        const { journeys } = read.data;
        if (journeys.length === 0) {
          return {
            isError: false,
            text: `This workspace has no journey yet. Make one in the dashboard, at ${HOSTED_ORIGIN}, then call this again.`,
          };
        }
        return {
          isError: false,
          text: [
            `${plural(journeys.length, 'journey', 'journeys')} in this workspace, as name, store and id. Start a check of one with hosted_start_check and its id.`,
            'A check started from here needs a store the workspace has verified that it owns: one marked "site not verified" is refused until that is done in the dashboard.',
            '',
            ...journeys.map(
              (journey) =>
                `  ${line(journey.name, 120)}  ${line(journey.site_host, 120)}  ${line(journey.id, 40)}${journey.site_verified ? '' : '  site not verified'}`,
            ),
          ].join('\n'),
        };
      },
    }),

    define({
      name: 'hosted_start_check',
      title: 'Start a check on the hosted service',
      description:
        "Start a check of one of the workspace's journeys on AgentryPoint's servers: each of the journey's agents runs it, with the models the service hosts, so no model key is needed on this machine. It uses runs from the workspace's monthly allowance. The store must be one the workspace has verified that it owns. The answer is the check's id: read the result with hosted_read_check.",
      input: z.strictObject({
        journey_id: z.uuid().describe('The id of the journey, as hosted_list_journeys gives it.'),
        runs: z
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe('How many times each agent runs, from 1 to 20. Left out: what the journey says.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      run: async ({ journey_id, runs }, call) => {
        const asked = await ask(context, call.signal, 'POST', '/api/v1/checks', {
          journey_id,
          ...(runs === undefined ? {} : { runs }),
        });
        if (!asked.ok) return asked.result;
        const read = Started.safeParse(asked.body);
        if (!read.success) return unreadable(202);
        const where = page(read.data.url);
        return {
          isError: false,
          text: [
            `Check ${read.data.check_id} is queued on AgentryPoint's servers.`,
            'Read it with hosted_read_check and that id. A hosted check takes minutes.',
            ...(where ? [`Its page, for a person: ${where}`] : []),
          ].join('\n'),
        };
      },
    }),

    define({
      name: 'hosted_read_check',
      title: 'Read a check on the hosted service',
      description:
        'Read a check on the hosted service: its pass rate for each agent and model, the runs that were not completed beside it, and the cause of each failed run. It waits up to wait_seconds for a check that has not ended, and says so if it still has not. It changes nothing.',
      input: z.strictObject({
        check_id: z.uuid().describe('The id of the check, as hosted_start_check gives it.'),
        wait_seconds: z
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(
            `How many seconds to wait for the check to end before answering with how far it has got. From 0 to ${MAX_WAIT_SECONDS}; ${DEFAULT_WAIT_SECONDS} when left out. Keep it below the time your client gives a tool call.`,
          ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      run: async ({ check_id, wait_seconds }, call) => {
        const until = Date.now() + (wait_seconds ?? DEFAULT_WAIT_SECONDS) * 1000;
        for (;;) {
          const asked = await ask(context, call.signal, 'GET', `/api/v1/checks/${check_id}`);
          if (!asked.ok) return asked.result;
          const read = CheckRead.safeParse(asked.body);
          if (!read.success) return unreadable(200);
          const left = until - Date.now();
          if (ended(read.data) || left <= 0 || call.signal.aborted) {
            return { isError: false, text: describeHostedCheck(read.data) };
          }
          await sleep(Math.min(POLL_SECONDS * 1000, left), call.signal);
        }
      },
    }),
  ];
}
