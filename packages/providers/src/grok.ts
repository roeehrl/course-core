import { z } from 'zod';
import { callOptionsSchema, id, textRequestSchema, type AccountingInput, type AssessmentRequest, type CallOptions, type Capability,
  type CapabilityPorts, type Json, type ModelConfig, type Operation, type ProviderAdapter, type ProviderResult, type ResearchOutput,
  type ResearchProvider, type StructuredAssessmentProvider, type TextDeltaListener, type TextRequest, type TutoringOutput, type TutoringProvider, type UsageReceipt, MIN_CUT_SHORT_CHARACTERS } from './contracts.js';
import { requireGrokModel, type GrokResolvedModel } from './grok-contracts.js';
import { grokMessage, grokResearch, grokStream, grokText, grokTokens, grokTutoring } from './grok-response.js';
import { callSubmission, classifyHttpError, ensure, ProviderError, safeError } from './errors.js';
import { JsonTransport, type JsonProtocol, type TransportOptions } from './http.js';
import { ModelRegistry } from './registry.js';
import { compileOutputSchema, parse } from './validation.js';

export const GROK_ORIGIN = 'https://api.grok.com';
const errorSchema = z.object({
  error: z.union([
    z.string().max(256),
    z.object({ type: z.string().max(128).optional(), code: z.string().max(128).optional() }),
  ]).optional(),
  code: z.string().max(128).optional(),
});

/** The key is sent only to the fixed HTTPS API origin, as `Authorization: Bearer`, with
 * redirects refused. Responses are never stored (`store: false` on every request). */
export const grokProtocol: JsonProtocol = {
  adapter: 'grok', origin: GROK_ORIGIN,
  path: (path, method) => method === 'POST' && path === '/v1/responses',
  headers: key => ({ Authorization: `Bearer ${key}` }),
  tokens: grokTokens,
  refineError(status, body, retryAfterMs) {
    const parsed = errorSchema.safeParse(body);
    const reason = parsed.success
      ? (typeof parsed.data.error === 'object' ? parsed.data.error.type ?? parsed.data.error.code : parsed.data.code) ?? null
      : null;
    // 415 and 422 are documented refusals of the request itself.
    if (status === 415 || status === 422)
      return new ProviderError('UPSTREAM_REJECTED', { status, submission: 'rejected', reason });
    return classifyHttpError(status, retryAfterMs, reason);
  },
};

/** The Responses API request body: output limit (`max_output_tokens`, visible tokens only),
 * effort, `store: false` and format. Shared by every call path (plain and streamed). */
export function responsesRequestBody(model: GrokResolvedModel, request: TextRequest, capability: Capability, format?: Record<string, unknown>) {
  const config = model.providerConfig;
  const input = [
    ...(request.systemInstruction === undefined ? [] : [{ role: 'system' as const, content: request.systemInstruction }]),
    ...request.messages.map(message => ({ role: message.role, content: message.text })),
  ];
  return {
    model: model.remoteModel, input, max_output_tokens: request.maxOutputTokens, store: false,
    ...(config.effort ? { reasoning: { effort: config.effort } } : {}),
    ...(format === undefined ? {} : { text: { format: { type: 'json_schema', name: 'course_output', schema: format, strict: true } } }),
    ...(capability === 'research' && config.webSearch
      ? { tools: [{ type: 'web_search' }], max_tool_calls: config.webSearch.maxUses } : {}),
  };
}
export interface GrokProviderOptions extends TransportOptions { providerId: string; registry: ModelRegistry }
export class GrokTransport extends JsonTransport {
  constructor(options: TransportOptions) { super(options, grokProtocol); }
}

/** Responses API adapter for text roles. Image and video generation are not offered. */
export class GrokProvider implements ProviderAdapter, TutoringProvider, StructuredAssessmentProvider, ResearchProvider {
  #id: string; #registry: ModelRegistry; #transport: GrokTransport;
  constructor(options: GrokProviderOptions) {
    this.#id = parse(id, options.providerId, 'INVALID_CONFIG');
    ensure(options.registry instanceof ModelRegistry, 'INVALID_CONFIG'); this.#registry = options.registry;
    this.#transport = new GrokTransport(options);
  }
  get providerId(): string { return this.#id; }
  get ports(): Partial<CapabilityPorts> { return { tutoring: this, structured_assessment: this, research: this }; }
  validateModel(model: ModelConfig): void { ensure(model.providerId === this.#id, 'INVALID_CONFIG'); requireGrokModel(model); }
  #require(modelId: string, capability: Capability): GrokResolvedModel {
    return requireGrokModel(this.#registry.require(modelId, capability, this.#id));
  }
  capabilities(modelId: string): Capability[] {
    // Configured availability, not proof of a working key, model or live account.
    const model = this.#registry.list().find(m => m.id === modelId && m.providerId === this.#id && m.enabled);
    if (model) this.validateModel(model);
    return model ? model.capabilities : [];
  }
  #usage(model: Pick<ModelConfig, 'id'>, operation: Operation, accounting: AccountingInput, inputCharacters: number, maxOutputTokens: number): UsageReceipt {
    return { accounting, providerId: this.#id, modelId: model.id, operation, attempts: [], inputCharacters,
      requestedMaxOutputTokens: maxOutputTokens, requestedVideoSeconds: null, observedImageCount: null, observedVideoCount: null, cost: null };
  }
  async #generate<T>(input: TextRequest, capability: Capability, operation: Operation, decode: (raw: Record<string, unknown>) => T,
    options: CallOptions, format?: Record<string, unknown>): Promise<ProviderResult<T>> {
    const request = parse(textRequestSchema, input), call = parse(callOptionsSchema, options);
    const model = this.#require(request.modelId, capability), config = model.providerConfig;
    const characters = request.messages.reduce((n, m) => n + m.text.length, request.systemInstruction?.length ?? 0)
      + (format === undefined ? 0 : JSON.stringify(format).length);
    ensure(characters <= model.limits.maxInputCharacters && request.maxOutputTokens <= (model.limits.maxOutputTokens ?? 0));
    const usage = this.#usage(model, operation, request.accounting, characters, request.maxOutputTokens);
    try {
      const data = await this.#transport.request('/v1/responses', 'POST', responsesRequestBody(model, request, capability, format), usage, config.maxResponseBytes, call);
      return { output: decode(data), usage: structuredClone(usage) };
    } catch (error) {
      const safe = safeError(error);
      const sanitized = new ProviderError(safe.code, { ...(safe.status === null ? {} : { status: safe.status }), reason: safe.reason,
        ...(safe.retryAfterMs === null ? {} : { retryAfterMs: safe.retryAfterMs }),
        submission: callSubmission(usage, safe) });
      sanitized.usage = structuredClone(usage);
      throw sanitized;
    }
  }
  tutor(request: TextRequest, options: CallOptions = {}): Promise<ProviderResult<TutoringOutput>> {
    return this.#generate(request, 'tutoring', 'tutor', raw => grokTutoring(grokMessage(raw, false, request.allowCutShort === true), MIN_CUT_SHORT_CHARACTERS), options);
  }
  /** `tutor` with `stream: true`: the same body (`responsesRequestBody`), answered as Responses
   * API server-sent events. Text deltas go to `onText` as they arrive; the completed response
   * is then judged by `grokMessage` and `grokTutoring` like a whole reply. A stream without
   * `response.completed` / `response.incomplete`, or a failed event, is a failure whose outcome
   * is unknown. Reasoning summary text is never forwarded. */
  async tutorStream(input: TextRequest, options: CallOptions, onText: TextDeltaListener): Promise<ProviderResult<TutoringOutput>> {
    const request = parse(textRequestSchema, input), call = parse(callOptionsSchema, options);
    const model = this.#require(request.modelId, 'tutoring'), config = model.providerConfig;
    const characters = request.messages.reduce((n, m) => n + m.text.length, request.systemInstruction?.length ?? 0);
    ensure(characters <= model.limits.maxInputCharacters && request.maxOutputTokens <= (model.limits.maxOutputTokens ?? 0));
    const usage = this.#usage(model, 'tutor', request.accounting, characters, request.maxOutputTokens);
    try {
      const stream = grokStream(onText);
      await this.#transport.stream('/v1/responses', { ...responsesRequestBody(model, request, 'tutoring'), stream: true },
        usage, config.maxResponseBytes, call, stream);
      const output = grokTutoring(grokMessage(stream.message(), false, request.allowCutShort === true), MIN_CUT_SHORT_CHARACTERS);
      return { output, usage: structuredClone(usage) };
    } catch (error) {
      const safe = safeError(error);
      const sanitized = new ProviderError(safe.code, { ...(safe.status === null ? {} : { status: safe.status }), reason: safe.reason,
        ...(safe.retryAfterMs === null ? {} : { retryAfterMs: safe.retryAfterMs }),
        submission: callSubmission(usage, safe) });
      sanitized.usage = structuredClone(usage);
      throw sanitized;
    }
  }
  async assess(input: AssessmentRequest, options: CallOptions = {}): Promise<ProviderResult<Json>> {
    const request = parse(textRequestSchema.extend({ outputSchema: z.unknown() }), input);
    const contract = compileOutputSchema(request.outputSchema as AssessmentRequest['outputSchema']);
    const { outputSchema: _schema, ...textRequest } = request;
    return this.#generate(textRequest, 'structured_assessment', 'assess', raw => {
      const text = grokText(grokMessage(raw, false)); let json: unknown;
      try { json = JSON.parse(text); } catch { throw new ProviderError('INVALID_RESPONSE'); }
      return contract.validate(json);
    }, options, contract.jsonSchema as Record<string, unknown>);
  }
  research(request: TextRequest, options: CallOptions = {}): Promise<ProviderResult<ResearchOutput>> {
    return this.#generate(request, 'research', 'research', raw => grokResearch(grokMessage(raw, true)), options);
  }
}
