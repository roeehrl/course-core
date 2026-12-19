import { z } from 'zod';
import { counter, type ResearchOutput, type TokenUsage } from './contracts.js';
import { ensure, ProviderError } from './errors.js';
import { httpsUrl } from './google-response.js';
import { emptyTokens } from './http.js';
import { parse } from './validation.js';

/** Responses API `usage`. `input_tokens` is all input, including cache hits. `output_tokens`
 * includes reasoning tokens. */
const usageSchema = z.object({
  input_tokens: counter, output_tokens: counter, total_tokens: counter.optional(),
  input_tokens_details: z.object({ cached_tokens: counter.optional() }).nullable().optional(),
  output_tokens_details: z.object({ reasoning_tokens: counter.optional() }).nullable().optional(),
  num_server_side_tools_used: counter.optional(),
  server_side_tool_usage_details: z.object({ web_search_calls: counter.optional() }).nullable().optional(),
});
/** Map to the portable counters: `input` is all input (cached included), `output` excludes
 * reasoning which is reported separately, `total` is input plus all output. Missing counters
 * stay unknown, never zero. */
export function grokTokens(data: Record<string, unknown>): TokenUsage {
  if (data.usage === undefined || data.usage === null) return emptyTokens();
  const u = parse(usageSchema, data.usage, 'INVALID_RESPONSE');
  const cached = u.input_tokens_details?.cached_tokens ?? null;
  ensure(cached === null || cached <= u.input_tokens, 'INVALID_RESPONSE');
  const thinking = u.output_tokens_details?.reasoning_tokens ?? null;
  ensure(thinking === null || thinking <= u.output_tokens, 'INVALID_RESPONSE');
  ensure(Number.isSafeInteger(u.input_tokens + u.output_tokens), 'INVALID_RESPONSE');
  const servers = u.server_side_tool_usage_details?.web_search_calls ?? u.num_server_side_tools_used ?? null;
  return { input: u.input_tokens, output: thinking === null ? u.output_tokens : u.output_tokens - thinking,
    total: u.input_tokens + u.output_tokens, cachedInput: cached, thoughts: thinking, toolInput: null,
    serverToolRequests: servers };
}

const annotationSchema = z.object({
  type: z.string().max(64),
  url: z.string().optional(),
  title: z.string().nullable().optional(),
  start_index: counter.nullable().optional(),
  end_index: counter.nullable().optional(),
});
const contentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('output_text'), text: z.string(), annotations: z.array(annotationSchema).max(512).nullable().optional() }),
  z.object({ type: z.literal('refusal'), refusal: z.string() }),
]);
const outputItemSchema = z.object({
  type: z.string().max(64),
  role: z.string().max(32).optional(),
  status: z.string().max(32).optional(),
  content: z.array(z.unknown()).max(256).optional(),
  query: z.string().max(2000).optional(),
  action: z.object({ query: z.string().max(2000).optional() }).nullable().optional(),
});
const responseSchema = z.object({
  object: z.literal('response'),
  status: z.string().max(32),
  output: z.array(z.unknown()).max(1024),
  incomplete_details: z.object({ reason: z.string().max(64) }).nullable().optional(),
  error: z.unknown().optional(),
});

export interface GrokTextPart {
  text: string;
  annotations: z.infer<typeof annotationSchema>[];
}
export interface GrokMessage {
  parts: GrokTextPart[];
  searchQueries: string[];
  cutShort?: true;
}

function utf8ByteOffset(text: string, index: number): number {
  ensure(index >= 0 && index <= text.length, 'INVALID_RESPONSE');
  return Buffer.byteLength(text.slice(0, index), 'utf8');
}

/** Accept only a complete turn. A refusal or content filter is `BLOCKED`; a token cap,
 * prompt overflow, time limit or any other incomplete status is incomplete. Structured
 * output that stopped early is never parsed. With `allowCutShort` (tutoring text only), a
 * stop at `max_output_tokens` is returned marked `cutShort`. Reasoning items are dropped. */
export function grokMessage(data: Record<string, unknown>, allowSearch: boolean, allowCutShort = false): GrokMessage {
  const response = parse(responseSchema, data, 'INVALID_RESPONSE');
  ensure(response.error === undefined || response.error === null, 'INVALID_RESPONSE');
  const reason = response.incomplete_details?.reason ?? null;
  if (reason === 'content_filter') throw new ProviderError('BLOCKED');
  const cutShort = allowCutShort && response.status === 'incomplete' && reason === 'max_output_tokens';
  ensure(response.status === 'completed' || cutShort, 'INCOMPLETE_OUTPUT');
  const parts: GrokTextPart[] = [], searchQueries: string[] = [];
  for (const raw of response.output) {
    const item = parse(outputItemSchema, raw, 'INVALID_RESPONSE');
    if (item.type === 'reasoning') continue;
    if (allowSearch && item.type === 'web_search_call') {
      const query = item.query ?? item.action?.query;
      if (typeof query === 'string' && searchQueries.length < 128) searchQueries.push(query);
      continue;
    }
    ensure(item.type === 'message' && (item.role === undefined || item.role === 'assistant'), 'INVALID_RESPONSE');
    for (const part of item.content ?? []) {
      const content = parse(contentSchema, part, 'INVALID_RESPONSE');
      if (content.type === 'refusal') throw new ProviderError('BLOCKED');
      parts.push({ text: content.text, annotations: content.annotations ?? [] });
    }
  }
  return cutShort ? { parts, searchQueries, cutShort: true } : { parts, searchQueries };
}

/** Tutoring text: a reply cut short at `max_output_tokens` is delivered, marked, only with at
 * least `minimum` visible characters; otherwise incomplete. */
export function grokTutoring(message: GrokMessage, minimum: number): { text: string; cutShort?: true } {
  if (!message.cutShort) return { text: grokText(message) };
  const text = message.parts.map(part => part.text).join('');
  ensure(text.trim().length >= minimum, 'INCOMPLETE_OUTPUT');
  return { text, cutShort: true };
}

export function grokText(message: GrokMessage): string {
  const answer = message.parts.map(part => part.text).join('');
  ensure(answer.trim().length > 0, 'INVALID_RESPONSE');
  return answer;
}

/** Each `url_citation` annotation is a cited byte range of its text part. Uncited text is
 * never marked grounded. Annotation indices are Unicode character offsets. */
export function grokResearch(message: GrokMessage): ResearchOutput {
  const text = grokText(message);
  const sources: { uri: string; title: string }[] = [], citations: ResearchOutput['citations'] = [];
  const parts: ResearchOutput['parts'] = [];
  message.parts.forEach((part, partIndex) => {
    parts.push({ partIndex, text: part.text });
    const located = part.annotations.filter(annotation => annotation.type === 'url_citation');
    for (const citation of located) {
      ensure(typeof citation.url === 'string', 'INVALID_RESPONSE');
      httpsUrl(citation.url);
      let index = sources.findIndex(source => source.uri === citation.url);
      if (index < 0) {
        ensure(sources.length < 512, 'INVALID_RESPONSE');
        index = sources.push({ uri: citation.url, title: (citation.title ?? '').slice(0, 512) }) - 1;
      }
      const start = citation.start_index ?? 0, end = citation.end_index ?? part.text.length;
      ensure(end >= start, 'INVALID_RESPONSE');
      const startByte = utf8ByteOffset(part.text, start), endByte = utf8ByteOffset(part.text, end);
      if (endByte > startByte) citations.push({ partIndex, startByte, endByte, sourceIndices: [index] });
    }
  });
  return { text, parts, sources, citations, searchQueries: message.searchQueries, searchSuggestionsHtml: null,
    grounding: sources.length > 0 && citations.length > 0 ? 'grounded' : 'not_grounded' };
}

const STREAM_TEXT = new Set(['response.output_text.delta']);
const STREAM_DONE = new Set(['response.completed', 'response.incomplete']);
const STREAM_FAIL = new Set(['response.failed', 'error']);
/**
 * Reads Responses API stream events. Visible text deltas go to `onText` as they arrive;
 * reasoning summary text is dropped. `response.completed` (or `response.incomplete`) carries
 * the full response, which `grokMessage` then judges like a whole reply. A stream that ends
 * without that event, or a `response.failed` / `error` event, is an unknown outcome.
 */
export function grokStream(onText: (text: string) => void) {
  let completed: Record<string, unknown> | null = null, usage: Record<string, unknown> | undefined;
  return {
    event(_name: string, data: Record<string, unknown>) {
      const type = typeof data.type === 'string' ? data.type : _name;
      if (STREAM_FAIL.has(type)) throw new ProviderError('UPSTREAM_UNAVAILABLE', { submission: 'unknown' });
      if (STREAM_TEXT.has(type)) {
        ensure(typeof data.delta === 'string' && completed === null, 'INVALID_RESPONSE');
        if (data.delta) onText(data.delta);
        return;
      }
      if (STREAM_DONE.has(type)) {
        ensure(completed === null && data.response !== null && typeof data.response === 'object' && !Array.isArray(data.response), 'INVALID_RESPONSE');
        completed = data.response as Record<string, unknown>;
        if (completed.usage !== undefined) usage = completed;
        return;
      }
      // Lifecycle events (created, in_progress, output items, reasoning summaries, content parts)
      // carry no learner-visible text.
    },
    end() { ensure(completed !== null, 'INCOMPLETE_OUTPUT'); },
    tokens: () => usage ? grokTokens(usage) : emptyTokens(),
    message(): Record<string, unknown> {
      ensure(completed !== null, 'INCOMPLETE_OUTPUT');
      return completed!;
    },
  };
}
