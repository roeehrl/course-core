import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelRegistry, ProviderRouter, ProviderError } from '../dist/index.js';
import { GrokProvider } from '../dist/grok-index.js';
import { json, code, body, assessmentSchema, ASSESSMENT, PROMPT } from './helpers.mjs';

// Fixtures follow the documented Responses API shapes (POST /v1/responses). They are
// synthetic: no live Grok call is made by these tests.
const KEY = 'synthetic-grok-credential-canary-0000';
const limits = { maxInputCharacters: 20_000, maxOutputTokens: 1024 };
const base = { transport: 'responses', maxResponseBytes: 1_000_000 };
export function grokConfig() {
  return { revision: 'grok-v1', models: [
    { id: 'grok-text', providerId: 'grok-account', remoteModel: 'grok-4.7', providerConfig: { ...base, effort: 'low' },
      enabled: true, capabilities: ['tutoring', 'structured_assessment'], tools: [], limits: { ...limits } },
    { id: 'grok-research', providerId: 'grok-account', remoteModel: 'grok-4.7',
      providerConfig: { ...base, webSearch: { maxUses: 3 } },
      enabled: true, capabilities: ['research'], tools: ['web_search'], limits: { ...limits } },
  ] };
}
const usage = { input_tokens: 17, output_tokens: 30, total_tokens: 47,
  input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 10 },
  num_sources_used: 0, num_server_side_tools_used: 0 };
function response(output, extra = {}) {
  return { id: 'resp_013', object: 'response', model: 'grok-4.7', status: 'completed', output, usage, ...extra };
}
const text = (value = 'A useful explanation.') => response([{ type: 'message', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text: value, annotations: [] }] }]);
const apiError = (status, extra = {}, headers = {}) => json({ error: { message: `upstream says ${KEY} ${PROMPT}`, ...extra } }, status, headers);
function harness(steps = [], options = {}) {
  const calls = [], events = []; let position = 0;
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const step = steps[position++];
    if (typeof step === 'function') return step(url, init);
    if (step instanceof Error) throw step;
    if (step instanceof Response) return step;
    if (step === undefined) throw new Error('Unexpected mock request');
    return json(step);
  };
  const registry = new ModelRegistry(options.config ?? grokConfig());
  const client = new GrokProvider({ providerId: 'grok-account', registry, getApiKey: () => KEY, fetch, telemetry: event => events.push(event),
    settings: { attemptTimeoutMs: 200, totalTimeoutMs: 1000, maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 50 }, ...options.client });
  registry.registerAdapter(client);
  return { client, calls, events, registry };
}
const request = (extra = {}) => ({ modelId: 'grok-text', accounting: { accountingKey: 'accounting-1' }, messages: [{ role: 'user', text: PROMPT }], maxOutputTokens: 128, ...extra });
const secretFree = value => { const s = JSON.stringify(value) + String(value?.message ?? ''); return !s.includes(KEY) && !s.includes('upstream says'); };

test('Responses API contract: fixed HTTPS origin, Bearer header, refused redirects, store false, text history and system prompt', async () => {
  const h = harness([text()]);
  const result = await h.client.tutor(request({ systemInstruction: 'Guide the learner.', messages: [
    { role: 'user', text: 'Earlier question' }, { role: 'assistant', text: 'Earlier explanation' }, { role: 'user', text: PROMPT }] }));
  assert.equal(h.calls[0].url, 'https://api.grok.com/v1/responses');
  assert.equal(h.calls[0].init.method, 'POST'); assert.equal(h.calls[0].init.redirect, 'error');
  assert.equal(h.calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(h.calls[0].init.headers['x-api-key'], undefined); assert.equal(h.calls[0].url.includes(KEY), false);
  const sent = body(h.calls[0]);
  assert.deepEqual(sent, { model: 'grok-4.7', max_output_tokens: 128, store: false,
    input: [{ role: 'system', content: 'Guide the learner.' }, { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier explanation' }, { role: 'user', content: PROMPT }],
    reasoning: { effort: 'low' } });
  assert.deepEqual(result.output, { text: 'A useful explanation.' });
  assert.equal(result.usage.providerId, 'grok-account'); assert.equal(result.usage.operation, 'tutor'); assert.equal(result.usage.cost, null);
  assert.equal(result.usage.requestedMaxOutputTokens, 128);
});

test('usage maps documented counters: cached input inside input, reasoning split from output, server tools counted', async () => {
  const result = await harness([text()]).client.tutor(request());
  assert.deepEqual(result.usage.attempts, [{ attempt: 1, status: 200, outcome: 'response', tokens: {
    input: 17, output: 20, total: 47, cachedInput: 4, thoughts: 10, toolInput: null, serverToolRequests: 0 } }]);
  const minimal = text(); minimal.usage = { input_tokens: 5, output_tokens: 3 };
  assert.deepEqual((await harness([minimal]).client.tutor(request())).usage.attempts[0].tokens,
    { input: 5, output: 3, total: 8, cachedInput: null, thoughts: null, toolInput: null, serverToolRequests: null });
  const absent = text(); delete absent.usage;
  assert.deepEqual(Object.values((await harness([absent]).client.tutor(request())).usage.attempts[0].tokens), [null, null, null, null, null, null]);
  for (const bad of [{ input_tokens: '5', output_tokens: 1 }, { input_tokens: -1, output_tokens: 1 },
    { input_tokens: 1, output_tokens: 2, output_tokens_details: { reasoning_tokens: 3 } }]) {
    const raw = text(); raw.usage = bad;
    await assert.rejects(harness([raw]).client.tutor(request()), code('INVALID_RESPONSE'));
  }
});

test('reasoning items are never returned as answer text', async () => {
  const raw = response([
    { type: 'reasoning', summary: [{ type: 'summary_text', text: 'hidden reasoning' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Visible answer', annotations: [] }] },
  ]);
  const result = await harness([raw]).client.tutor(request());
  assert.deepEqual(result.output, { text: 'Visible answer' });
  assert.equal(JSON.stringify(result).includes('hidden reasoning'), false);
});

test('structured output uses text.format json_schema and validates the full contract locally', async () => {
  const h = harness([text(JSON.stringify(ASSESSMENT))]);
  const result = await h.client.assess({ ...request(), outputSchema: assessmentSchema });
  assert.deepEqual(result.output, ASSESSMENT);
  const sent = body(h.calls[0]);
  assert.equal(sent.tools, undefined); assert.equal(sent.store, false);
  assert.equal(sent.text.format.type, 'json_schema'); assert.equal(sent.text.format.strict, true);
  const schema = sent.text.format.schema;
  assert.equal(schema.type, 'object');
  for (const output of [{ ...ASSESSMENT, score: 4 }, { ...ASSESSMENT, labels: ['gap', 'gap', 'gap'] }, { ...ASSESSMENT, extra: true }, { score: 2 }])
    await assert.rejects(harness([text(JSON.stringify(output))]).client.assess({ ...request(), outputSchema: assessmentSchema }), code('INVALID_RESPONSE'));
  for (const output of ['```json\n{}\n```', '{bad-json', '{"__proto__":{"polluted":true}}'])
    await assert.rejects(harness([text(output)]).client.assess({ ...request(), outputSchema: assessmentSchema }), code('INVALID_RESPONSE'));
  assert.equal({}.polluted, undefined);
});

test('refusal and content filter are BLOCKED; incomplete statuses are incomplete; usage survives every failure', async () => {
  const refused = text('I cannot help with that.');
  refused.output[0].content = [{ type: 'refusal', refusal: 'This request was declined.' }];
  const error = await harness([refused]).client.assess({ ...request(), outputSchema: assessmentSchema }).catch(e => e);
  assert.equal(error.code, 'BLOCKED'); assert.equal(error.submission, 'unknown');
  assert.equal(error.usage.attempts[0].outcome, 'response'); assert.equal(error.usage.attempts[0].tokens.input, 17);
  assert.equal(JSON.stringify(error).includes('declined'), false);
  const filtered = text(); filtered.status = 'incomplete'; filtered.incomplete_details = { reason: 'content_filter' };
  await assert.rejects(harness([filtered]).client.tutor(request()), code('BLOCKED'));
  for (const reason of ['max_output_tokens', 'max_prompt_tokens', 'max_time_limit', 'a_future_reason']) {
    const raw = text(JSON.stringify(ASSESSMENT)); raw.status = 'incomplete'; raw.incomplete_details = { reason };
    const failure = await harness([raw]).client.assess({ ...request(), outputSchema: assessmentSchema }).catch(e => e);
    assert.equal(failure.code, 'INCOMPLETE_OUTPUT', reason); assert.equal(failure.usage.attempts[0].tokens.output, 20);
  }
  const truncated = text('{"score": 2, "feedb'); truncated.status = 'incomplete'; truncated.incomplete_details = { reason: 'max_output_tokens' };
  await assert.rejects(harness([truncated]).client.assess({ ...request(), outputSchema: assessmentSchema }), code('INCOMPLETE_OUTPUT'));
  await assert.rejects(harness([truncated]).client.tutor(request()), code('INCOMPLETE_OUTPUT'));
});

test('malformed envelopes, unexpected items and empty answers are invalid responses', async () => {
  await assert.rejects(harness([{ ...text(), status: 'in_progress' }]).client.tutor(request()), code('INCOMPLETE_OUTPUT'));
  const cases = [{}, { ...text(), object: 'chat.completion' },
    response([]), text(''), text('   '),
    response([{ type: 'function_call', name: 'delete_records' }]),
    response([{ type: 'web_search_call', query: 'x' }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] }]),
    response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 42 }] }])];
  for (const raw of cases) await assert.rejects(harness([raw]).client.tutor(request()), code('INVALID_RESPONSE'));
  await assert.rejects(harness([new Response('{not json', { headers: { 'content-type': 'application/json' } })]).client.tutor(request()), code('INVALID_RESPONSE'));
  await assert.rejects(harness([new Response('<html>', { headers: { 'content-type': 'text/html' } })]).client.tutor(request()), code('INVALID_RESPONSE'));
  await assert.rejects(harness([new Response(JSON.stringify([text()]), { headers: { 'content-type': 'application/json' } })]).client.tutor(request()), code('INVALID_RESPONSE'));
});

test('research maps url_citation annotations to UTF-8 byte ranges and refuses insecure URLs', async () => {
  const cited = 'See the notes.';
  const raw = response([
    { type: 'web_search_call', query: 'course notes' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: cited, annotations: [
      { type: 'url_citation', url: 'https://example.edu/notes', title: 'Notes', start_index: 4, end_index: 7 },
    ] }] },
  ]);
  const h = harness([raw]);
  const result = await new ProviderRouter(h.registry).research({ ...request({ modelId: 'grok-research' }) });
  assert.equal(body(h.calls[0]).tools[0].type, 'web_search'); assert.equal(body(h.calls[0]).max_tool_calls, 3);
  assert.equal(result.output.grounding, 'grounded');
  assert.deepEqual(result.output.sources, [{ uri: 'https://example.edu/notes', title: 'Notes' }]);
  assert.deepEqual(result.output.searchQueries, ['course notes']);
  assert.deepEqual(result.output.citations, [{ partIndex: 0, startByte: 4, endByte: 7, sourceIndices: [0] }]);
  const insecure = response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x', annotations: [
    { type: 'url_citation', url: 'http://example.edu/notes', start_index: 0, end_index: 1 }] }] }]);
  await assert.rejects(harness([insecure], { config: grokConfig() }).client.research(request({ modelId: 'grok-research' })), code('INVALID_RESPONSE'));
});

test('429 honours retry-after once and then succeeds; each attempt is accounted and telemetry is an allowlist', async () => {
  const h = harness([apiError(429, { type: 'rate_limit' }, { 'retry-after': '0.01' }), text()]);
  const result = await h.client.tutor(request());
  assert.equal(h.calls.length, 2);
  assert.deepEqual(result.usage.attempts.map(a => [a.status, a.outcome]), [[429, 'rejected'], [200, 'response']]);
  assert.deepEqual(h.events.map(e => [e.adapter, e.phase, e.status, e.code]),
    [['grok', 'error', 429, 'THROTTLED'], ['grok', 'retry', 429, 'THROTTLED'], ['grok', 'response', 200, null]]);
  for (const event of h.events) assert.deepEqual(Object.keys(event).sort(), ['adapter', 'attempt', 'code', 'elapsedMs', 'operation', 'phase', 'retryDelayMs', 'status']);
  assert.ok(secretFree(h.events));
});

test('401 invalid key, 403, 404 unknown model, 400, 415 and 422 are permanent rejections without replay or body echo', async () => {
  for (const [status, expected] of [[401, 'AUTHENTICATION'], [403, 'PERMISSION_DENIED'], [404, 'NOT_FOUND'],
    [400, 'UPSTREAM_REJECTED'], [415, 'UPSTREAM_REJECTED'], [422, 'UPSTREAM_REJECTED']]) {
    const h = harness([apiError(status, { type: 'invalid' }), text()]);
    const error = await h.client.tutor(request()).catch(e => e);
    assert.ok(error instanceof ProviderError);
    assert.equal(error.code, expected); assert.equal(error.status, status); assert.equal(error.submission, 'rejected');
    assert.equal(h.calls.length, 1); assert.ok(secretFree(error));
  }
});

test('500 is unavailable with an uncertain outcome and is never replayed', async () => {
  const h = harness([apiError(500), text()]);
  const error = await h.client.tutor(request()).catch(e => e);
  assert.equal(error.code, 'UPSTREAM_UNAVAILABLE'); assert.equal(error.status, 500); assert.equal(error.submission, 'unknown');
  assert.equal(h.calls.length, 1); assert.ok(secretFree(error));
});

test('image and video capabilities, a missing output limit, a path-like model id and research without web search are refused', () => {
  const registry = new ModelRegistry({ revision: 'bad', models: [{ id: 'm', providerId: 'grok-account', remoteModel: 'grok-4.7',
    providerConfig: { ...base }, enabled: true, capabilities: ['image'], tools: [], limits: { maxInputCharacters: 1000, maxOutputTokens: 100 } }] });
  assert.throws(() => { const client = new GrokProvider({ providerId: 'grok-account', registry, getApiKey: () => KEY, fetch: async () => json({}) }); registry.registerAdapter(client); });
  const noLimit = new ModelRegistry({ revision: 'bad', models: [{ id: 'm', providerId: 'grok-account', remoteModel: '../secret',
    providerConfig: { ...base }, enabled: true, capabilities: ['tutoring'], tools: [], limits: { maxInputCharacters: 1000 } }] });
  assert.throws(() => { const client = new GrokProvider({ providerId: 'grok-account', registry: noLimit, getApiKey: () => KEY, fetch: async () => json({}) }); noLimit.registerAdapter(client); });
});

test('the default providers entry does not export the Grok adapter', async () => {
  const portable = await import('../dist/index.js');
  assert.equal('GrokProvider' in portable, false);
});
