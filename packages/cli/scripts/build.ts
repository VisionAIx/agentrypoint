/**
 * Builds the `agentrypoint` package for npm: one file, `dist/bin.js`, that holds the command and
 * every `@agentrypoint/*` package it uses. Third-party packages are left as imports and installed
 * as this package's `dependencies`, so Playwright keeps its own browser download and each package
 * keeps its own licence. LICENSE and NOTICE are copied in from the repository root.
 *
 *   node scripts/build.ts
 *
 * npm runs it before it packs or publishes. It stops with an error, and no package, if the bundle
 * imports a package that is not in `dependencies`, or names a version other than the one the
 * engine's own packages use.
 */
import { copyFile, readdir, readFile, rm } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { ENGINE_VERSION } from '../../runner/src/version.ts';

interface Manifest {
  name: string;
  version: string;
  engines?: { node?: string };
  dependencies?: Record<string, string>;
}

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = join(PACKAGE, '..', '..');
const OUTFILE = join(PACKAGE, 'dist', 'bin.js');

const problems: string[] = [];
const readManifest = async (dir: string): Promise<Manifest> =>
  JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Manifest;

const manifest = await readManifest(PACKAGE);
const dependencies = manifest.dependencies ?? {};
if (manifest.version !== ENGINE_VERSION) {
  problems.push(`package.json says ${manifest.version} but ENGINE_VERSION is ${ENGINE_VERSION}.`);
}
const nodeMajor = /^>=\s*(\d+)/.exec(manifest.engines?.node ?? '')?.[1];
if (!nodeMajor) problems.push('engines.node must read ">=<major>": the bundle is built for that version.');

// The version each of the engine's packages asks for, so that the bundle runs against the same.
const wanted = new Map<string, Set<string>>();
for (const dir of ['packages', join('packages', 'adapters')]) {
  for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
    const at = join(ROOT, dir, entry.name);
    if (!entry.isDirectory() || at === PACKAGE) continue;
    const own = await readManifest(at).catch(() => null);
    for (const [name, version] of Object.entries(own?.dependencies ?? {})) {
      if (version.startsWith('workspace:')) continue;
      wanted.set(name, (wanted.get(name) ?? new Set()).add(version));
    }
  }
}

if (problems.length === 0) {
  await rm(join(PACKAGE, 'dist'), { recursive: true, force: true });
  const result = await build({
    absWorkingDir: PACKAGE,
    entryPoints: ['src/bin.ts'],
    outfile: OUTFILE,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: `node${nodeMajor}`,
    charset: 'utf8',
    external: Object.keys(dependencies).flatMap((name) => [name, `${name}/*`]),
    // `serve.ts` starts a demo store when it is the file Node was started with. Inside the bundle
    // that file is `bin.js`, so the check must not survive bundling.
    define: { 'import.meta.main': 'false' },
    metafile: true,
    logLevel: 'silent',
  });
  for (const warning of result.warnings) problems.push(`esbuild: ${warning.text}`);

  const packageOf = (path: string): string =>
    path
      .split('/')
      .slice(0, path.startsWith('@') ? 2 : 1)
      .join('/');
  // Only the engine's own source goes into the bundle. A file from node_modules belongs to a
  // package that is missing from `dependencies`.
  const bundled = new Set<string>();
  for (const input of Object.keys(result.metafile.inputs)) {
    const at = input.lastIndexOf('node_modules/');
    if (at >= 0) bundled.add(packageOf(input.slice(at + 'node_modules/'.length)));
  }
  for (const name of bundled) problems.push(`${name} would be bundled: add it to dependencies.`);

  const builtins = new Set(builtinModules);
  const used = new Set<string>();
  for (const output of Object.values(result.metafile.outputs)) {
    for (const { path, external } of output.imports) {
      if (!external || path.startsWith('node:') || builtins.has(path)) continue;
      const name = packageOf(path);
      used.add(name);
      const version = dependencies[name] ?? '';
      const others = [...(wanted.get(name) ?? [])].filter((other) => other !== version);
      if (others.length > 0) {
        problems.push(
          `dependencies has ${name} ${version}, but the engine's packages use ${others.join(', ')}.`,
        );
      }
    }
  }
  for (const name of Object.keys(dependencies)) {
    if (!used.has(name)) problems.push(`${name} is in dependencies, but the bundle does not import it.`);
  }
  const text = await readFile(OUTFILE, 'utf8');
  if (!text.startsWith('#!/usr/bin/env node\n')) problems.push('dist/bin.js does not start with a shebang.');
  if (text.includes('import.meta.main')) problems.push('dist/bin.js still reads import.meta.main.');

  for (const file of ['LICENSE', 'NOTICE']) await copyFile(join(ROOT, file), join(PACKAGE, file));
  if (problems.length === 0) {
    const size = (Buffer.byteLength(text) / 1024).toFixed(0);
    console.log(`dist/bin.js: ${size} kB, importing ${[...used].sort().join(', ')}.`);
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`build: ${problem}`);
  // Nothing half-checked is left to be packed.
  await rm(join(PACKAGE, 'dist'), { recursive: true, force: true });
  process.exitCode = 1;
}
