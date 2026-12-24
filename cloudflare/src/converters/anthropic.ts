import type {
  FormatHandler,
  StreamHandler,
  UniversalRequest,
  UniversalResponse,
  UniversalStreamChunk,
} from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const block of content as Array<Record<string, unknown>>) {
    if (block.type === 'text') text += String(block.text ?? '');
  }
  return text;
}

function mapStopReasonToAnthropic(reason: string): string {
  if (reason === 'stop') return 'end_turn';
  if (reason === 'length') return 'max_tokens';
  return reason;
}

export const anthropicHandler: FormatHandler = {
  name: 'anthropic',
  parseRequest(body) {
    const req = JSON.parse(decoder.decode(body)) as {
      model?: string;
      messages?: Array<{ role?: string; content?: unknown }>;
      system?: unknown;
      max_tokens?: number;
      temperature?: number;
      top_p?: number;
      stream?: boolean;
      stop_sequences?: string[];
    };
    const universal: UniversalRequest = {
      model: String(req.model ?? ''),
      messages: [],
      maxTokens: req.max_tokens,
      stream: Boolean(req.stream),
      stop: req.stop_sequences,
      temperature: req.temperature,
      topP: req.top_p,
      system: extractText(req.system),
    };
    for (const msg of req.messages ?? []) {
      universal.messages.push({
        role: String(msg.role ?? 'user'),
        content: extractText(msg.content),
      });
    }
    return universal;
  },
  buildRequest(req) {
    const maxTokens = req.maxTokens && req.maxTokens > 0 ? req.maxTokens : 4096;
    const out: Record<string, unknown> = {
      model: req.model,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      max_tokens: maxTokens,
      stream: Boolean(req.stream),
    };
    if (req.system) out.system = req.system;
    if (req.stop && req.stop.length > 0) out.stop_sequences = req.stop;
    if (req.temperature !== undefined) out.temperature = req.temperature;
    if (req.topP !== undefined) out.top_p = req.topP;
    return encoder.encode(JSON.stringify(out));
  },
  parseResponse(body) {
    const resp = JSON.parse(decoder.decode(body)) as {
      id?: string;
      model?: string;
      role?: string;
      content?: Array<{ type?: string; text?: string }>;
      stop_reason?: string | null;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    let content = '';
    for (const block of resp.content ?? []) {
      if (block.type === 'text') content += block.text ?? '';
    }
    const universal: UniversalResponse = {
      id: String(resp.id ?? ''),
      model: String(resp.model ?? ''),
      content,
      role: String(resp.role ?? 'assistant'),
    };
    if (resp.stop_reason) universal.stopReason = resp.stop_reason;
    if (resp.usage) {
      universal.usage = {
        inputTokens: resp.usage.input_tokens ?? 0,
        outputTokens: resp.usage.output_tokens ?? 0,
        totalTokens: (resp.usage.input_tokens ?? 0) + (resp.usage.output_tokens ?? 0),
      };
    }
    return universal;
  },
  buildResponse(resp) {
    const stopReason = resp.stopReason
      ? mapStopReasonToAnthropic(resp.stopReason)
      : 'end_turn';
    return encoder.encode(
      JSON.stringify({
        id: resp.id,
        type: 'message',
        role: 'assistant',
        model: resp.model,
        stop_reason: stopReason,
        content: [{ type: 'text', text: resp.content }],
        usage: {
          input_tokens: resp.usage?.inputTokens ?? 0,
          output_tokens: resp.usage?.outputTokens ?? 0,
        },
      }),
    );
  },
  getApiPath(action) {
    if (action === 'chat/completions' || action === 'v1/chat/completions') return 'v1/messages';
    return action;
  },
  getClientAction(apiPath) {
    if (apiPath === 'v1/messages' || apiPath === 'messages') return 'chat/completions';
    return apiPath;
  },
};

export const anthropicStream: StreamHandler = {
  name: 'anthropic',
  parseStreamChunk(chunk) {
    const event = JSON.parse(decoder.decode(chunk)) as {
      type?: string;
      message?: { id?: string; model?: string; role?: string };
      delta?: { text?: string; stop_reason?: string | null };
    };
    const universal: UniversalStreamChunk = { delta: '' };
    switch (event.type) {
      case 'message_start':
        if (event.message) {
          universal.id = event.message.id;
          universal.model = event.message.model;
          universal.role = event.message.role;
          universal.isFirst = true;
        }
        break;
      case 'content_block_delta':
        if (event.delta) universal.delta = event.delta.text ?? '';
        break;
      case 'message_delta':
        if (event.delta?.stop_reason) {
          universal.stopReason = event.delta.stop_reason;
          universal.isLast = true;
        }
        break;
      case 'message_stop':
        universal.isLast = true;
        break;
    }
    return universal;
  },
  buildStreamChunk(chunk) {
    if (chunk.delta) {
      return encoder.encode(
        JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: chunk.delta },
        }),
      );
    }
    if (chunk.stopReason) {
      return encoder.encode(
        JSON.stringify({
          type: 'message_delta',
          delta: { stop_reason: mapStopReasonToAnthropic(chunk.stopReason) },
        }),
      );
    }
    if (chunk.isFirst) {
      return encoder.encode(
        JSON.stringify({
          type: 'message_start',
          message: {
            id: chunk.id ?? '',
            type: 'message',
            role: 'assistant',
            model: chunk.model ?? '',
          },
        }),
      );
    }
    return null;
  },
  buildStartEvent(model, id) {
    const msgId = id || `msg_${crypto.randomUUID().slice(0, 12)}`;
    return [
      encoder.encode(
        JSON.stringify({
          type: 'message_start',
          message: {
            id: msgId,
            type: 'message',
            role: 'assistant',
            model,
            content: [],
          },
        }),
      ),
      encoder.encode(
        JSON.stringify({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        }),
      ),
    ];
  },
  buildEndEvent() {
    return [
      encoder.encode(JSON.stringify({ type: 'content_block_stop', index: 0 })),
      encoder.encode(JSON.stringify({ type: 'message_stop' })),
    ];
  },
};
