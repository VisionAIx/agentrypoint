/**
 * The engine self-test, as a command: `pnpm selftest` at the repository root.
 * Exits 0 only if every check passes. Pass `--keep` to keep the run folders for a look afterwards.
 */
import { runSelfTest } from './selfcheck.ts';

try {
  const outcome = await runSelfTest({
    log: (line) => console.log(line),
    keep: process.argv.includes('--keep'),
  });
  process.exitCode = outcome.ok ? 0 : 1;
} catch (error) {
  console.error(`Self-test could not run: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
