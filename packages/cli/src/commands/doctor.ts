import { availableProfiles } from '@agentrypoint/harness';
import { listProviders, PROVIDERS } from '@agentrypoint/models';
import { type CliDeps, type CliIo, EXIT, loadEnvironment } from '../io.ts';
import { commandName } from '../terminal.ts';

const NODE_MAJOR_NEEDED = 24;

/** The environment names a provider reads. Names only: a value is never read here, let alone printed. */
function namesFor(id: string): string[] {
  const preset = PROVIDERS[id];
  if (!preset) return [];
  return [...(preset.keyEnv ? [preset.keyEnv] : []), ...(preset.extraEnv ?? [])];
}

/**
 * `agentrypoint doctor`: say whether this machine can run a check. Looks at Node, Chromium and each
 * model provider. Exits 1 if Node or Chromium is not usable; a provider is optional, because the
 * demo and scripted agents need none.
 */
export async function doctorCommand(io: CliIo, deps: CliDeps, nodeVersion: string): Promise<number> {
  const env = loadEnvironment(io);
  let healthy = true;
  const line = (ok: boolean, text: string): void => io.out(`  ${ok ? 'ok     ' : 'problem'}  ${text}`);

  io.out('AgentryPoint doctor');
  io.out('');
  io.out('This machine');
  const major = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? '0');
  const nodeOk = major >= NODE_MAJOR_NEEDED;
  line(nodeOk, `Node.js ${nodeVersion}${nodeOk ? '' : ` (version ${NODE_MAJOR_NEEDED} or later is needed)`}`);
  if (!nodeOk) healthy = false;

  const browser = await deps.browserStatus();
  line(browser.ok, browser.detail);
  if (!browser.ok) healthy = false;

  io.out('');
  io.out('Model providers');
  for (const provider of listProviders(env)) {
    const names = namesFor(provider.id);
    // A custom endpoint is usable with its address alone: many local servers take no key.
    const needs =
      provider.id === 'custom'
        ? 'MODEL_BASE_URL, and MODEL_API_KEY if the endpoint wants one'
        : names.join(' and ');
    io.out(
      provider.configured
        ? `  configured      ${provider.label} (${provider.id === 'custom' ? 'MODEL_BASE_URL' : needs})`
        : `  not configured  ${provider.label} (set ${needs})`,
    );
  }

  io.out('');
  const model = env.AGENTRYPOINT_MODEL?.trim();
  io.out(
    model
      ? `Default model (AGENTRYPOINT_MODEL): ${model}`
      : 'Default model: AGENTRYPOINT_MODEL is not set. Agents that name no model cannot run until it is.',
  );
  io.out(
    `Agent profiles you can use now: ${availableProfiles(env)
      .map((profile) => profile.profile)
      .join(', ')}`,
  );
  io.out('');
  io.out(
    healthy
      ? 'Ready. Try: agentrypoint run --demo'
      : 'Not ready: put right what is marked "problem" above, then run doctor again.',
  );
  if (healthy) io.out(`For a tour of a run that passes and one that fails: ${commandName(io)} demo`);
  return healthy ? EXIT.OK : EXIT.FAILED;
}
