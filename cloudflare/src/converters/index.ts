import type { FormatInfo, UniversalRequest, UniversalResponse, UniversalStreamChunk } from './types';
import { openaiHandler, openaiStream } from './openai';
import { anthropicHandler, anthropicStream } from './anthropic';
import { geminiHandler, geminiStream } from './gemini';
import { openaiResponsesHandler, openaiResponsesStream } from './openaiResponses';

const registry: Record<string, FormatInfo> = {
  openai: { handler: openaiHandler, stream: openaiStream },
  anthropic: { handler: anthropicHandler, stream: anthropicStream },
  gemini: { handler: geminiHandler, stream: geminiStream },
  openai_responses: { handler: openaiResponsesHandler, stream: openaiResponsesStream },
};

export function normalizeFormat(format: string): string {
  switch (format) {
    case 'openai_compatible':
      return 'openai';
    case 'anthropic_native':
      return 'anthropic';
    case 'gemini_native':
      return 'gemini';
    default:
      return format;
  }
}

export function needsConversion(clientFormat: string, apiFormat: string): boolean {
  if (clientFormat === 'none' || clientFormat === '') return false;
  return clientFormat !== normalizeFormat(apiFormat);
}

export class Converter {
  private readonly from: FormatInfo;
  private readonly to: FormatInfo;
  private pendingToolCalls = new Map<number, { id?: string; name: string; arguments: string }>();

  constructor(fromFormat: string, toFormat: string) {
    const fromKey = normalizeFormat(fromFormat);
    const toKey = normalizeFormat(toFormat);
    const from = registry[fromKey];
    const to = registry[toKey];
    if (!from) throw new Error(`unknown format: ${fromKey}`);
    if (!to) throw new Error(`unknown format: ${toKey}`);
    this.from = from;
    this.to = to;
  }

  convertRequest(body: Uint8Array, options?: { model?: string; stream?: boolean }): Uint8Array {
    const universal: UniversalRequest = this.from.handler.parseRequest(body);
    if (options?.model) universal.model = options.model;
    if (options?.stream !== undefined) universal.stream = options.stream;
    return this.to.handler.buildRequest(universal);
  }

  convertResponse(body: Uint8Array): Uint8Array {
    const universal: UniversalResponse = this.from.handler.parseResponse(body);
    return this.to.handler.buildResponse(universal);
  }

  private flushToolCalls(universal: UniversalStreamChunk): void {
    if (this.pendingToolCalls.size === 0) return;
    const completed = [...this.pendingToolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => {
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(call.arguments || '{}') as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          }
        } catch {
          args = { raw: call.arguments };
        }
        return { id: call.id, name: call.name, arguments: args };
      })
      .filter((call) => call.name);
    this.pendingToolCalls.clear();
    if (completed.length > 0) universal.completedToolCalls = completed;
  }

  convertStreamChunk(chunk: Uint8Array): Uint8Array | null {
    const universal: UniversalStreamChunk = this.from.stream.parseStreamChunk(chunk);
    if (universal.toolCalls?.length) {
      for (const delta of universal.toolCalls) {
        const index = delta.index ?? 0;
        let entry = this.pendingToolCalls.get(index);
        if (!entry) {
          entry = { name: '', arguments: '' };
          this.pendingToolCalls.set(index, entry);
        }
        if (delta.id) entry.id = delta.id;
        if (delta.name) entry.name += delta.name;
        if (delta.arguments) entry.arguments += delta.arguments;
      }
    }
    if (universal.isLast || universal.stopReason) {
      this.flushToolCalls(universal);
    }
    if (
      !universal.delta &&
      !universal.stopReason &&
      !universal.isFirst &&
      !universal.isLast &&
      !universal.completedToolCalls?.length
    ) {
      return null;
    }
    return this.to.stream.buildStreamChunk(universal);
  }

  getTargetPath(action: string): string {
    return this.to.handler.getApiPath(action);
  }

  getStreamStartEvents(model: string, id: string): Uint8Array[] {
    return this.to.stream.buildStartEvent(model, id);
  }

  getStreamEndEvents(): Uint8Array[] {
    const events = this.to.stream.buildEndEvent();
    if (this.pendingToolCalls.size > 0) {
      const pending: UniversalStreamChunk = { delta: '', isLast: true, stopReason: 'stop' };
      this.flushToolCalls(pending);
      if (pending.completedToolCalls?.length) {
        const finalChunk = this.to.stream.buildStreamChunk(pending);
        if (finalChunk) events.push(finalChunk);
      }
    }
    return events;
  }
}

export function newConverter(fromFormat: string, toFormat: string): Converter {
  return new Converter(fromFormat, toFormat);
}

