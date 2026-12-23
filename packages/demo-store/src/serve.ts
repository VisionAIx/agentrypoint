/**
 * A small Node `http` wrapper around the demo store, for local use and for tests.
 * The store itself (`createDemoStore`) is a web-standard handler and uses no Node API.
 *
 *   node src/serve.ts            # listens on http://127.0.0.1:4150
 *   PORT=4160 node src/serve.ts
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDemoStore, type DemoStoreOptions } from './store.ts';

/** One request the server received, kept so a test can prove what did and did not arrive. */
export interface DemoRequest {
  method: string;
  /** Path and query string. */
  path: string;
  /** The request body as text. Empty for requests without one. */
  body: string;
  userAgent: string;
}

export interface DemoStoreServer {
  /** `http://127.0.0.1:<port>`, with no trailing slash. */
  url: string;
  port: number;
  /** Every request received so far, in order. */
  requests: DemoRequest[];
  close(): Promise<void>;
}

export interface ServeOptions extends DemoStoreOptions {
  /** 0, the default, lets the operating system choose a free port. */
  port?: number;
  host?: string;
}

const MAX_BODY_BYTES = 64 * 1024;

async function readBody(message: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

export async function serveDemoStore(options: ServeOptions = {}): Promise<DemoStoreServer> {
  const host = options.host ?? '127.0.0.1';
  const store = createDemoStore(options);
  const requests: DemoRequest[] = [];

  const server = createServer(async (message, reply) => {
    try {
      const method = message.method ?? 'GET';
      const path = message.url ?? '/';
      const body = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readBody(message);
      requests.push({
        method,
        path,
        body: body.toString('utf8'),
        userAgent: message.headers['user-agent'] ?? '',
      });

      const headers = new Headers();
      for (const [name, value] of Object.entries(message.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      const request = new Request(`http://${message.headers.host ?? host}${path}`, {
        method,
        headers,
        body: body.length > 0 ? new Uint8Array(body) : undefined,
      });
      const response = await store.fetch(request);

      const setCookies = response.headers.getSetCookie();
      response.headers.forEach((value, name) => {
        if (name !== 'set-cookie') reply.setHeader(name, value);
      });
      if (setCookies.length > 0) reply.setHeader('set-cookie', setCookies);
      reply.statusCode = response.status;
      reply.end(method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
    } catch {
      reply.statusCode = 400;
      reply.end('Bad request');
    }
  });

  await listen(server, options.port ?? 0, host);
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://${host}:${port}`,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Browsers keep connections open; without this `close` would wait for them to time out.
        server.closeAllConnections();
      }),
  };
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? '4150');
  const running = await serveDemoStore({ port });
  console.log(`AgentryPoint demo store: ${running.url}/`);
}
