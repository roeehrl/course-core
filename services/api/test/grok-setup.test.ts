import { it, expect } from "vitest";
import { grokMetadataAdapter } from "../src/provider-metadata.js";
import { grokModelDraft } from "../src/grok-model-setup.js";
import { googleModelDraft } from "../src/google-model-setup.js";
import { composeProviders } from "../src/provider-composition.js";
import { configurationTokenBounds } from "../src/provider-setup.js";
import type { ModelCatalog } from "../src/provider-metadata.js";

// Synthetic language-model listing shaped per GET /v1/language-models; no live Grok call.
const key = "SYNTHETIC_GROK_KEY_CANARY";
function info(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    object: "model",
    created: 1784217600,
    owned_by: "xai",
    input_modalities: ["text", "image"],
    output_modalities: ["text"],
    context_length: 500000,
    capabilities: { reasoning_effort: ["low", "medium", "high", "xhigh"], default_reasoning_effort: "high" },
    ...extra,
  };
}
const page = (models: unknown[]) =>
  new Response(JSON.stringify({ models }), { headers: { "content-type": "application/json" } });
const inspect = (request: typeof fetch) =>
  grokMetadataAdapter(request).inspect({ getCredential: () => key, configuration: {}, signal: new AbortController().signal });

it("reads only the language-models listing with a Bearer header and maps text models", async () => {
  const calls: { url: URL; init: RequestInit | undefined }[] = [];
  const result = await inspect(async (input, init) => {
    calls.push({ url: new URL(String(input)), init });
    return page([
      info("grok-4.7"),
      info("grok-4.6", { capabilities: { reasoning_effort: ["medium", "high"] } }),
      info("grok-imagine-image", { output_modalities: ["image"] }),
    ]);
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe("https://api.grok.com/v1/language-models");
  expect(calls[0]!.init?.method).toBe("GET");
  expect(calls[0]!.init?.redirect).toBe("error");
  expect(calls[0]!.init?.body).toBeUndefined();
  const headers = new Headers(calls[0]!.init?.headers);
  expect(headers.get("authorization")).toBe(`Bearer ${key}`);
  expect(calls[0]!.url.search).not.toContain(key);
  expect(result.models.map((m) => [m.remoteModel, m.methods])).toEqual([
    ["grok-4.7", ["responses", "structured_outputs", "web_search", "effort_low"]],
    ["grok-4.6", ["responses", "structured_outputs", "web_search"]],
  ]);
  expect(result.models[0]).toMatchObject({ inputTokenLimit: 500000, outputTokenLimit: null, displayName: "grok-4.7" });
  expect(result).toMatchObject({ pages: 1, truncated: false, generationPerformed: false, capabilitiesVerified: false });
  expect(JSON.stringify(result)).not.toContain(key);
});

it("rejects errors, redirects, bad shapes, key echo and oversize bodies", async () => {
  const bad = [
    () => new Response(JSON.stringify({ error: { message: key } }), { status: 401, headers: { "content-type": "application/json" } }),
    () => new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } }),
    () => new Response("{}", { headers: { "content-type": "text/plain" } }),
    () => page([{ ...info("grok-x"), id: "../v1/files" }]),
    () => page([info(key)]),
    () => page([info("grok-x"), info("grok-x")]),
    () => new Response("x".repeat(1048577), { headers: { "content-type": "application/json" } }),
  ];
  for (const response of bad) await expect(inspect(async () => response())).rejects.toThrow();
});

const configuration = {
    registry: { revision: "mixed", models: [] },
    adapters: [
      { id: "google", kind: "google", credentialEnv: "GOOGLE_API_KEY" },
      { id: "grok", kind: "grok", credentialEnv: "COURSE_PROVIDER_GROK_API_KEY" },
    ],
    roles: {},
  },
  catalog: ModelCatalog = {
    models: [
      { remoteModel: "grok-4.7", displayName: "grok-4.7", description: "", inputTokenLimit: 500000, outputTokenLimit: null,
        methods: ["responses", "structured_outputs", "web_search", "effort_low"] },
      { remoteModel: "grok-plain", displayName: "Plain", description: "", inputTokenLimit: 200000, outputTokenLimit: null, methods: ["responses"] },
      { remoteModel: "grok-small", displayName: "Small", description: "", inputTokenLimit: 16000, outputTokenLimit: null, methods: ["responses", "structured_outputs"] },
    ],
    pages: 1,
    truncated: false,
    generationPerformed: false,
    capabilitiesVerified: false,
  };

it("drafts Grok text roles from metadata and keeps another provider's roles for mixed operation", () => {
  const google = googleModelDraft({
    configuration,
    adapterId: "google",
    catalog: { ...catalog, models: [{ remoteModel: "public-text", displayName: "Public", description: "", inputTokenLimit: 120000, outputTokenLimit: 4000, methods: ["generateContent"] }] },
    assignments: { supervisor: "public-text" },
  });
  const draft = grokModelDraft({
    configuration: google,
    adapterId: "grok",
    catalog,
    assignments: { companion: "grok-4.7", reviewer: "grok-4.7", research: "grok-4.7" },
  });
  expect(draft.roles.supervisor?.modelId).toBe("google:supervisor");
  expect(draft.roles.companion).toEqual({ modelId: "grok:companion", maxInputCharacters: 12000, maxOutputTokens: 4096 });
  expect(draft.roles.reviewer).toEqual({ modelId: "grok:reviewer", maxInputCharacters: 20000, maxOutputTokens: 8192 });
  const models = Object.fromEntries(draft.registry.models.map((m) => [m.id, m]));
  expect(models["grok:companion"]).toMatchObject({ providerId: "grok", remoteModel: "grok-4.7", capabilities: ["tutoring"], tools: [],
    providerConfig: { transport: "responses", maxResponseBytes: 1048576, effort: "low" } });
  expect(models["grok:research"]).toMatchObject({ capabilities: ["research"], tools: ["web_search"], providerConfig: { webSearch: { maxUses: 5 } } });
  const runtime = composeProviders(draft, (name) => (name === "GOOGLE_API_KEY" || name === "COURSE_PROVIDER_GROK_API_KEY" ? "configured" : undefined));
  expect(runtime.status()).toMatchObject({ supervisor: { status: "ready" }, companion: { status: "ready" }, reviewer: { status: "ready" }, research: { status: "ready" } });
  expect(configurationTokenBounds(draft).reviewer).toBe(20000 * 4 + 8192 + 4096);
  const supervisor = grokModelDraft({ configuration, adapterId: "grok", catalog, assignments: { supervisor: "grok-4.7" } });
  expect(supervisor.roles.supervisor).toEqual({ modelId: "grok:supervisor", maxInputCharacters: 30000, maxOutputTokens: 8192, maxToolRounds: 4 });
});

it("never offers media and rejects missing models, unsupported methods, small contexts and another provider's connection", () => {
  for (const assignments of [
    { media: { remoteModel: "grok-4.7", kind: "image" as const } },
    { companion: "invented" },
    { supervisor: "grok-plain" },
    { research: "grok-plain" },
    { supervisor: "grok-small" },
  ])
    expect(() => grokModelDraft({ configuration, adapterId: "grok", catalog, assignments })).toThrow();
  expect(() => grokModelDraft({ configuration, adapterId: "google", catalog, assignments: { companion: "grok-4.7" } })).toThrow();
  const cleared = grokModelDraft({ configuration, adapterId: "grok", catalog, assignments: { media: null } });
  expect(cleared.roles.media).toBeUndefined();
  expect(() =>
    composeProviders(
      {
        registry: { revision: "r", models: [{ id: "m", providerId: "grok", remoteModel: "grok-4.7", enabled: true, capabilities: ["image"], tools: [],
          providerConfig: { transport: "responses", maxResponseBytes: 1048576 }, limits: { maxInputCharacters: 4000, maxOutputTokens: 100 } }] },
        adapters: [{ id: "grok", kind: "grok", credentialEnv: "COURSE_PROVIDER_GROK_API_KEY" }],
        roles: { media: { modelId: "m", maxInputCharacters: 2000, maxOutputTokens: 100, mediaKind: "image" } },
      },
      () => "configured",
    ),
  ).toThrow();
  expect(() =>
    composeProviders({ registry: { revision: "r", models: [] }, adapters: [{ id: "grok", kind: "grok", subscriptionRef: "sub-1" }], roles: {} }, () => "configured"),
  ).toThrow();
});
