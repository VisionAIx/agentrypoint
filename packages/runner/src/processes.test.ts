/**
 * How a browser's processes are asked about and ended where the system keeps a process group for it
 * (POSIX), through a stand-in for the system: such a group cannot be made on every machine the tests
 * run on.
 */
import { describe, expect, test } from 'vitest';
import { groupAlive, killBrowser, type ProcessSystem } from './processes.ts';

/** A stand-in for the system that records what it is asked, and answers as `answer` says. */
function system(
  platform: NodeJS.Platform,
  answer: (pid: number, signal: NodeJS.Signals | number) => void = () => undefined,
): { system: ProcessSystem; asked: [number, NodeJS.Signals | number][] } {
  const asked: [number, NodeJS.Signals | number][] = [];
  return {
    asked,
    system: {
      platform,
      kill: (pid, signal) => {
        asked.push([pid, signal]);
        answer(pid, signal);
      },
    },
  };
}

const fails = (code: string) => (): never => {
  throw Object.assign(new Error(code), { code });
};

describe('groupAlive', () => {
  test("on POSIX, the browser's whole group is asked, by its id made negative, with signal 0", () => {
    const linux = system('linux');
    expect(groupAlive(4242, linux.system)).toBe(true);
    expect(linux.asked).toEqual([[-4242, 0]]);
  });

  test('a group that no longer exists has gone; one that exists but is not ours has not', () => {
    expect(groupAlive(4242, system('linux', fails('ESRCH')).system)).toBe(false);
    expect(groupAlive(4242, system('darwin', fails('EPERM')).system)).toBe(true);
  });

  test('on Windows there is no group to ask: nothing is asked, and nothing is said to be left', () => {
    const windows = system('win32');
    expect(groupAlive(4242, windows.system)).toBe(false);
    expect(windows.asked).toEqual([]);
  });
});

describe('killBrowser, where the browser has a process group', () => {
  test('the whole group is killed, whether or not the browser itself is still there', () => {
    const linux = system('linux');
    killBrowser(4242, 1500, linux.system);
    expect(linux.asked).toEqual([[-4242, 'SIGKILL']]);
  });

  test('a group that has gone is no error: the browser alone is tried, and that may have gone too', () => {
    const linux = system('linux', fails('ESRCH'));
    expect(() => killBrowser(4242, 1500, linux.system)).not.toThrow();
    expect(linux.asked).toEqual([
      [-4242, 'SIGKILL'],
      [4242, 'SIGKILL'],
    ]);
  });
});
