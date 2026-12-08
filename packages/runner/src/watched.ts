/**
 * A model client as a run holds it: the run can see whether a call is in flight and for how long,
 * and can end every call it has given up on.
 */
import type { ModelClient } from '@agentrypoint/spec';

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

/** A model client that says whether a call to the model is in flight, and for how long, and can end them. */
export function watched(model: ModelClient): Watched {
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
          return await model.complete({ ...request, signal });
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
