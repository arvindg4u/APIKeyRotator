import type {
  FormatHandler,
  StreamHandler,
  UniversalRequest,
  UniversalResponse,
  UniversalStreamChunk,
} from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface ResponsePayload {
  id?: string;
  object?: string;
  created_at?: number;
  model?: string;
  output?: Array<{
    type?: string;
    id?: string;
    role?: string;
    status?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
  status?: string;
}

export const openaiResponsesHandler: FormatHandler = {
  name: 'openai_responses',
  parseRequest(body) {
    const req = JSON.parse(decoder.decode(body)) as {
      model?: string;
      input?: unknown;
      instructions?: string;
      max_output_tokens?: number;
      temperature?: number;
      top_p?: number;
      stream?: boolean;
    };
    const universal: UniversalRequest = {
      model: String(req.model ?? ''),
      messages: [],
      system: req.instructions,
      stream: Boolean(req.stream),
      temperature: req.temperature,
      topP: req.top_p,
    };
    if (req.max_output_tokens !== undefined) universal.maxTokens = req.max_output_tokens;

    if (typeof req.input === 'string') {
      universal.messages.push({ role: 'user', content: req.input });
    } else if (Array.isArray(req.input)) {
      for (const rawItem of req.input) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        if (item.type !== 'message') continue;
        const role = typeof item.role === 'string' && item.role ? item.role : 'user';
        let content = '';
        if (typeof item.content === 'string') content = item.content;
        else if (Array.isArray(item.content)) {
          for (const rawPart of item.content) {
            if (!rawPart || typeof rawPart !== 'object') continue;
            const part = rawPart as Record<string, unknown>;
            if ((part.type === 'input_text' || part.type === 'text') && typeof part.text === 'string') {
              content += part.text;
            }
          }
        }
        if (role === 'system') universal.system = content;
        else universal.messages.push({ role, content });
      }
    }
    return universal;
  },
  buildRequest(req) {
    const out: Record<string, unknown> = {
      model: req.model,
      instructions: req.system || '',
      stream: Boolean(req.stream),
    };
    if (req.temperature !== undefined) out.temperature = req.temperature;
    if (req.topP !== undefined) out.top_p = req.topP;
    if (req.maxTokens && req.maxTokens > 0) out.max_output_tokens = req.maxTokens;
    const input = req.messages.map((msg) => ({
      type: 'message',
      role: msg.role,
      content: msg.content,
    }));
    out.input = input.length === 1 ? input[0].content : input;
    return encoder.encode(JSON.stringify(out));
  },
  parseResponse(body) {
    const resp = JSON.parse(decoder.decode(body)) as ResponsePayload;
    const universal: UniversalResponse = {
      id: String(resp.id ?? ''),
      model: String(resp.model ?? ''),
      content: '',
      role: 'assistant',
    };
    for (const item of resp.output ?? []) {
      if (item.type === 'message' && item.role === 'assistant') {
        for (const part of item.content ?? []) {
          if (part.type === 'output_text') universal.content += part.text ?? '';
        }
      }
    }
    if (resp.status === 'completed') universal.stopReason = 'stop';
    else if (resp.status) universal.stopReason = resp.status;
    if (resp.usage) {
      universal.usage = {
        inputTokens: resp.usage.input_tokens ?? 0,
        outputTokens: resp.usage.output_tokens ?? 0,
        totalTokens: resp.usage.total_tokens ?? 0,
      };
    }
    return universal;
  },
  buildResponse(resp) {
    const messageId = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const status = resp.stopReason && resp.stopReason !== 'stop' ? resp.stopReason : 'completed';
    const out: Record<string, unknown> = {
      id: resp.id,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: resp.model,
      status,
      output: [
        {
          type: 'message',
          id: messageId,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: resp.content }],
        },
      ],
    };
    if (resp.usage) {
      out.usage = {
        input_tokens: resp.usage.inputTokens,
        output_tokens: resp.usage.outputTokens,
        total_tokens: resp.usage.totalTokens,
      };
    }
    return encoder.encode(JSON.stringify(out));
  },
  getApiPath(action) {
    if (action === 'v1/responses' || action === 'responses') return 'v1/chat/completions';
    return action;
  },
  getClientAction(apiPath) {
    if (apiPath === 'v1/chat/completions' || apiPath === 'chat/completions') return 'v1/responses';
    return apiPath;
  },
};

export const openaiResponsesStream: StreamHandler = {
  name: 'openai_responses',
  parseStreamChunk(chunk) {
    const event = JSON.parse(decoder.decode(chunk)) as {
      type?: string;
      delta?: string;
      response?: ResponsePayload;
    };
    const universal: UniversalStreamChunk = { delta: '' };
    switch (event.type) {
      case 'response.created':
        universal.isFirst = true;
        universal.id = event.response?.id;
        universal.model = event.response?.model;
        universal.role = 'assistant';
        break;
      case 'response.output_text.delta':
        universal.delta = event.delta ?? '';
        break;
      case 'response.done':
        universal.isLast = true;
        if (event.response) {
          universal.stopReason =
            event.response.status && event.response.status !== 'completed'
              ? event.response.status
              : 'stop';
        }
        break;
      default:
        break;
    }
    return universal;
  },
  buildStreamChunk(chunk) {
    const itemId = `item_${crypto.randomUUID().slice(0, 8)}`;
    if (chunk.isFirst) {
      return encoder.encode(
        JSON.stringify({
          type: 'response.created',
          response: {
            id: chunk.id ?? '',
            object: 'response',
            created_at: Math.floor(Date.now() / 1000),
            model: chunk.model ?? '',
            status: 'in_progress',
            output: [],
          },
        }),
      );
    }
    if (chunk.stopReason) {
      const status = chunk.stopReason && chunk.stopReason !== 'stop' ? chunk.stopReason : 'completed';
      return encoder.encode(
        JSON.stringify({
          type: 'response.done',
          response: {
            id: chunk.id ?? '',
            object: 'response',
            created_at: Math.floor(Date.now() / 1000),
            model: chunk.model ?? '',
            status,
            output: [],
          },
        }),
      );
    }
    if (chunk.delta) {
      return encoder.encode(
        JSON.stringify({
          type: 'response.output_text.delta',
          item_id: itemId,
          output_index: 0,
          content_index: 0,
          delta: chunk.delta,
        }),
      );
    }
    return null;
  },
  buildStartEvent(model, id) {
    const respId = id || `resp_${crypto.randomUUID().slice(0, 12)}`;
    const itemId = `item_${crypto.randomUUID().slice(0, 8)}`;
    return [
      encoder.encode(
        JSON.stringify({
          type: 'response.created',
          response: {
            id: respId,
            object: 'response',
            created_at: Math.floor(Date.now() / 1000),
            model,
            status: 'in_progress',
            output: [],
          },
        }),
      ),
      encoder.encode(
        JSON.stringify({
          type: 'response.output_item.added',
          output_index: 0,
          item: { type: 'message', id: itemId, role: 'assistant', status: 'in_progress', content: [] },
        }),
      ),
      encoder.encode(
        JSON.stringify({
          type: 'response.content_part.added',
          item_id: itemId,
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', text: '' },
        }),
      ),
    ];
  },
  buildEndEvent() {
    return [encoder.encode(JSON.stringify({ type: 'response.done' }))];
  },
};
