import type {
  FormatHandler,
  StreamHandler,
  UniversalAudio,
  UniversalRequest,
  UniversalResponse,
  UniversalStreamChunk,
  UniversalTool,
  UniversalToolCall,
} from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function mimeToAudioFormat(mime: string): string {
  let lower = mime.trim().toLowerCase();
  if (lower.startsWith('audio/')) {
    lower = lower.slice(6);
    const semi = lower.indexOf(';');
    if (semi >= 0) lower = lower.slice(0, semi);
  }
  return lower;
}

function mapGeminiFinishReason(reason: string): string {
  if (reason === 'STOP') return 'stop';
  if (reason === 'MAX_TOKENS') return 'length';
  if (reason === 'SAFETY') return 'content_filter';
  return 'stop';
}

function mapToGeminiFinishReason(reason?: string): string {
  if (reason === 'stop' || reason === 'end_turn' || reason === 'tool_calls') return 'STOP';
  if (reason === 'length' || reason === 'max_tokens') return 'MAX_TOKENS';
  if (reason === 'content_filter') return 'SAFETY';
  return 'STOP';
}

function cleanSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cleanSchema);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === '$schema' || key === '$id') continue;
      out[key] = cleanSchema(val);
    }
    return out;
  }
  return value;
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return {};
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mime_type?: string; data?: string };
  functionCall?: { name?: string; args?: unknown };
  function_call?: { name?: string; args?: unknown };
  functionResponse?: { name?: string; response?: unknown };
  function_response?: { name?: string; response?: unknown };
}
interface GeminiContent {
  role?: string;
  parts?: GeminiPart[];
}
interface GeminiResponse {
  candidates?: Array<{
    content?: { role?: string; parts?: GeminiPart[] };
    finishReason?: string;
    finish_reason?: string;
    index?: number;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
  usage_metadata?: {
    prompt_token_count?: number;
    candidates_token_count?: number;
    total_token_count?: number;
  };
}

function toolPartsFromResponse(resp: UniversalResponse): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  if (resp.content) parts.push({ text: resp.content });
  for (const call of resp.toolCalls ?? []) {
    parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
  }
  return parts;
}

export const geminiHandler: FormatHandler = {
  name: 'gemini',
  parseRequest(body) {
    const req = JSON.parse(decoder.decode(body)) as {
      contents?: GeminiContent[];
      generationConfig?: {
        maxOutputTokens?: number;
        temperature?: number;
        topP?: number;
        stopSequences?: string[];
      };
      systemInstruction?: GeminiContent;
      system_instruction?: GeminiContent;
      tools?: Array<{
        functionDeclarations?: Array<{
          name?: string;
          description?: string;
          parametersJsonSchema?: unknown;
          parameters_json_schema?: unknown;
          parameters?: unknown;
        }>;
        function_declarations?: Array<{
          name?: string;
          description?: string;
          parametersJsonSchema?: unknown;
          parameters_json_schema?: unknown;
          parameters?: unknown;
        }>;
      }>;
      toolConfig?: {
        functionCallingConfig?: {
          mode?: string;
          allowedFunctionNames?: string[];
          allowed_function_names?: string[];
        };
        function_calling_config?: {
          mode?: string;
          allowedFunctionNames?: string[];
          allowed_function_names?: string[];
        };
      };
      tool_calling_config?: {
        functionCallingConfig?: {
          mode?: string;
          allowedFunctionNames?: string[];
          allowed_function_names?: string[];
        };
        function_calling_config?: {
          mode?: string;
          allowedFunctionNames?: string[];
          allowed_function_names?: string[];
        };
      };
    };
    const universal: UniversalRequest = { model: '', messages: [] };
    const systemContent = req.systemInstruction ?? req.system_instruction;
    if (systemContent?.parts?.length) {
      universal.system = systemContent.parts.map((part) => part.text ?? '').join('');
    }
    const tools: UniversalTool[] = [];
    for (const group of req.tools ?? []) {
      const declarations = group.functionDeclarations ?? group.function_declarations ?? [];
      for (const decl of declarations) {
        if (typeof decl.name !== 'string' || !decl.name) continue;
        const rawParameters =
          decl.parametersJsonSchema ?? decl.parameters_json_schema ?? decl.parameters;
        tools.push({
          name: decl.name,
          description: typeof decl.description === 'string' ? decl.description : undefined,
          parameters:
            rawParameters && typeof rawParameters === 'object' && !Array.isArray(rawParameters)
              ? (cleanSchema(rawParameters) as Record<string, unknown>)
              : undefined,
        });
      }
    }
    if (tools.length > 0) universal.tools = tools;

    const toolConfig = req.toolConfig ?? req.tool_calling_config;
    const fcc = toolConfig?.functionCallingConfig ?? toolConfig?.function_calling_config;
    if (fcc) {
      const mode = (fcc.mode ?? '').toUpperCase();
      const allowed = fcc.allowedFunctionNames ?? fcc.allowed_function_names ?? [];
      if (allowed.length === 1) {
        universal.toolChoice = { type: 'function', function: { name: allowed[0] } };
      } else if (mode === 'ANY') {
        universal.toolChoice = 'required';
      } else if (mode === 'NONE') {
        universal.toolChoice = 'none';
      } else if (mode === 'AUTO') {
        universal.toolChoice = 'auto';
      }
    }

    let callCounter = 0;
    const pendingCallsByName = new Map<string, string[]>();
    for (const content of req.contents ?? []) {
      const srcRole = content.role ?? 'user';
      const role = srcRole === 'model' ? 'assistant' : srcRole === 'function' ? 'tool' : srcRole;
      let text = '';
      let audio: UniversalAudio | undefined;
      const toolCalls: UniversalToolCall[] = [];
      const toolResponses: Array<{ name: string; response: unknown }> = [];
      for (const part of content.parts ?? []) {
        const fc = part.functionCall ?? part.function_call;
        if (fc && typeof fc.name === 'string') {
          const id = `call_${++callCounter}_${fc.name}`;
          toolCalls.push({ id, name: fc.name, arguments: parseArgs(fc.args) });
          const queue = pendingCallsByName.get(fc.name) ?? [];
          queue.push(id);
          pendingCallsByName.set(fc.name, queue);
          continue;
        }
        const fr = part.functionResponse ?? part.function_response;
        if (fr && typeof fr.name === 'string') {
          toolResponses.push({ name: fr.name, response: fr.response });
          continue;
        }
        if (typeof part.inlineData?.data === 'string' && !audio) {
          audio = {
            data: part.inlineData.data,
            format: mimeToAudioFormat(part.inlineData.mimeType ?? ''),
          };
          continue;
        }
        if (typeof part.inline_data?.data === 'string' && !audio) {
          audio = {
            data: part.inline_data.data,
            format: mimeToAudioFormat(part.inline_data.mime_type ?? ''),
          };
          continue;
        }
        if (typeof part.text === 'string' && !part.thought) text += part.text;
      }

      if (toolResponses.length > 0) {
        if (text) universal.messages.push({ role: role === 'assistant' ? 'user' : role, content: text });
        for (const response of toolResponses) {
          const queue = pendingCallsByName.get(response.name);
          const id = queue?.shift();
          const contentText =
            typeof response.response === 'string'
              ? response.response
              : JSON.stringify(response.response ?? {});
          universal.messages.push({
            role: 'tool',
            content: contentText,
            toolCallId: id ?? `call_${response.name}`,
            toolName: response.name,
          });
        }
        continue;
      }

      if (toolCalls.length > 0) {
        universal.messages.push({ role: role === 'assistant' ? 'assistant' : 'user', content: text, toolCalls });
        continue;
      }
      if (audio) {
        universal.messages.push({ role, content: text, audio });
        continue;
      }
      if (text || role === 'assistant') universal.messages.push({ role, content: text });
    }
    if (req.generationConfig) {
      universal.maxTokens = req.generationConfig.maxOutputTokens;
      universal.temperature = req.generationConfig.temperature;
      universal.topP = req.generationConfig.topP;
      universal.stop = req.generationConfig.stopSequences;
    }
    return universal;
  },
  buildRequest(req) {
    const out: Record<string, unknown> = { contents: [] as Array<Record<string, unknown>> };
    if (req.system) {
      out.systemInstruction = { parts: [{ text: req.system }] };
    }
    for (const msg of req.messages) {
      if (msg.role === 'tool') {
        let response: unknown = msg.content;
        try {
          response = JSON.parse(msg.content);
        } catch {
          /* keep string */
        }
        (out.contents as Array<Record<string, unknown>>).push({
          role: 'user',
          parts: [{ functionResponse: { name: msg.toolName ?? msg.toolCallId ?? 'tool', response } }],
        });
        continue;
      }
      const role = msg.role === 'assistant' ? 'model' : msg.role;
      const parts: Array<Record<string, unknown>> = [];
      if (msg.toolCalls?.length) {
        if (msg.content) parts.push({ text: msg.content });
        for (const call of msg.toolCalls) {
          parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
        }
      } else if (!msg.audio) {
        parts.push({ text: msg.content });
      } else {
        if (msg.content) parts.push({ text: msg.content });
        parts.push({ inlineData: { mimeType: `audio/${msg.audio.format.toLowerCase()}`, data: msg.audio.data } });
      }
      (out.contents as Array<Record<string, unknown>>).push({ role, parts });
    }
    if (req.tools?.length) {
      out.tools = [
        {
          functionDeclarations: req.tools.map((tool) => ({
            name: tool.name,
            ...(tool.description ? { description: tool.description } : {}),
            parameters: tool.parameters ?? { type: 'object', properties: {} },
          })),
        },
      ];
    }
    out.generationConfig = {
      maxOutputTokens: req.maxTokens,
      temperature: req.temperature,
      topP: req.topP,
      stopSequences: req.stop,
    };
    return encoder.encode(JSON.stringify(out));
  },
  parseResponse(body) {
    const resp = JSON.parse(decoder.decode(body)) as GeminiResponse;
    const universal: UniversalResponse = { id: '', model: '', content: '', role: 'assistant' };
    const candidate = resp.candidates?.[0];
    if (candidate?.content) {
      let text = '';
      const toolCalls: UniversalToolCall[] = [];
      for (const part of candidate.content.parts ?? []) {
        const fc = part.functionCall ?? part.function_call;
        if (fc && typeof fc.name === 'string') {
          toolCalls.push({ id: `call_${fc.name}`, name: fc.name, arguments: parseArgs(fc.args) });
        } else if (typeof part.text === 'string' && !part.thought) {
          text += part.text;
        }
      }
      universal.content = text;
      if (toolCalls.length > 0) universal.toolCalls = toolCalls;
      universal.role = candidate.content.role === 'model' ? 'assistant' : candidate.content.role ?? 'assistant';
    }
    const finishReason = candidate?.finishReason ?? candidate?.finish_reason;
    if (finishReason) {
      universal.stopReason = universal.toolCalls?.length ? 'tool_calls' : mapGeminiFinishReason(finishReason);
    }
    const usage = resp.usageMetadata ?? resp.usage_metadata;
    if (usage) {
      const raw = usage as {
        promptTokenCount?: number;
        prompt_token_count?: number;
        candidatesTokenCount?: number;
        candidates_token_count?: number;
        totalTokenCount?: number;
        total_token_count?: number;
      };
      universal.usage = {
        inputTokens: raw.promptTokenCount ?? raw.prompt_token_count ?? 0,
        outputTokens: raw.candidatesTokenCount ?? raw.candidates_token_count ?? 0,
        totalTokens: raw.totalTokenCount ?? raw.total_token_count ?? 0,
      };
    }
    return universal;
  },
  buildResponse(resp) {
    const role = resp.role === 'assistant' ? 'model' : resp.role || 'model';
    const parts = toolPartsFromResponse(resp);
    if (parts.length === 0) parts.push({ text: '' });
    const out: Record<string, unknown> = {
      candidates: [
        {
          index: 0,
          finishReason: mapToGeminiFinishReason(resp.stopReason),
          content: { role, parts },
        },
      ],
    };
    if (resp.usage) {
      out.usageMetadata = {
        promptTokenCount: resp.usage.inputTokens,
        candidatesTokenCount: resp.usage.outputTokens,
        totalTokenCount: resp.usage.totalTokens,
      };
    }
    return encoder.encode(JSON.stringify(out));
  },
  getApiPath(action) {
    if (action === 'chat/completions' || action === 'v1/chat/completions') {
      return 'v1beta/models/{model}:generateContent';
    }
    return action;
  },
  getClientAction() {
    return 'chat/completions';
  },
};

export const geminiStream: StreamHandler = {
  name: 'gemini',
  parseStreamChunk(chunk) {
    const resp = JSON.parse(decoder.decode(chunk)) as GeminiResponse;
    const universal: UniversalStreamChunk = { delta: '' };
    const candidate = resp.candidates?.[0];
    if (candidate?.content) {
      const toolCalls: UniversalStreamChunk['toolCalls'] = [];
      for (const part of candidate.content.parts ?? []) {
        const fc = part.functionCall ?? part.function_call;
        if (fc && typeof fc.name === 'string') {
          toolCalls.push({
            index: toolCalls.length,
            id: `call_${fc.name}`,
            name: fc.name,
            arguments: JSON.stringify(parseArgs(fc.args)),
          });
        } else if (typeof part.text === 'string' && !part.thought) {
          universal.delta += part.text;
        }
      }
      universal.role = candidate.content.role === 'model' ? 'assistant' : candidate.content.role;
      if (toolCalls.length > 0) universal.toolCalls = toolCalls;
    }
    const finishReason = candidate?.finishReason ?? candidate?.finish_reason;
    if (finishReason) {
      universal.stopReason = mapGeminiFinishReason(finishReason);
      universal.isLast = true;
    }
    return universal;
  },
  buildStreamChunk(chunk) {
    const role = chunk.role === 'assistant' || !chunk.role ? 'model' : chunk.role;
    const parts: Array<Record<string, unknown>> = [];
    if (chunk.delta) parts.push({ text: chunk.delta });
    for (const call of chunk.completedToolCalls ?? []) {
      parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
    }
    if (parts.length === 0 && !chunk.stopReason) return null;
    const candidate: Record<string, unknown> = { index: 0 };
    if (parts.length > 0) candidate.content = { role, parts };
    if (chunk.stopReason) candidate.finishReason = mapToGeminiFinishReason(chunk.stopReason);
    return encoder.encode(JSON.stringify({ candidates: [candidate] }));
  },
  buildStartEvent() {
    return [];
  },
  buildEndEvent() {
    return [];
  },
};
