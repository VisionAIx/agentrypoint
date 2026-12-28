/**
 * What the public repository may hold. Working notes, plans and personal details belong elsewhere, and
 * a file that is pushed once stays in the history, so they are caught here first.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Every document there is. A new one is added here on purpose, by someone who has read it. */
const DOCUMENTS = [
  '.github/pull_request_template.md',
  'CHANGELOG.md',
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  'README.md',
  'SECURITY.md',
  'SUPPORT.md',
  'TRADEMARKS.md',
  'docs/agent-identity.md',
  'docs/agents-and-models.md',
  'docs/ci.md',
  'docs/cli.md',
  'docs/failure-causes.md',
  'docs/journey-format.md',
  'docs/mcp.md',
  'docs/method.md',
  'docs/model-notes.md',
  'docs/quickstart.md',
  'docs/sandbox.md',
  'docs/security.md',
  'packages/cli/README.md',
  'plugins/agentrypoint/README.md',
  'plugins/agentrypoint/skills/agentrypoint/SKILL.md',
  'skills/agentrypoint/SKILL.md',
];

/** A folder that belongs to a person, on Windows, macOS or Linux. */
const PERSONAL_FOLDER = /[A-Za-z]:[\\/]+Users[\\/]+\w|(?<![\w.])\/(?:Users|home)\/\w+\//;
const EMAIL = /[\w.%+-]+@([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})\b/gi;
/** Names kept for examples (RFC 2606), and addresses nobody reads. */
const NOBODY = /(?:^|\.)example(?:\.(?:com|net|org))?$|^users\.noreply\.github\.com$|^evil\.net$/i;

// A copy without its history, such as a downloaded archive, has no list of tracked files to read.
// A new file counts before it is committed, so that what is wrong with it shows in time.
describe.skipIf(!existsSync(join(ROOT, '.git')))('what the repository holds', () => {
  const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((name) => name && existsSync(join(ROOT, name)));

  test('no document but the ones written for its readers', () => {
    const documents = tracked.filter((name) => /\.(?:mdx?|txt|docx?|pdf|csv|log)$/i.test(name));
    expect(documents.sort()).toEqual([...DOCUMENTS].sort());
  });

  test("no person's folder or email address in any file", () => {
    const found: string[] = [];
    for (const name of tracked) {
      if (/\.(?:png|gif|jpe?g|webp)$|^pnpm-lock\.yaml$/i.test(name)) continue;
      for (const [index, line] of readFileSync(join(ROOT, name), 'utf8').split('\n').entries()) {
        if (PERSONAL_FOLDER.test(line)) found.push(`${name}:${index + 1} names a person's folder`);
        for (const match of line.matchAll(EMAIL)) {
          if (!NOBODY.test(match[1] ?? '')) found.push(`${name}:${index + 1} has an email address`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
