/**
 * Tests of what the command prints to a terminal: when it uses colour, what it will not print, and
 * the lines for a step, a run and the ending. No browser is started here.
 */
import type { RunResult, StepRecord } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import type { CliIo } from './io.ts';
import { placeOf, runLine, stepLines, stepWords } from './live.ts';
import { openerEnv, openerFolder, openerFor } from './open.ts';
import {
  clip,
  commandName,
  hintLines,
  lineWidth,
  painter,
  printable,
  wantsColour,
  wrap,
} from './terminal.ts';
import { stoppedLines } from './verdict.ts';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);

function io(over: Partial<CliIo> = {}): CliIo {
  return { cwd: '.', env: {}, out: () => {}, err: () => {}, loadEnvFile: () => {}, ...over };
}

const plain = painter(io());

function step(over: Partial<StepRecord> = {}): StepRecord {
  return {
    index: 1,
    at: '2026-12-06T10:00:00Z',
    url: 'https://shop.example/products/shirt?ref=home',
    action: { type: 'click', ref: 'e1' },
    target: { ref: 'e1', role: 'button', name: 'Add to basket' },
    outcome: 'ok',
    ms: 412,
    tokens_in: 0,
    tokens_out: 0,
    ...over,
  };
}

function run(over: Partial<RunResult> = {}): RunResult {
  return {
    run_id: 'run-1',
    journey: 'Buy a shirt',
    site: 'https://shop.example',
    agent: {
      profile: 'generic',
      label: 'Generic agent',
      harness: 'playwright',
      model: 'custom/alpha',
      fidelity: 'generic',
    },
    origin: 'local',
    status: 'failed',
    ended_by: 'gave_up',
    agent_claim: null,
    false_success: false,
    checks: [],
    cause: 'login_wall',
    cause_reason: 'The agent was asked to sign in.',
    fix: {
      cause: 'login_wall',
      title: 'Offer guest checkout',
      summary: 'Let shoppers reach the payment step without an account.',
      platform: 'generic',
      snippet: null,
      flags: [],
    },
    effort: { steps: 2, seconds: 3.1, tokens: 0 },
    findings: [],
    steps: [step(), step({ index: 2, outcome: 'failed', url: 'https://shop.example/account/login?next=1' })],
    evidence: { video: null, trace: 'trace.json', screenshots: [] },
    started_at: '2026-12-06T10:00:00Z',
    finished_at: '2026-12-06T10:00:03Z',
    engine_version: '0.1.0',
    ...over,
  };
}

describe('colour', () => {
  test('is used only in a terminal, and not when NO_COLOR, CI or a dumb terminal says otherwise', () => {
    expect(wantsColour(io({ isTerminal: true }))).toBe(true);
    expect(wantsColour(io())).toBe(false);
    expect(wantsColour(io({ isTerminal: false }))).toBe(false);
    expect(wantsColour(io({ isTerminal: true, env: { NO_COLOR: '1' } }))).toBe(false);
    // An empty NO_COLOR is not set, as the convention has it.
    expect(wantsColour(io({ isTerminal: true, env: { NO_COLOR: '' } }))).toBe(true);
    expect(wantsColour(io({ isTerminal: true, env: { CI: 'true' } }))).toBe(false);
    expect(wantsColour(io({ isTerminal: true, env: { CI: 'false' } }))).toBe(true);
    expect(wantsColour(io({ isTerminal: true, env: { TERM: 'dumb' } }))).toBe(false);
  });

  test('paints with the standard sequences, and leaves text alone without colour', () => {
    const paint = painter(io({ isTerminal: true }));
    expect(paint.colour).toBe(true);
    expect(paint.good('ok')).toBe(`${ESC}[32mok${ESC}[39m`);
    expect(paint.bad('failed')).toBe(`${ESC}[31mfailed${ESC}[39m`);
    expect(paint.bold('Results')).toBe(`${ESC}[1mResults${ESC}[22m`);
    // Nothing is painted that has nothing to show.
    expect(paint.dim('')).toBe('');
    expect(paint.dim('   ')).toBe('   ');
    for (const name of ['bold', 'dim', 'good', 'bad', 'warn', 'place'] as const) {
      expect(plain[name]('text')).toBe('text');
    }
  });

  test('wraps to the width of the terminal, and to a fixed width where there is none', () => {
    expect(lineWidth(io())).toBe(100);
    // A pipe has no width, whatever a variable says.
    expect(lineWidth(io({ columns: 40 }))).toBe(100);
    expect(lineWidth(io({ isTerminal: true, columns: 80 }))).toBe(79);
    expect(lineWidth(io({ isTerminal: true, columns: 20 }))).toBe(60);
    expect(lineWidth(io({ isTerminal: true, columns: 400 }))).toBe(110);
    expect(lineWidth(io({ isTerminal: true }))).toBe(100);
  });
});

describe('text from a page', () => {
  test('loses every escape sequence whole, and every other control character', () => {
    const cases: [string, string][] = [
      [`Buy ${ESC}[31mnow${ESC}[0m`, 'Buy now'],
      [`${ESC}[2J${ESC}[HCleared`, 'Cleared'],
      // A sequence that sets the window's title, ended by a bell or by a string terminator.
      [`a${ESC}]0;pwned${BEL}b`, 'ab'],
      [`a${ESC}]8;;https://evil.example${ESC}\\link${ESC}]8;;${ESC}\\b`, 'alinkb'],
      // The one-character forms of the same, and a sequence that was never finished.
      [`a${String.fromCharCode(0x9b)}31mb`, 'ab'],
      [`a${String.fromCharCode(0x9d)}0;x${String.fromCharCode(0x9c)}b`, 'a 0;x b'],
      [`end${ESC}`, 'end'],
      [`end${ESC}[`, 'end'],
      [`end${ESC}]0;never finished`, 'end'],
      // Line breaks, tabs, a backspace, a carriage return that would overwrite the line, a NUL, a DEL.
      ['one\ntwo\r\nthree\tfour', 'one two three four'],
      [`over${String.fromCharCode(8)}write\rnew`, 'over write new'],
      [`nul${String.fromCharCode(0)}del${String.fromCharCode(127)}`, 'nul del'],
      // Marks that turn the text round, and separators that end a line.
      [
        `a${String.fromCharCode(0x202e)}b${String.fromCharCode(0x2066)}c${String.fromCharCode(0x2028)}d`,
        'a b c d',
      ],
      ['  spaced    out  ', 'spaced out'],
      ['Größe "M" 寸法 🧥', 'Größe "M" 寸法 🧥'],
    ];
    for (const [given, wanted] of cases) expect(printable(given), JSON.stringify(given)).toBe(wanted);
    expect(printable(undefined)).toBe('');
    expect(printable(12)).toBe('12');
  });

  test('is made safe in a step, a run and the ending, wherever it came from', () => {
    const evil = `${ESC}[2J${ESC}]0;pwned${BEL}Sign${ESC}[31m in\nnow`;
    const record = step({
      target: { ref: 'e1', role: 'button', name: evil },
      note: `Covered by "${evil}".`,
      outcome: 'failed',
    });
    const printed = [
      ...stepLines(record, plain, 100),
      ...stepLines(step({ action: { type: 'type', ref: 'e1', text: evil }, target: undefined }), plain, 100),
      ...stepLines(step({ action: { type: 'goto', url: `https://x.example/${evil}` } }), plain, 100),
      ...stepLines(step({ action: { type: 'give_up', reason: evil } }), plain, 100),
      ...stepLines(step({ action: { type: 'finish', success: true, message: evil } }), plain, 100),
      runLine(run({ status: 'error', error: evil }), 1, 1, plain),
      ...stoppedLines(
        run({
          cause_reason: evil,
          steps: [record],
          fix: { ...(run().fix as NonNullable<RunResult['fix']>), title: evil, summary: evil },
        }),
        plain,
        100,
        { indent: '  ', cause: true },
      ),
      placeOf(evil, 'https://shop.example'),
    ].join('\n');
    expect(printed).not.toContain(ESC);
    expect(printed).not.toContain(BEL);
    expect(printed).not.toContain('pwned');
    // In an address the same characters arrive encoded, which a terminal shows as plain text.
    const place = placeOf(`https://other.example/${evil}`, 'https://shop.example');
    expect(place).not.toContain(ESC);
    expect(place).not.toContain(BEL);
    expect(place).toContain('other.example/%1B[2J');
    expect(printed).toContain('"Sign in now" (button)');
    expect(printed).toContain('Covered by "Sign in now".');
  });
});

describe('the lines of a run', () => {
  test('a step says the action, the control as the agent was shown it, the outcome and the time', () => {
    const words = (over: Partial<StepRecord>): string => {
      const { verb, what } = stepWords(step(over));
      return `${verb} ${what}`.trim();
    };
    expect(words({})).toBe('click "Add to basket" (button)');
    expect(words({ target: { ref: 'e1', role: 'button', name: '' } })).toBe('click an unnamed button');
    expect(words({ action: { type: 'click', ref: '' }, target: undefined })).toBe(
      'click an element that was not found',
    );
    expect(
      words({
        action: { type: 'type', ref: 'e2', text: 'TE5 7ER' },
        target: { ref: 'e2', role: 'textbox', name: 'Postcode' },
      }),
    ).toBe('type "TE5 7ER" in "Postcode" (textbox)');
    expect(
      words({
        action: { type: 'type', ref: 'e2', text: 'shirt', submit: true },
        target: { ref: 'e2', role: 'searchbox', name: 'Search' },
      }),
    ).toBe('type "shirt" in "Search" (searchbox), then submit');
    // Text the record left out is said to be hidden, and is not shown as if it had been typed.
    expect(
      words({
        action: { type: 'type', ref: 'e4', text: '(hidden)' },
        target: { ref: 'e4', role: 'textbox', name: 'Password' },
      }),
    ).toBe('type hidden text in "Password" (textbox)');
    expect(words({ action: { type: 'type', ref: '', text: '(hidden)' }, target: undefined })).toBe(
      'type hidden text in a field that was not found',
    );
    expect(
      words({
        action: { type: 'select', ref: 'e3', value: 'M' },
        target: { ref: 'e3', role: 'combobox', name: 'Size' },
      }),
    ).toBe('select "M" in "Size" (combobox)');
    expect(words({ action: { type: 'scroll', direction: 'down' }, target: undefined })).toBe('scroll down');
    expect(words({ action: { type: 'goto', url: 'https://shop.example/cart' }, target: undefined })).toBe(
      'go to https://shop.example/cart',
    );
    expect(words({ action: { type: 'back' }, target: undefined })).toBe('back');
    expect(words({ action: { type: 'wait', seconds: 2 }, target: undefined })).toBe('wait 2 s');
    expect(words({ action: { type: 'finish', success: true, message: 'Done.' }, target: undefined })).toBe(
      'finish success: Done.',
    );
    expect(words({ action: { type: 'give_up', reason: 'No size M.' }, target: undefined })).toBe(
      'give up No size M.',
    );

    expect(stepLines(step(), plain, 100)).toEqual([
      `    1  click   ${'"Add to basket" (button)'.padEnd(54)}  ok       412 ms`,
    ]);
    expect(stepLines(step({ index: 12, ms: 2349, outcome: 'blocked' }), plain, 100)).toEqual([
      `   12  click   ${'"Add to basket" (button)'.padEnd(54)}  blocked   2.3 s`,
    ]);
    // A long name is cut, with dots to say so, and the columns after it stay where they are.
    const long = step({
      target: { ref: 'e1', role: 'link', name: 'A very long product name that goes on and on and on' },
    });
    const [line = ''] = stepLines(long, plain, 100);
    expect(line).toHaveLength(86);
    expect(line).toContain('"A very long product name that goes on..." (link)');
    // In a narrow terminal the control's column is narrower, and the line still fits.
    const [narrow = ''] = stepLines(step(), plain, 70);
    expect(narrow).toHaveLength(69);
    // A note the harness left is under the step, wrapped.
    expect(stepLines(step({ note: 'one two three' }), plain, 100)[1]).toBe(`${' '.repeat(15)}one two three`);
  });

  test('the page a step was on is its path on the tested site, with the host when it is another one', () => {
    expect(placeOf('https://shop.example/products/shirt?ref=home#top', 'https://shop.example/')).toBe(
      '/products/shirt',
    );
    expect(placeOf('https://pay.example/checkout?id=1', 'https://shop.example/')).toBe(
      'pay.example/checkout',
    );
    expect(placeOf('about:blank', 'https://shop.example/')).toBe('blank');
    expect(placeOf('not an address', 'https://shop.example/')).toBe('not an address');
  });

  test('a run says how it ended, whose it was, its effort and its cause', () => {
    expect(runLine(run(), 2, 5, plain)).toBe(
      '  run 2 of 5  failed  generic (custom/alpha)  2 steps, 3.1 s  Login wall before checkout',
    );
    expect(
      runLine(run({ status: 'passed', effort: { steps: 1, seconds: 0.4, tokens: 0 } }), 1, 1, plain),
    ).toBe('  run 1 of 1  passed  generic (custom/alpha)  1 step, 0.4 s');
    expect(runLine(run({ false_success: true }), 1, 1, plain)).toContain('(the agent claimed success)');
    expect(runLine(run({ status: 'error', error: 'The model could not be reached.' }), 1, 1, plain)).toBe(
      '  run 1 of 1  error   generic (custom/alpha)  The model could not be reached.',
    );
  });

  test('the ending says where a failed run stopped, on which page, why, and what to change', () => {
    expect(stoppedLines(run(), plain, 100, { indent: '  ', cause: true })).toEqual([
      '  Stopped at: step 2, click "Add to basket" (button): failed',
      // The address without its query string: the report has it in full.
      '  Page:       https://shop.example/account/login',
      '  Cause:      Login wall before checkout',
      '  Why:        The agent was asked to sign in.',
      '  Fix:        Offer guest checkout.',
      '              Let shoppers reach the payment step without an account.',
    ]);
    // Where the cause has just been printed it is not said again, and a run with no fix of its own
    // is given the usual fix for its cause.
    expect(stoppedLines(run({ fix: null, steps: [] }), plain, 100, { indent: '', cause: false })).toEqual([
      'Stopped at: before the first step',
      'Why:        The agent was asked to sign in.',
      expect.stringMatching(/^Typical fix: .+\.$/),
    ]);
  });
});

describe('small things', () => {
  test('clip and wrap count characters, and wrap breaks a word only when it is longer than a line', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('exactly ten', 11)).toBe('exactly ten');
    expect(clip('a longer piece of text', 12)).toBe('a longer...');
    expect(clip('🧥🧥🧥🧥🧥🧥', 5)).toBe('🧥🧥...');
    expect(wrap('one two three four five six', 20)).toEqual(['one two three four', 'five six']);
    expect(wrap(`see ${'x'.repeat(45)} end`, 20)).toEqual([
      'see',
      'x'.repeat(20),
      'x'.repeat(20),
      'xxxxx end',
    ]);
    expect(wrap('', 20)).toEqual([]);
  });

  test('a suggested command is one that can be typed: "npx agentrypoint" when npx is how it was run', () => {
    expect(commandName(io())).toBe('agentrypoint');
    const npx = { npm_command: 'exec', npm_config_user_agent: 'npm/11.6.2 node/v24.11.0 win32 x64' };
    expect(commandName(io({ env: npx }))).toBe('npx agentrypoint');
    expect(commandName(io({ env: { ...npx, npm_command: 'run-script' } }))).toBe('agentrypoint');
    expect(commandName(io({ env: { ...npx, npm_config_user_agent: 'pnpm/10.29.3 npm/? node/v24' } }))).toBe(
      'agentrypoint',
    );
    // In a copy of the repository: the workspace's script, or the source file given to Node.
    const pnpm = {
      npm_lifecycle_event: 'agentrypoint',
      npm_config_user_agent: 'pnpm/10.29.3 npm/? node/v24',
    };
    expect(commandName(io({ env: pnpm }))).toBe('pnpm agentrypoint');
    expect(commandName(io({ env: { ...pnpm, npm_lifecycle_event: 'test' } }))).toBe('agentrypoint');
    expect(commandName(io({ command: 'node packages/cli/src/bin.ts' }))).toBe('node packages/cli/src/bin.ts');
    expect(commandName(io({ env: npx, command: 'node packages/cli/src/bin.ts' }))).toBe('npx agentrypoint');
    expect(
      hintLines(io({ env: npx }), plain, [
        ['demo', 'a tour'],
        ['doctor --help', 'more'],
      ]),
    ).toEqual(['  npx agentrypoint demo            a tour', '  npx agentrypoint doctor --help   more']);
    // Where a line would not hold a command and its words, the words go under each command.
    const long: [string, string][] = [
      ['init --site https://your-store.example', 'write journey.yaml'],
      ['doctor', 'check Chromium and the model key'],
    ];
    expect(hintLines(io({ command: 'node packages/cli/src/bin.ts' }), plain, long)).toEqual([
      '  node packages/cli/src/bin.ts init --site https://your-store.example',
      '      write journey.yaml',
      '  node packages/cli/src/bin.ts doctor',
      '      check Chromium and the model key',
    ]);
    expect(
      hintLines(io({ command: 'node packages/cli/src/bin.ts', isTerminal: true, columns: 111 }), plain, long),
    ).toEqual([
      '  node packages/cli/src/bin.ts init --site https://your-store.example   write journey.yaml',
      '  node packages/cli/src/bin.ts doctor                                   check Chromium and the model key',
    ]);
  });

  test('a report is opened by the program this machine uses, with the path as one argument', () => {
    const path = 'C:\\checks\\a & b\\report.html';
    expect(openerFor('win32', path, { SystemRoot: 'C:\\Windows' })).toEqual({
      command: 'C:\\Windows\\explorer.exe',
      args: [path],
    });
    expect(openerFor('darwin', '/tmp/a b/report.html')).toEqual({
      command: '/usr/bin/open',
      args: ['/tmp/a b/report.html'],
    });
    expect(openerFor('linux', '/tmp/report.html')).toEqual({
      command: 'xdg-open',
      args: ['/tmp/report.html'],
    });
  });

  test('on Windows the program is named in full, so one of the same name in the folder is not run', () => {
    // Windows looks in the folder a command was started from before it looks along PATH.
    for (const env of [{ SystemRoot: 'D:\\WINNT' }, { windir: 'D:\\WINNT' }]) {
      expect(openerFor('win32', 'report.html', env).command).toBe('D:\\WINNT\\explorer.exe');
    }
    expect(openerFor('win32', 'report.html', {}).command).toBe('C:\\Windows\\explorer.exe');
    expect(openerFolder('win32', { SystemRoot: 'D:\\WINNT' })).toBe('D:\\WINNT');
    expect(openerFolder('linux', {})).toBe('/');
    expect(openerFolder('darwin', {})).toBe('/');
  });

  test('the program that opens a report is given no key, no token and none of the command’s settings', () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/home/someone',
      DISPLAY: ':0',
      ANTHROPIC_API_KEY: 'sk-ant-not-a-real-key',
      OPENAI_API_KEY: 'sk-not-a-real-key',
      GITHUB_TOKEN: 'ghp_not-a-real-token',
      DB_PASSWORD: 'not-a-real-password',
      AWS_SECRET_ACCESS_KEY: 'not-a-real-secret',
      AGENTRYPOINT_MODEL: 'anthropic/some-model',
      agentrypoint_base_url: 'https://proxy.example/v1',
    };
    expect(openerEnv(env)).toEqual({ PATH: '/usr/bin', HOME: '/home/someone', DISPLAY: ':0' });
  });
});
