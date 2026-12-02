import { newCallId } from '@momonga/foundation';
import type { Clock } from '@momonga/foundation';
import { cachedDetailOf } from '@momonga/protocol';
import type { ErrorType, StreamEvent, Usage } from '@momonga/protocol';
import { MalformedOutputError, UpstreamProtocolError } from '../shared/failures.ts';
import { MAX_TOOL_CALLS } from '../shared/limits.ts';
import type { ResponseEmitter } from '../shared/response-emitter.ts';
import { streamErrorOf } from './errors.ts';
import type { GeminiChunk, GeminiStreamPart, GeminiUsageFields } from './events.ts';

const FILTERED_REASONS: ReadonlySet<string> = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII']);
const FAILED_REASONS: ReadonlySet<string> = new Set(['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS', 'MISSING_THOUGHT_SIGNATURE', 'MALFORMED_RESPONSE']);

const usageOf = (fields: GeminiUsageFields | undefined): Usage | undefined => {
  if (fields === undefined) return undefined;
  const input = fields.prompt ?? 0;
  const reasoning = fields.thoughts ?? 0;
  const output = (fields.candidates ?? 0) + reasoning;
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: input + output,
    input_tokens_details: cachedDetailOf(fields.cached),
    output_tokens_details: { reasoning_tokens: reasoning },
  };
};

export class GeminiStreamDriver {
  private readonly emitter: ResponseEmitter;
  private readonly clock: Clock;
  private started = false;
  private reasoningKey: number | undefined;
  private callsSettled = false;
  private usage: GeminiUsageFields | undefined;
  private finishReason: string | undefined;
  private blockReason: string | undefined;
  private pendingCalls: number[] = [];

  constructor(emitter: ResponseEmitter, clock: Clock) {
    this.emitter = emitter;
    this.clock = clock;
  }

  get hasStarted(): boolean {
    return this.started;
  }

  async accept(chunk: GeminiChunk): Promise<StreamEvent[]> {
    if (this.emitter.terminated) return [];
    try {
      this.apply(chunk);
      await this.flushCalls();
    } catch (error) {
      if (!this.started || !(error instanceof UpstreamProtocolError || error instanceof MalformedOutputError)) throw error;
      this.emitter.fail(error.code, error.errorType, error.message);
    }
    return this.emitter.take();
  }

  async end(): Promise<StreamEvent[]> {
    if (this.emitter.terminated) return this.emitter.take();
    if (!this.started) throw new UpstreamProtocolError('the upstream stream ended before any response chunk');
    try {
      await this.conclude();
    } catch (error) {
      if (!(error instanceof UpstreamProtocolError || error instanceof MalformedOutputError)) throw error;
      this.emitter.fail(error.code, error.errorType, error.message);
    }
    return this.emitter.take();
  }

  fail(failure: { code: string; errorType: ErrorType; message: string }): StreamEvent[] {
    if (!this.emitter.terminated) this.emitter.fail(failure.code, failure.errorType, failure.message);
    return this.emitter.take();
  }

  private apply(chunk: GeminiChunk): void {
    if (chunk.kind === 'error') throw streamErrorOf(chunk.error);
    if (!this.started) {
      this.started = true;
      this.emitter.start();
    }
    for (const part of chunk.parts) this.applyPart(part);
    if (chunk.finishReason !== undefined) this.finishReason = chunk.finishReason;
    if (chunk.blockReason !== undefined) this.blockReason = chunk.blockReason;
    if (chunk.usage !== undefined) this.usage = chunk.usage;
  }

  private openReasoning(): number {
    if (this.reasoningKey !== undefined) return this.reasoningKey;
    const key = this.emitter.reasoningCount;
    this.reasoningKey = key;
    this.emitter.beginReasoning(key);
    return key;
  }

  private noteSignature(part: GeminiStreamPart): void {
    if (this.callsSettled) return;
    if (part.kind !== 'call') {
      if (part.signature !== undefined) this.emitter.annotateReasoning(this.openReasoning(), { signature: part.signature });
      return;
    }
    const key = this.openReasoning();
    if (part.signature !== undefined) this.emitter.annotateReasoning(key, { signature: part.signature });
    this.callsSettled = true;
    this.reasoningKey = undefined;
    this.emitter.completeReasoning(key);
  }

  private applyPart(part: GeminiStreamPart): void {
    this.noteSignature(part);
    switch (part.kind) {
      case 'thought':
        this.emitter.appendReasoning(this.openReasoning(), part.text);
        return;
      case 'text':
        this.emitter.appendText(part.text);
        return;
      case 'call': {
        if (this.emitter.callCount >= MAX_TOOL_CALLS) throw new UpstreamProtocolError(`the upstream sent more than ${MAX_TOOL_CALLS} tool calls`);
        const key = this.emitter.callCount;
        this.emitter.beginCall(key, part.id ?? newCallId(this.clock), part.name);
        this.emitter.appendCallArguments(key, JSON.stringify(part.args));
        this.pendingCalls.push(key);
        return;
      }
      case 'other':
        return;
    }
  }

  private async flushCalls(): Promise<void> {
    const keys = this.pendingCalls;
    this.pendingCalls = [];
    for (const key of keys) await this.emitter.completeCall(key);
  }

  private async conclude(): Promise<void> {
    const usage = usageOf(this.usage);
    if (this.blockReason !== undefined) {
      this.emitter.incomplete('content_filter', usage);
      return;
    }
    const reason = this.finishReason;
    if (reason === undefined) throw new UpstreamProtocolError('the upstream stream ended without a finishReason');
    if (reason === 'MAX_TOKENS') {
      this.emitter.incomplete('max_output_tokens', usage);
      return;
    }
    if (FILTERED_REASONS.has(reason)) {
      this.emitter.incomplete('content_filter', usage);
      return;
    }
    if (FAILED_REASONS.has(reason)) {
      this.emitter.fail(reason, 'model_error', `Gemini stopped with ${reason}`);
      return;
    }
    await this.emitter.complete(usage);
  }
}
