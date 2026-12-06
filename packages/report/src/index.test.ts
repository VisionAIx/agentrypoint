import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarise } from '@agentrypoint/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fiveRuns, journey, makeRun } from './fixture.ts';
import { renderReport } from './index.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agentrypoint-report-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

describe('renderReport', () => {
  it('contains no script and carries the content security policy', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    // The fixture's fix snippet itself contains "<script" text: it must only appear escaped.
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script');
    expect(html).toContain(
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; media-src data:; style-src &#39;unsafe-inline&#39;; script-src &#39;none&#39;">',
    );
    expect(html).not.toMatch(/<link|@import|url\(|(src|href)="https?:/i);
  });

  it('escapes page, model and journey text', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const run = makeRun({
      agent_claim: { success: true, message: evil },
      cause_reason: evil,
      steps: [
        { ...makeRun().steps[0]!, url: evil, note: evil, target: { ref: 'e', role: 'button', name: evil } },
      ],
      findings: [{ kind: 'instruction_followed', detail: evil }],
      error: evil,
    });
    const html = await renderReport(summarise({ ...journey, name: evil, goal: evil }, [run]), {
      evidenceDir: dir,
    });
    expect(html).not.toContain(evil);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toMatch(/<img src=x/);
  });

  it('shows "4 of 5 passed" with label, model, fidelity and origin beside the agent, and flags a false success', async () => {
    const html = await renderReport(fiveRuns(), { evidenceDir: dir });
    expect(html).toContain('4 of 5 passed');
    expect(html).toContain('Generic agent');
    expect(html).toContain('anthropic/claude-opus-5-5');
    expect(html).toContain('Hosted run, London');
    expect(html).toMatch(/Fidelity<\/dt><dd>Generic agent/);
    expect(html).toContain('False success: the agent said it had succeeded');
    expect(html).toContain('Element not found or not labelled');
    expect(html).toContain('Check before you paste');
    expect(html).not.toMatch(/readiness score/i);
  });

  it('applies brand overrides and ignores an unsafe logo or accent', async () => {
    const html = await renderReport(fiveRuns(), {
      evidenceDir: dir,
      brand: {
        name: 'Acme <Checks>',
        accent: '#ff0066',
        logoSvg: '<svg viewBox="0 0 1 1"><rect id="mine"/></svg>',
      },
    });
    expect(html).toContain('Acme &lt;Checks&gt;');
    expect(html).toContain('--accent:#ff0066');
    // A caller's logo is embedded as an image data address, never inlined.
    expect(html).not.toContain('id="mine"');
    const match = html.match(/<img class="logo" src="data:image\/svg\+xml;base64,([^"]+)"/);
    expect(match).not.toBeNull();
    const decoded = Buffer.from(match?.[1] ?? '', 'base64').toString('utf8');
    expect(decoded).toContain('id="mine"');
    expect(decoded).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(html).not.toContain('AgentryPoint logo');

    const scripty = await renderReport(fiveRuns(), {
      evidenceDir: dir,
      brand: { name: 'X', accent: 'red;}</style><script>', logoSvg: '<svg><script>1</script></svg>' },
    });
    // The script text is only ever inside base64 in an img, so it cannot run.
    expect(scripty).not.toMatch(/<script/i);
    expect(scripty).toContain('data:image/svg+xml;base64,');
    expect(scripty).toContain('--accent:#176B5B');

    for (const logoSvg of ['<div>not an svg</div>', `<svg>${'x'.repeat(200 * 1024)}</svg>`]) {
      const fallback = await renderReport(fiveRuns(), { evidenceDir: dir, brand: { name: 'X', logoSvg } });
      expect(fallback).toContain('AgentryPoint logo');
      expect(fallback).not.toContain('data:image/svg+xml');
    }
  });

  it('embeds screenshots as data addresses and skips missing ones quietly', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'step-1.png'), PNG);
    const base = makeRun();
    const run = makeRun({
      steps: [
        { ...base.steps[0]!, screenshot: 'step-1.png' },
        { ...base.steps[0]!, index: 2, screenshot: 'missing.png' },
        { ...base.steps[0]!, index: 3, screenshot: '../../etc/secret.png' },
      ],
      evidence: { video: null, trace: 't', screenshots: ['step-1.png', 'missing.png'] },
    });
    const html = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(html.match(/<img src="data:image\/png;base64,/g)).toHaveLength(1);
    expect(html).not.toContain('missing.png"');
  });

  it('embeds video only when asked, otherwise names the file', async () => {
    await mkdir(join(dir, 'run-1'), { recursive: true });
    await writeFile(join(dir, 'run-1', 'run.webm'), Buffer.from('webm'));
    const run = makeRun({ evidence: { video: 'run.webm', trace: 't', screenshots: [] } });
    const off = await renderReport(summarise(journey, [run]), { evidenceDir: dir });
    expect(off).not.toContain('<video');
    expect(off).toContain('run.webm');
    const on = await renderReport(summarise(journey, [run]), { evidenceDir: dir, embedVideo: true });
    expect(on).toContain('<video controls src="data:video/webm;base64,');
  });

  it('handles a summary with no runs', async () => {
    const html = await renderReport(summarise(journey, []), { evidenceDir: dir });
    expect(html).toContain('<!doctype html>');
  });
});
