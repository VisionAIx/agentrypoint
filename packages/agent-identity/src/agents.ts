/**
 * The names known agents put in their user-agent. The same names, in the same order, as
 * `@agentrypoint/traffic` counts in an access log (a test holds the two together). A name proves
 * nothing: anyone can send it.
 */
export const AGENT_TOKENS: readonly string[] = [
  'ChatGPT-User',
  'Claude-User',
  'Perplexity-User',
  'Google-Agent',
  'OAI-SearchBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'GPTBot',
  'ClaudeBot',
  'AgentryPointBot',
];

/** The known name a user-agent holds, in any case, or null. */
export function namedAgent(userAgent: string | null): string | null {
  const text = (userAgent ?? '').toLowerCase();
  return AGENT_TOKENS.find((token) => text.includes(token.toLowerCase())) ?? null;
}
