export interface UniversalAudio {
  data: string;
  format: string;
}

export interface UniversalToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface UniversalToolCallDelta {
  index?: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface UniversalMessage {
  role: string;
  content: string;
  audio?: UniversalAudio;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: UniversalToolCall[];
}

export interface UniversalTool {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

export interface UniversalRequest {
  model: string;
  messages: UniversalMessage[];
  system?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stream?: boolean;
  stop?: string[];
  tools?: UniversalTool[];
  toolChoice?: unknown;
}

export interface UniversalUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface UniversalResponse {
  id: string;
  model: string;
  content: string;
  role: string;
  stopReason?: string;
  usage?: UniversalUsage;
  toolCalls?: UniversalToolCall[];
}

export interface UniversalStreamChunk {
  id?: string;
  model?: string;
  delta: string;
  role?: string;
  stopReason?: string | null;
  isFirst?: boolean;
  isLast?: boolean;
  toolCalls?: UniversalToolCallDelta[];
  completedToolCalls?: UniversalToolCall[];
}

export interface FormatHandler {
  name: string;
  parseRequest(body: Uint8Array): UniversalRequest;
  buildRequest(req: UniversalRequest): Uint8Array;
  parseResponse(body: Uint8Array): UniversalResponse;
  buildResponse(resp: UniversalResponse): Uint8Array;
  getApiPath(action: string): string;
  getClientAction(apiPath: string): string;
}

export interface StreamHandler {
  name: string;
  parseStreamChunk(chunk: Uint8Array): UniversalStreamChunk;
  buildStreamChunk(chunk: UniversalStreamChunk): Uint8Array | null;
  buildStartEvent(model: string, id: string): Uint8Array[];
  buildEndEvent(): Uint8Array[];
}

export interface FormatInfo {
  handler: FormatHandler;
  stream: StreamHandler;
}
