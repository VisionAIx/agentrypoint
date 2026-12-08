import { PLANNED_HARNESSES } from '@agentrypoint/harness';
import { type CliIo, EXIT } from '../io.ts';
import { loadJourney } from '../journey-file.ts';

/** `agentrypoint validate <file>`: exit 1, with each problem and its path, if the file is not a valid journey. */
export async function validateCommand(io: CliIo, file: string): Promise<number> {
  const journey = await loadJourney(io, file);
  if (!journey) return EXIT.FAILED;

  const agents = journey.agents.length === 1 ? '1 agent' : `${journey.agents.length} agents`;
  const runs = journey.runs === 1 ? '1 run' : `${journey.runs} runs`;
  const stop = journey.stop_before ? `stops before ${journey.stop_before}` : 'has no stop point';
  io.out(`${file} is valid: "${journey.name}" on ${journey.site}, ${agents}, ${runs} each, ${stop}.`);

  // Valid, but worth knowing before a run is started.
  for (const [index, agent] of journey.agents.entries()) {
    if (PLANNED_HARNESSES.includes(agent.harness)) {
      io.out(
        `Note: agents.${index} uses the "${agent.harness}" harness, which is planned and cannot run yet.`,
      );
    }
    if (agent.harness === 'scripted' && (agent.script ?? []).length === 0) {
      io.out(`Note: agents.${index} is scripted but has no script, so it cannot run.`);
    }
  }
  if (journey.stop_before === null) {
    io.out(
      'Note: stop_before is null. The harness still refuses every action it recognises that would pay or place an order, but nothing else ends the run early.',
    );
  }
  return EXIT.OK;
}
