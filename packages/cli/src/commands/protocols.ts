import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { INTERFACE_FAULT_IDS, type InterfaceFaultId } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { isOnSite, sitePolicy } from '@agentrypoint/harness';
import { checkProtocols, guardedAsk, type ProtocolReport, type RowStatus } from '@agentrypoint/protocols';
import { addressToItsPath, markdownCode } from '@agentrypoint/report';
import { brief, type CliIo, EXIT } from '../io.ts';
import { commandName, lineWidth, type Paint, painter, printable, wrap } from '../terminal.ts';

export interface ProtocolsFlags {
  product?: string;
  agentProfile?: string;
  allowLocalhost?: boolean;
  demo?: boolean;
  fault?: string;
  json?: boolean;
  out?: string;
}

/** The demo store's product that every one of its interfaces gives. */
const DEMO_PRODUCT = 'blue-cotton-t-shirt';
/**
 * What the demo store's catalogue is told the caller's profile is. The demo store asks for an
 * address and never reads it, and this one leads nowhere: its name is reserved for that.
 */
const DEMO_AGENT_PROFILE = 'https://agentrypoint-demo.invalid/.well-known/ucp';

/** The word a row starts with, for each thing a row can say. */
export const STATUS_WORDS: Record<RowStatus, string> = {
  ok: 'ok',
  problem: 'problem',
  absent: 'not offered',
  unknown: 'not known',
  skipped: 'not checked',
};
const WIDEST = Math.max(...Object.values(STATUS_WORDS).map((word) => word.length));

/** An address a person typed, or the sentence that says what is wrong with it. `what` starts that sentence. */
function addressOf(text: string, what: string, base?: URL): URL | string {
  const written = base || /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(written, base);
  } catch {
    return `"${printable(text)}" is not an address.`;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return `${what} must be an https address.`;
  // Said without the address: what it holds is not printed.
  if (url.username || url.password)
    return `${what}'s address holds a name or a password. Give it without them.`;
  url.hash = '';
  return url;
}

/**
 * JSON in which nothing can act on a terminal. A store's words are kept whole, and a character that
 * would move the cursor or reorder what is shown is written as its escape, which reads back as itself.
 */
function safeJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /(?!\n)[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** What the check came to, in a sentence or two: the last thing printed, and the last line of the Markdown. */
function verdictOf(report: ProtocolReport, problems: number): string {
  if (!report.reached) {
    return 'The site could not be read, so nothing was checked. This is not a result about the store.';
  }
  const found =
    problems > 0
      ? `${problems} ${problems === 1 ? 'problem' : 'problems'} found.`
      : 'Nothing wrong was found in what the store serves.';
  return `${found} ${report.requests} ${report.requests === 1 ? 'request was' : 'requests were'} sent, each under this tool's own name, and no browser was used.`;
}

/** The most of a store's own words that one line of the Markdown holds. A job's page has a size limit. */
const LONGEST_IN_MARKDOWN = 600;

/**
 * The result as Markdown, for a page that shows it, such as a job's page in a build system. The
 * words of a row can be the store's own, so each is written as code, on one line: nothing in it is
 * read as a link, a mention, a heading or a tag. Only this file's own words are outside code.
 */
export function protocolsMarkdown(report: ProtocolReport, verdict: string): string {
  const words = (value: string): string => {
    // As on a terminal: no escape sequence, no control character, no mark that turns the text round.
    const plain = printable(value);
    return markdownCode(
      plain.length > LONGEST_IN_MARKDOWN ? `${plain.slice(0, LONGEST_IN_MARKDOWN - 1)}…` : plain,
    );
  };
  // The file is for a page that more people can read than the address was given to, so an address
  // is said as far as its path: what follows a `?` can be a key. The JSON holds the result in full.
  const lines = [`## Protocol check: ${words(addressToItsPath(report.site))}`, ''];
  if (report.product) lines.push(`Product page: ${words(addressToItsPath(report.product))}`, '');
  for (const row of report.reached ? report.rows : report.rows.slice(0, 1)) {
    lines.push(`- **${STATUS_WORDS[row.status]}** ${row.title}: ${words(row.summary)}`);
    for (const detail of row.details) lines.push(`  - ${words(detail)}`);
  }
  lines.push('', verdict, '');
  return lines.join('\n');
}

function reportLines(io: CliIo, paint: Paint, report: ProtocolReport): string[] {
  const indent = ' '.repeat(2 + WIDEST + 2);
  const width = lineWidth(io) - indent.length;
  const colour: Record<RowStatus, (text: string) => string> = {
    ok: paint.good,
    problem: paint.bad,
    absent: paint.dim,
    unknown: paint.warn,
    skipped: paint.dim,
  };
  const lines = [paint.bold('AgentryPoint protocols'), '', `Site     ${printable(report.site)}`];
  if (report.product) lines.push(`Product  ${printable(report.product)}`);
  lines.push('');
  // When the site was not read, the other rows only say so. One line under them says it once.
  for (const row of report.reached ? report.rows : report.rows.slice(0, 1)) {
    const word = STATUS_WORDS[row.status];
    lines.push(`  ${colour[row.status](word)}${' '.repeat(WIDEST - word.length)}  ${paint.bold(row.title)}`);
    // The words of a row can be the store's own, so they are printed as text and nothing else.
    for (const line of wrap(printable(row.summary), width)) lines.push(`${indent}${line}`);
    for (const detail of row.details) {
      wrap(printable(detail), width - 2).forEach((line, index) => {
        lines.push(`${indent}${index === 0 ? '- ' : '  '}${paint.dim(line)}`);
      });
    }
  }
  return lines;
}

/**
 * `agentrypoint protocols <site>`: what a store offers an AI assistant that does not open its pages
 * in a browser. It reads robots.txt, the product's data and the commerce protocols the store serves,
 * with plain requests sent under this tool's own name. It starts no browser and asks no model.
 */
export async function protocolsCommand(
  io: CliIo,
  site: string | undefined,
  flags: ProtocolsFlags,
): Promise<number> {
  const usage = (message: string): number => {
    io.err(message);
    return EXIT.USAGE;
  };
  const demo = flags.demo === true;
  if (demo && site !== undefined) {
    return usage('--demo checks the built-in demo store. Leave the site out, or leave --demo out.');
  }
  if (!demo && site === undefined) {
    return usage('Give the address of a site, or use --demo to check the built-in demo store.');
  }
  if (demo && flags.product !== undefined) {
    return usage('--demo reads a product page of its own. Leave --product out.');
  }
  if (!demo && flags.fault !== undefined) return usage('--fault only applies to --demo.');
  const fault = flags.fault ?? 'none';
  if (fault !== 'none' && !(INTERFACE_FAULT_IDS as readonly string[]).includes(fault)) {
    return usage(
      `"${printable(fault)}" is not a fault this check can meet: it opens no page in a browser. The faults are: ${['none', ...INTERFACE_FAULT_IDS].join(', ')}.`,
    );
  }

  let given: URL | null = null;
  let product: URL | null = null;
  if (site !== undefined) {
    const read = addressOf(site, 'The site');
    if (typeof read === 'string') return usage(read);
    given = read;
    if (flags.product !== undefined) {
      const page = addressOf(flags.product, 'The product page', given);
      if (typeof page === 'string') return usage(page);
      if (!isOnSite(sitePolicy({ site: given.href, allow_domains: [] }), page)) {
        return usage('The product page is not on the site.');
      }
      product = page;
    }
  }
  let agentProfile = flags.agentProfile;
  if (agentProfile !== undefined) {
    const profile = addressOf(agentProfile, '--agent-profile');
    if (typeof profile === 'string' || profile.protocol !== 'https:') {
      return usage('--agent-profile must be an https address: where your own UCP profile is served.');
    }
    agentProfile = profile.href;
  }

  const paint = painter(io);
  const text = flags.json !== true;
  let store: DemoStoreServer | null = null;
  let placeholder = false;
  try {
    if (demo) {
      store = await serveDemoStore({
        port: 0,
        ...(fault === 'none' ? {} : { interfaceFault: fault as InterfaceFaultId }),
      });
      given = new URL(`${store.url}/`);
      product = new URL(`${store.url}/f/${fault}/products/${DEMO_PRODUCT}`);
      if (agentProfile === undefined) {
        agentProfile = DEMO_AGENT_PROFILE;
        placeholder = true;
      }
      if (text) {
        const shop = fault === 'none' ? '' : ' with the shop whose interfaces disagree';
        io.out(`Demo store started on ${store.url}${shop}. It stops when this command ends.`);
        io.out('');
      }
    }
    const { ask, sent } = guardedAsk({
      allowLocalhost: demo || flags.allowLocalhost === true,
      ...(io.signal ? { signal: io.signal } : {}),
    });
    const report = await checkProtocols({
      site: (given as URL).href,
      ...(product ? { product: product.href } : {}),
      ...(agentProfile !== undefined ? { agentProfile } : {}),
      ask,
      sent,
    });
    const problems = report.rows.filter((row) => row.status === 'problem').length;
    const failed = !report.reached || problems > 0;
    const verdict = verdictOf(report, problems);

    if (!text) {
      io.out(safeJson({ ...report, problems }));
    } else {
      for (const line of reportLines(io, paint, report)) io.out(line);
      io.out('');
      if (placeholder && report.reached) {
        io.out(
          'The demo store does not read the profile of who calls its catalogue, so a placeholder address was given.',
        );
        io.out('');
      }
      for (const line of wrap(verdict, lineWidth(io))) io.out(line);
      if (
        !report.reached &&
        !flags.allowLocalhost &&
        /^(localhost|.*\.localhost|127(\.\d+){3}|\[::1\])$/.test((given as URL).hostname)
      ) {
        io.out('A site on this machine is read only with --allow-localhost.');
      }
      if (!failed) {
        io.out(`Whether an agent can complete a purchase there is another test: ${commandName(io)} run`);
      }
    }

    if (flags.out !== undefined) {
      const folder = resolve(io.cwd, flags.out);
      try {
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, 'protocols.json'), `${safeJson({ ...report, problems })}\n`, 'utf8');
        await writeFile(join(folder, 'protocols.md'), protocolsMarkdown(report, verdict), 'utf8');
      } catch (error) {
        io.err(`The result could not be written to ${printable(flags.out)}: ${brief(error)}`);
        return EXIT.FAILED;
      }
      if (text) io.out(`Written to ${printable(flags.out)}: protocols.md and protocols.json`);
    }
    return failed ? EXIT.FAILED : EXIT.OK;
  } catch (error) {
    io.err(`The check could not be made: ${brief(error)}`);
    return EXIT.FAILED;
  } finally {
    await store?.close();
  }
}
