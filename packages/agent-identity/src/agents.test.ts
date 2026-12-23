import { TRAFFIC_AGENTS } from '@agentrypoint/traffic';
import { expect, test } from 'vitest';
import { AGENT_TOKENS } from './agents.ts';

test('the names are the ones an access log is read for', () => {
  expect(AGENT_TOKENS).toEqual(TRAFFIC_AGENTS.map((agent) => agent.token));
});
