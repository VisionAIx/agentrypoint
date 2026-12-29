/**
 * The Model Context Protocol over standard input and output, for a server that offers tools and
 * nothing else.
 *
 * The protocol itself is the work of its own TypeScript package. Revision 2026-07-28 opens a
 * connection differently from the 2025 revisions, and a client of one cannot speak to a server of
 * the other. That package answers both from one list of tools, so both kinds of client are served.
 *
 * Nothing but a message may be written to standard output while this runs: a client reads every
 * line of it as one. What the package has to say for itself goes to the error stream.
 */
import { type Readable, Writable } from 'node:stream';
import type { McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { brief } from '../io.ts';

/** What a tool gives back: words for the model, and whether they say that the tool could not do its work. */
export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface ToolCall {
  /** Ends when the client withdraws the request, or the server is closing. */
  signal: AbortSignal;
}

/**
 * What a client may be told about a tool before it decides to call it. Hints, not promises. All four
 * are given for every tool: a hint left out is read as its default, and the default of
 * `destructiveHint` is true.
 */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  /** The shape of the arguments: what a client is shown, and what a call is read against. */
  input: z.ZodType;
  annotations: ToolAnnotations;
  /** `args` has been read against `input` before this is called. */
  call: (args: unknown, call: ToolCall) => Promise<ToolResult>;
}

/**
 * A tool from the shape of its arguments. The server reads a call against that shape before the
 * tool runs, and tells the model what is wrong with it, so `run` is given arguments that fit.
 */
export function define<Schema extends z.ZodType>(spec: {
  name: string;
  title: string;
  description: string;
  input: Schema;
  annotations: ToolAnnotations;
  run: (args: z.output<Schema>, call: ToolCall) => Promise<ToolResult>;
}): Tool {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    input: spec.input,
    annotations: spec.annotations,
    call: (args, call) => spec.run(args as z.output<Schema>, call),
  };
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
  /** What a client shows its model before any tool is called. */
  instructions: string;
}

export interface Wire {
  /** The client's messages, one on each line. */
  input: NodeJS.ReadableStream;
  /** Write one message, as one line. */
  out: (line: string) => void;
  /** Say something that is not a message: a line the client could not be answered for. */
  err: (line: string) => void;
  /** Ends the server, as Ctrl+C does. */
  signal?: AbortSignal;
}

/**
 * Serve the tools until the client closes its end or `signal` ends. A tool that waits does not
 * hold up one that stops it: each call is answered when it finishes.
 */
export async function serve(wire: Wire, info: ServerInfo, tools: readonly Tool[]): Promise<void> {
  const say = (problem: unknown): void => wire.err(`mcp: ${brief(problem)}`);
  // Loaded here and not at the top of the file, so that no other command pays for a package that
  // only this one uses.
  const { McpServer: Server } = await import('@modelcontextprotocol/server');
  const { StdioServerTransport, serveStdio } = await import('@modelcontextprotocol/server/stdio');

  // The package asks for a server once it knows which revision the client speaks, and may ask
  // twice. Each one is built from the same tools, and what they share is held outside them.
  const build = (): McpServer => {
    const server = new Server(
      { name: info.name, title: info.title, version: info.version },
      {
        capabilities: { tools: {} },
        instructions: info.instructions,
        // Left to its default, the package writes to the console, and so to standard output.
        logger: { warn: (...parts: unknown[]) => say(parts.map((part) => brief(part)).join(' ')) },
      },
    );
    for (const tool of tools) {
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: tool.input,
          annotations: { title: tool.title, ...tool.annotations },
        },
        async (args, context) => {
          let result: ToolResult;
          try {
            result = await tool.call(args, { signal: context.mcpReq.signal });
          } catch (error) {
            // A tool that broke is told to the model, which can then do something else. It is not
            // a fault of the protocol.
            result = { text: `${tool.name} could not be run: ${brief(error)}`, isError: true };
          }
          return { content: [{ type: 'text', text: result.text }], isError: result.isError };
        },
      );
    }
    return server;
  };

  // The package writes to a stream. Every other command prints a line at a time through `out`,
  // and so does this one: a message is one line, and never holds a line break of its own.
  const sink = new Writable({
    decodeStrings: false,
    write(chunk: string | Buffer, _encoding, done) {
      for (const line of String(chunk).split('\n')) if (line !== '') wire.out(line);
      done();
    },
  });
  const input = wire.input as Readable;
  const gone = new Promise<void>((done) => {
    if (wire.signal?.aborted || input.readableEnded || input.destroyed) done();
    input.once('end', done);
    input.once('close', done);
    wire.signal?.addEventListener('abort', () => done(), { once: true });
  });
  const serving = serveStdio(build, { transport: new StdioServerTransport(input, sink), onerror: say });
  try {
    await gone;
  } finally {
    // The client has gone, or the command is being stopped: nothing is waited for on its behalf.
    await serving.close();
  }
}
