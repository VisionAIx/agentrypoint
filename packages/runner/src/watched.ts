/**
 * A model client as a run holds it: the run can see whether a call is in flight and for how long,
 * and can end every call it has given up on. It can also put a question again when the model is slow.
 */
import type { ModelClient, ModelRequest, ModelResponse } from '@agentrypoint/spec';

export interface Watched {
  client: ModelClient;
  /** A call to the model is in flight. */
  waiting: () => boolean;
  /** How long the oldest call in flight has been going, or 0 when there is none. */
  callAgeMs: () => number;
  /**
   * The run has given up on the model: every call in flight is ended, and any made later is ended
   * as it starts (an agent still reading the page when its step was cut asks its model only after).
   * Nothing is left waiting on, or spending through, a model after its run has moved on.
   */
  abandon: () => void;
}

/** How many times more a slow model is asked the same question. */
const MORE_ASKS = 2;

/**
 * The first answer to a question that is put again each time `everyMs` passes without one. The time
 * a hosted model takes for the same question can vary tenfold, so a second call often answers before
 * a slow first one. A call that fails is the outcome only when no other is going. Once there is an
 * outcome the other calls are ended.
 */
function firstAnswer(model: ModelClient, request: ModelRequest, everyMs: number): Promise<ModelResponse> {
  return new Promise((resolve, reject) => {
    const others = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, others.signal]) : others.signal;
    let asked = 0;
    let going = 0;
    let timer: NodeJS.Timeout | undefined;
    const end = (): void => {
      clearTimeout(timer);
      others.abort();
    };
    const ask = (): void => {
      asked++;
      going++;
      timer = asked <= MORE_ASKS ? setTimeout(ask, everyMs) : undefined;
      model.complete({ ...request, signal }).then(
        (answer) => {
          resolve(answer);
          end();
        },
        (error: unknown) => {
          going--;
          if (going > 0) return;
          reject(error);
          end();
        },
      );
    };
    request.signal?.addEventListener('abort', () => clearTimeout(timer), { once: true });
    ask();
  });
}

/**
 * A model client that says whether a call to the model is in flight, and for how long, and can end
 * them. With `askAgainMs`, a question with no answer by then is put again (see `firstAnswer`); it is
 * still one call, as old as the first time it was put.
 */
export function watched(model: ModelClient, askAgainMs?: number): Watched {
  const started = new Set<{ at: number; ending: AbortController }>();
  let abandoned = false;
  return {
    client: {
      ref: model.ref,
      async complete(request) {
        const call = { at: performance.now(), ending: new AbortController() };
        if (abandoned) call.ending.abort();
        started.add(call);
        const signal = request.signal
          ? AbortSignal.any([request.signal, call.ending.signal])
          : call.ending.signal;
        try {
          return await (askAgainMs === undefined
            ? model.complete({ ...request, signal })
            : firstAnswer(model, { ...request, signal }, askAgainMs));
        } finally {
          started.delete(call);
        }
      },
    },
    waiting: () => started.size > 0,
    callAgeMs: () => {
      let oldest = Number.POSITIVE_INFINITY;
      for (const call of started) oldest = Math.min(oldest, call.at);
      return started.size > 0 ? performance.now() - oldest : 0;
    },
    abandon: () => {
      abandoned = true;
      for (const call of started) call.ending.abort();
    },
  };
}
