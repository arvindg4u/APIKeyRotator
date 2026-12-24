import type {
  FormatHandler,
  StreamHandler,
  UniversalAudio,
  UniversalMessage,
  UniversalRequest,
  UniversalResponse,
  UniversalStreamChunk,
  UniversalTool,
  UniversalToolCall,
} from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function parseContent(raw: unknown): { text: string; audio?: UniversalAudio } {
  if (raw === null || raw === undefined) return { text: '' };
  if (typeof raw === 'string') return { text: raw };
  if (!Array.isArray(raw)) throw new Error('message content must be a string or content-part array');
  let text = '';
  let audio: UniversalAudio | undefined;
  for (const part of raw as Array<Record<string, unknown>>) {
    if (part.type === 'text') text += String(part.text ?? '');
    else if (part.type === 'input_audio' && !audio) {
      const input = part.input_audio as { data?: string; format?: string } | undefined;
      if (input) audio = { data: String(input.data ?? ''), format: String(input.format ?? '') };
    }
  }
  return { text, audio };
}

function buildContent(text: string, audio?: UniversalAudio): string | Array<Record<string, unknown>> {
  if (!audio) return text;
  const parts: Array<Record<string, unknown>> = [];
  if (text) parts.push({ type: 'text', text });
  parts.push({ type: 'input_audio', input_audio: { data: audio.data, format: audio.format } });
  return parts;
}

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    return { value: parsed };
  } catch {
    return { raw };
  }
}

function parseOpenAITools(raw: unknown): UniversalTool[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tools: UniversalTool[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const fn = (item as Record<string, unknown>).function as Record<string, unknown> | undefined;
    if (!fn || typeof fn.name !== 'string' || !fn.name) continue;
    const parameters =
      fn.parameters && typeof fn.parameters === 'object' && !Array.isArray(fn.parameters)
        ? (fn.parameters as Record<string, unknown>)
        : undefined;
    tools.push({
      name: fn.name,
      description: typeof fn.description === 'string' ? fn.description : undefined,
      parameters,
    });
  }
  return tools.length > 0 ? tools : undefined;
}

export const openaiHandler: FormatHandler = {
  name: 'openai',
  parseRequest(body) {
    const req = JSON.parse(decoder.decode(body)) as {
      model?: string;
      messages?: Array<{
        role?: string;
        content?: unknown;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: unknown };
        }>;
        tool_call_id?: string;
        name?: string;
      }>;
      max_tokens?: number;
      max_completion_tokens?: number;
      temperature?: number;
      top_p?: number;
      stream?: boolean;
      stop?: string[];
      tools?: unknown;
      tool_choice?: unknown;
    };
    const universal: UniversalRequest = {
      model: String(req.model ?? ''),
      messages: [],
      stream: Boolean(req.stream),
      stop: req.stop,
      temperature: req.temperature,
      topP: req.top_p,
      tools: parseOpenAITools(req.tools),
      toolChoice: req.tool_choice,
    };
    if (req.max_tokens !== undefined) universal.maxTokens = req.max_tokens;
    else if (req.max_completion_tokens !== undefined) universal.maxTokens = req.max_completion_tokens;
    for (const msg of req.messages ?? []) {
      const parsed = parseContent(msg.content);
      if (msg.role === 'system') {
        universal.system = parsed.text;
        continue;
      }
      if (msg.role === 'tool') {
        universal.messages.push({
          role: 'tool',
          content: parsed.text,
          toolCallId: msg.tool_call_id,
          toolName: msg.name,
        });
        continue;
      }
      const message: UniversalMessage = {
        role: String(msg.role ?? 'user'),
        content: parsed.text,
      };
      if (parsed.audio) message.audio = parsed.audio;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        const toolCalls: UniversalToolCall[] = [];
        for (const call of msg.tool_calls) {
          const name = call.function?.name;
          if (typeof name !== 'string' || !name) continue;
          toolCalls.push({
            id: call.id,
            name,
            arguments: parseArguments(call.function?.arguments),
          });
        }
        if (toolCalls.length > 0) message.toolCalls = toolCalls;
      }
      universal.messages.push(message);
    }
    return universal;
  },
  buildRequest(req) {
    const out: Record<string, unknown> = {
      model: req.model,
      messages: [] as Array<Record<string, unknown>>,
      stream: Boolean(req.stream),
    };
    if (req.stop && req.stop.length > 0) out.stop = req.stop;
    if (req.temperature !== undefined) out.temperature = req.temperature;
    if (req.topP !== undefined) out.top_p = req.topP;
    if (req.maxTokens && req.maxTokens > 0) out.max_tokens = req.maxTokens;
    if (req.tools && req.tools.length > 0) {
      out.tools = req.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          parameters: tool.parameters ?? { type: 'object', properties: {} },
        },
      }));
    }
    if (req.toolChoice !== undefined) out.tool_choice = req.toolChoice;
    if (req.system) {
      (out.messages as Array<Record<string, unknown>>).push({
        role: 'system',
        content: req.system,
      });
    }
    for (const msg of req.messages) {
      if (msg.role === 'tool') {
        (out.messages as Array<Record<string, unknown>>).push({
          role: 'tool',
          content: msg.content,
          tool_call_id: msg.toolCallId ?? '',
          ...(msg.toolName ? { name: msg.toolName } : {}),
        });
        continue;
      }
      const built: Record<string, unknown> = {
        role: msg.role,
        content: buildContent(msg.content, msg.audio),
      };
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        built.tool_calls = msg.toolCalls.map((call) => ({
          id: call.id ?? `call_${call.name}`,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments ?? {}),
          },
        }));
        if (!msg.content) built.content = null;
      }
      (out.messages as Array<Record<string, unknown>>).push(built);
    }
    return encoder.encode(JSON.stringify(out));
  },
  parseResponse(body) {
    const resp = JSON.parse(decoder.decode(body)) as {
      id?: string;
      model?: string;
      choices?: Array<{
        message?: {
          role?: string;
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: unknown };
          }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const universal: UniversalResponse = {
      id: String(resp.id ?? ''),
      model: String(resp.model ?? ''),
      content: '',
      role: 'assistant',
    };
    const choice = resp.choices?.[0];
    if (choice?.message) {
      universal.content = choice.message.content ?? '';
      universal.role = choice.message.role ?? 'assistant';
      if (Array.isArray(choice.message.tool_calls) && choice.message.tool_calls.length > 0) {
        const toolCalls: UniversalToolCall[] = [];
        for (const call of choice.message.tool_calls) {
          const name = call.function?.name;
          if (typeof name !== 'string' || !name) continue;
          toolCalls.push({
            id: call.id,
            name,
            arguments: parseArguments(call.function?.arguments),
          });
        }
        if (toolCalls.length > 0) universal.toolCalls = toolCalls;
      }
    }
    if (choice?.finish_reason) universal.stopReason = choice.finish_reason;
    if (resp.usage) {
      universal.usage = {
        inputTokens: resp.usage.prompt_tokens ?? 0,
        outputTokens: resp.usage.completion_tokens ?? 0,
        totalTokens: resp.usage.total_tokens ?? 0,
      };
    }
    return universal;
  },
  buildResponse(resp) {
    const finishReason = resp.stopReason || 'stop';
    const message: Record<string, unknown> = {
      role: resp.role || 'assistant',
      content: resp.content,
    };
    if (resp.toolCalls && resp.toolCalls.length > 0) {
      message.tool_calls = resp.toolCalls.map((call) => ({
        id: call.id ?? `call_${call.name}`,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
      }));
    }
    const out: Record<string, unknown> = {
      id: resp.id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: resp.model,
      choices: [
        {
          index: 0,
          message,
          finish_reason: finishReason,
        },
      ],
    };
    if (resp.usage) {
      out.usage = {
        prompt_tokens: resp.usage.inputTokens,
        completion_tokens: resp.usage.outputTokens,
        total_tokens: resp.usage.totalTokens,
      };
    }
    return encoder.encode(JSON.stringify(out));
  },
  getApiPath(action) {
    if (action === 'v1/messages' || action === 'messages') return 'chat/completions';
    if (action === 'v1/responses' || action === 'responses') return 'chat/completions';
    if (action === 'v1/chat/completions') return 'chat/completions';
    if (
      action.startsWith('v1beta/models/') ||
      action.includes(':generateContent') ||
      action.includes(':streamGenerateContent')
    ) {
      return 'chat/completions';
    }
    return action;
  },
  getClientAction(apiPath) {
    if (apiPath === 'chat/completions' || apiPath === 'v1/chat/completions') return 'v1/chat/completions';
    return apiPath;
  },
};

export const openaiStream: StreamHandler = {
  name: 'openai',
  parseStreamChunk(chunk) {
    const parsed = JSON.parse(decoder.decode(chunk)) as {
      id?: string;
      model?: string;
      choices?: Array<{
        delta?: {
          role?: string;
          content?: string;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
        finish_reason?: string | null;
      }>;
    };
    const universal: UniversalStreamChunk = {
      id: parsed.id,
      model: parsed.model,
      delta: '',
    };
    const choice = parsed.choices?.[0];
    if (choice?.delta) {
      universal.delta = choice.delta.content ?? '';
      universal.role = choice.delta.role;
      if (Array.isArray(choice.delta.tool_calls) && choice.delta.tool_calls.length > 0) {
        universal.toolCalls = choice.delta.tool_calls.map((call, idx) => ({
          index: call.index ?? idx,
          id: call.id,
          name: call.function?.name,
          arguments: call.function?.arguments,
        }));
      }
    }
    if (choice?.finish_reason) {
      universal.stopReason = choice.finish_reason;
      universal.isLast = true;
    }
    return universal;
  },
  buildStreamChunk(chunk) {
    const delta: Record<string, unknown> = { content: chunk.delta };
    if (chunk.role) delta.role = chunk.role;
    const choice: Record<string, unknown> = { index: 0, delta };
    if (chunk.stopReason) {
      choice.finish_reason = chunk.stopReason;
      choice.delta = {};
    }
    return encoder.encode(
      JSON.stringify({
        id: chunk.id ?? '',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: chunk.model ?? '',
        choices: [choice],
      }),
    );
  },
  buildStartEvent() {
    return [];
  },
  buildEndEvent() {
    return [encoder.encode('[DONE]')];
  },
};
