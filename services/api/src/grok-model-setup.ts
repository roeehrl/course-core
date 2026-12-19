import { z } from "zod";
import { requireCondition } from "./errors.js";
import type { ModelDraftInput } from "./google-model-setup.js";
import { providerConfigurationSchema } from "./provider-composition.js";

// Literal method names reported by the Grok metadata adapter (see provider-metadata.ts).
const RESPONSES = "responses",
  STRUCTURED = "structured_outputs",
  WEB_SEARCH = "web_search",
  EFFORT_LOW = "effort_low";
const roleMethod = {
  companion: RESPONSES,
  supervisor: STRUCTURED,
  research: WEB_SEARCH,
  reviewer: STRUCTURED,
} as const;
/** Guided drafts use this visible-output ceiling when the listing reports none. Grok 4.7
 * documents no text output limit; Core still requires a bound of at most 16,000. */
const DEFAULT_OUTPUT_TOKENS = 8192;

/** Responses API draft for text roles only. Image and video generation are not offered, so a
 * media assignment is refused and media stays on its current connection.
 * Metadata establishes no live structured-output, search or teaching quality. */
export function grokModelDraft({
  configuration,
  adapterId,
  catalog,
  assignments,
}: ModelDraftInput) {
  const parsed = providerConfigurationSchema.parse(configuration),
    registry = z
      .object({
        revision: z.string(),
        models: z.array(z.record(z.string(), z.unknown())),
      })
      .parse(parsed.registry),
    adapter = parsed.adapters.find((a) => a.id === adapterId);
  requireCondition(
    adapter?.kind === "grok",
    "PROVIDER_GUIDE_UNSUPPORTED",
    409,
  );
  const roles = structuredClone(parsed.roles),
    models = structuredClone(registry.models);
  for (const role of [
    "companion",
    "supervisor",
    "research",
    "reviewer",
    "media",
  ] as const) {
    const selection = assignments[role];
    if (selection === undefined) continue;
    if (selection === null) {
      delete roles[role];
      continue;
    }
    requireCondition(
      role !== "media" && typeof selection === "string",
      "PROVIDER_GUIDE_ROLE_UNSUPPORTED",
      409,
    );
    const remoteModel = selection as string,
      m = catalog.models.find((m) => m.remoteModel === remoteModel);
    requireCondition(m, "PROVIDER_GUIDE_MODEL_UNAVAILABLE", 409);
    requireCondition(
      m.methods.includes(RESPONSES) && m.methods.includes(roleMethod[role]),
      "PROVIDER_GUIDE_METHOD_UNSUPPORTED",
      409,
    );
    // `max_output_tokens` bounds visible tokens only; reasoning tokens are extra. Depth is
    // set with `effort` (low) so a companion reply is not delayed by the model's default.
    const maxInputCharacters = Math.min(
        role === "supervisor" ? 30000 : role === "reviewer" ? 20000 : 12000,
        Math.floor(Math.max(0, (m.inputTokenLimit ?? 0) - 4096) / 4),
      ),
      maxOutputTokens = Math.min(
        role === "companion" ? 4096 : 8192,
        m.outputTokenLimit ?? DEFAULT_OUTPUT_TOKENS,
      );
    requireCondition(
      maxInputCharacters >= 2000 && maxOutputTokens >= 1,
      "PROVIDER_GUIDE_LIMITS_UNKNOWN",
      409,
    );
    requireCondition(
      role !== "supervisor" || maxInputCharacters >= 20000,
      "PROVIDER_GUIDE_CONTEXT_TOO_SMALL",
      409,
    );
    const modelId = adapterId + ":" + role,
      capability =
        role === "companion"
          ? "tutoring"
          : role === "research"
            ? "research"
            : "structured_assessment",
      model = {
        id: modelId,
        providerId: adapterId,
        remoteModel,
        enabled: true,
        capabilities: [capability],
        tools: role === "research" ? ["web_search"] : [],
        providerConfig: {
          transport: "responses",
          maxResponseBytes: 1048576,
          ...(m.methods.includes(EFFORT_LOW) ? { effort: "low" } : {}),
          ...(role === "research" ? { webSearch: { maxUses: 5 } } : {}),
        },
        limits: { maxInputCharacters, maxOutputTokens },
      },
      index = models.findIndex((m) => m.id === modelId);
    if (index < 0) models.push(model);
    else models[index] = model;
    roles[role] = {
      modelId,
      maxInputCharacters,
      maxOutputTokens,
      ...(role === "supervisor" ? { maxToolRounds: 4 } : {}),
    };
  }
  return {
    registry: { revision: registry.revision, models },
    adapters: parsed.adapters,
    roles,
  };
}
