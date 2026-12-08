/**
 * The interface every model client implements. It lives here, with no implementation, so the
 * harness and the judge can depend on the shape without depending on any provider.
 */

/** A tool the model may call. `parameters` is a JSON Schema object. */
export interface ToolDef {
  name: string;
  description: string;
  parameters: object;
}

export interface ModelMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ModelRequest {
  system: string;
  messages: ModelMessage[];
  tools?: ToolDef[];
  max_tokens?: number;
  /**
   * Ends the call. A client hands it to the request it sends, so a call the caller has given up on
   * stops at once rather than running on, and spending, until it times out.
   */
  signal?: AbortSignal;
}

export interface ModelResponse {
  text: string | null;
  tool_call: { name: string; arguments: Record<string, unknown> } | null;
  usage: { input_tokens: number; output_tokens: number };
  /** The model declined the request. */
  refused: boolean;
}

export interface ModelClient {
  /** `provider/model`. */
  readonly ref: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}
