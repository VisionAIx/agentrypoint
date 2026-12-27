/**
 * Where a tool's file may be. A command's file is typed by a person, who chose it. A tool's file is
 * named by a model, and a model can be steered by what it has read: a page of the store under test,
 * a file in the folder. So a file a tool reads or writes is held to where the person started the
 * server, and that is decided on the path as the file system resolves it, not only as it is written.
 */
import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';

/** A file a tool may use, or the words that refuse it. */
export type Placed = { ok: true } | { ok: false; refusal: string };

/**
 * A path on another machine, or a device: `\\server\share\file`, `//server/share/file`, `\\.\pipe`.
 * To look at one is already to ask that machine for it, so it is refused as written, before the
 * file system is asked anything.
 */
const elsewhere = (path: string): boolean => /^[\\/]{2}/.test(path) || /^[\\/]\?\?[\\/]/.test(path);

/**
 * Whether a link's own words keep it on this machine. On Windows only a target beside the link or
 * on a lettered drive does: every other form is a name in the system's own namespace, and a share
 * can be reached through one.
 */
const staysHere = (target: string): boolean =>
  !elsewhere(target) && (process.platform !== 'win32' || !/^[\\/]/.test(target));

/**
 * What is at a path, without following it: a link's target, null for a file or a folder, and
 * nothing for what is not there.
 */
export type Look = (path: string) => string | null | undefined;

const onDisk: Look = (path) => {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch (error) {
    // Only these two say that nothing is there. Anything else is a part that could not be looked at.
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
};

/** More links than this in one path is a circle. */
const MAX_LINKS = 40;

const partsOf = (path: string, root: string): string[] =>
  path
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean);

/**
 * Whether a path leads to another machine or a device through a link. On Windows a link may name
 * a share on another machine, and to follow it is already to ask that machine for it. So the path
 * is walked a part at a time and each part is looked at without being followed: a link's target is
 * read as words, and if those words name another machine, nothing more is looked at. A part that
 * cannot be looked at is not followed either: not being allowed to look is not nothing being there.
 */
export function leadsElsewhere(path: string, look: Look = onDisk): boolean {
  let links = 0;
  let at = parse(path).root;
  const rest = partsOf(path, at);
  while (rest.length > 0) {
    const next = join(at, rest.shift() as string);
    let link: string | null | undefined;
    try {
      link = look(next);
    } catch {
      return true;
    }
    // Nothing is there, so there is nothing further to follow.
    if (link === undefined) return false;
    if (link === null) {
      at = next;
      continue;
    }
    links += 1;
    // The link's own words decide it: a share or a device is named in full, never relative to here.
    if (links > MAX_LINKS || !staysHere(link)) return true;
    const target = resolve(at, link);
    // The walk goes on from where the link leads, which may hold a link of its own.
    at = parse(target).root;
    rest.unshift(...partsOf(target, at));
  }
  return false;
}

/** Whether `path` is below `folder`, both as they are written. */
function below(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== '' && !/^\.\.([\\/]|$)/.test(inside) && !isAbsolute(inside);
}

/** The deepest part of a path that exists, as the file system resolves it, links followed. */
function resolved(path: string): string {
  let at = path;
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) break;
    at = up;
  }
  return realpathSync(at);
}

/**
 * A journey file: inside the working folder, or not used. A link in the folder that leads out of
 * it is outside, and so is a file that is not there yet in a folder such a link leads to.
 */
export function journeyFile(cwd: string, file: string): Placed {
  const refusal = `${file} is not a file inside the working folder, ${cwd}. A journey file is read and written there and nowhere else.`;
  if (elsewhere(file)) return { ok: false, refusal };
  const path = resolve(cwd, file);
  if (elsewhere(path) || !below(cwd, path)) return { ok: false, refusal };
  // Before anything follows a link: one that names another machine is never followed.
  if (leadsElsewhere(path)) return { ok: false, refusal };
  try {
    const home = realpathSync(cwd);
    const real = resolved(path);
    if (real !== home && !below(home, real)) return { ok: false, refusal };
  } catch {
    return { ok: false, refusal };
  }
  return { ok: true };
}

/**
 * An access log: a file on this machine, wherever a web server keeps it. It may be outside the
 * working folder because nothing of it comes back but counts. Not a file on another machine, and
 * not a thing that is no file: a folder, a device, a pipe.
 */
export function logFile(cwd: string, file: string): Placed {
  const far = `${file} is on another machine, is a device, or could not be looked at. An access log is read from a file on this machine: copy it here first.`;
  if (elsewhere(file)) return { ok: false, refusal: far };
  const path = resolve(cwd, file);
  if (elsewhere(path) || leadsElsewhere(path)) return { ok: false, refusal: far };
  try {
    if (!statSync(path).isFile()) return { ok: false, refusal: `${file} is not a file.` };
  } catch {
    // Not there, or not to be read: the command says which, in its own words.
  }
  return { ok: true };
}
