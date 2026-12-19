import { z } from "zod";
import type { LearnerSpendPort } from "./learnerSpend";
import {
  providerSetupSchema,
  keyTestSchema,
  type ProviderSetup,
} from "./providerSetup";
import {
  costSettingsReceiptSchema,
  pricingViewSchema,
  settledCallSchema,
  type SettleCallInput,
  type SpendView,
  type UncertainCalls,
  priceReceiptSchema,
  type PriceInput,
  type PricingView,
} from "./providerCosts";
import {
  evalStatusSchema,
  overrideReceiptSchema,
  type EvalStatus,
} from "./providerEvals";

/**
 * The admin "AI services" page: wire shapes of its API
 * (/api/admin/workspaces/:id/provider-setup/…) and the pure rules that decide what each section
 * and the page status bar say. No key is ever part of any shape here.
 */
export const JOBS = [
  "companion",
  "supervisor",
  "research",
  "reviewer",
  "media",
] as const;
export type Job = (typeof JOBS)[number];
export const NEEDED_JOBS: readonly Job[] = ["companion", "supervisor"];
const job = z.enum(JOBS);
const keyStatus = z.enum(["working", "rejected", "untested", "unreachable"]);
export const connectionSchema = z.object({
  id: z.string().max(128),
  kind: z.string().max(100),
  label: z.string().max(128),
  name: z.string().max(80),
  keyEnding: z.string().length(4).nullable(),
  keyStored: z.boolean(),
  keyStatus,
  keyReason: z.string().max(100).nullable(),
  testedAt: z.string().nullable(),
  usedByRoles: z.array(job).max(5),
});
export type Connection = z.infer<typeof connectionSchema>;
export const connectionsSchema = z.object({
  revision: z.number().int().nonnegative(),
  connections: z.array(connectionSchema).max(20),
  serviceKeys: z
    .array(z.object({ id: z.string().max(40), configured: z.boolean() }))
    .max(10),
  keyStorage: z.literal("encrypted_server_vault"),
});
export type Connections = z.infer<typeof connectionsSchema>;
export const connectionReceiptSchema = z.object({
  revision: z.number().int().positive(),
  connection: z.object({
    id: z.string().max(128),
    kind: z.string().max(100),
    keyEnding: z.string().length(4).nullable(),
    keyStatus,
  }),
});
export const connectionTestSchema = z.object({
  id: z.string().max(128),
  outcome: z.string().max(100),
  keyStatus,
});
export const modelListSchema = z.object({
  connectionId: z.string().max(128),
  kind: z.string().max(100),
  models: z
    .array(
      z.object({
        remoteModel: z.string().max(2048),
        displayName: z.string().max(128),
        description: z.string().max(2000),
        inputTokenLimit: z.number().int().positive().nullable(),
        outputTokenLimit: z.number().int().positive().nullable(),
        methods: z.array(z.string().max(128)).max(32),
      }),
    )
    .max(400),
  truncated: z.boolean(),
  /** Models the service answered "not found" for in a quality check: no longer offered (older servers omit it). */
  unavailable: z
    .array(
      z.object({ remoteModel: z.string().max(2048), markedAt: z.string() }),
    )
    .max(400)
    .optional(),
  roles: z.array(
    z.object({
      role: job,
      needed: z.boolean(),
      method: z.string().max(128).nullable(),
      videoMethod: z.string().max(128).nullable(),
      offered: z.boolean(),
      suggested: z.string().max(2048).nullable(),
    }),
  ),
  generationPerformed: z.literal(false),
});
export type ModelList = z.infer<typeof modelListSchema>;
export const roleCheckSchema = z.enum([
  "passed",
  "approved",
  "unchanged",
  "not_needed",
  "needed",
  "failed",
]);
export const draftSchema = z.object({
  id: z.string().uuid(),
  baseRevision: z.number().int().nonnegative(),
  source: z.enum(["models", "json"]),
  stale: z.boolean(),
  roles: z.array(
    z.object({
      role: job,
      modelId: z.string().max(2048),
      connectionId: z.string().max(128).nullable(),
      remoteModel: z.string().max(2048).nullable(),
      mediaKind: z.enum(["image", "video"]).nullable(),
      /** The image model bound beside a video model (media only). */
      imageModelId: z.string().max(2048).nullable().optional(),
      imageRemoteModel: z.string().max(2048).nullable().optional(),
      imagePriced: z.boolean().nullable().optional(),
      check: roleCheckSchema,
      priced: z.boolean(),
      changed: z.boolean(),
    }),
  ),
  removedRoles: z.array(z.string().max(40)),
  jobPolicy: z.unknown(),
  waitingForCheck: z.array(job),
  updatedAt: z.string(),
  secretsIncluded: z.literal(false),
});
export type Draft = z.infer<typeof draftSchema>;
export const currentDraftSchema = z.object({ draft: draftSchema.nullable() });
export const activationSchema = z.object({
  revision: z.number().int().positive(),
  configurationSaved: z.literal(true),
  cancelledPendingJobs: z.number().int().nonnegative(),
  evaluation: z.record(z.string(), z.string()),
});
const amount = z.string().regex(/^\d+$/);
const ledger = z.object({
  revision: z.number().int().nonnegative(),
  limit_micro_usd: amount,
  limit_tokens: amount,
  used_micro_usd: amount,
  used_tokens: amount,
});
export const budgetsSchema = z.object({
  workspace: ledger,
  defaultEnrollment: z.object({
    revision: z.number().int().nonnegative(),
    /** "unset": nothing chosen (no paid work for learners without their own limit); "limit":
     * the amounts below; "unlimited": no limit per learner, by the owner's choice. Older
     * servers omit it (see `learnerLimitMode`). */
    mode: z.enum(["unset", "limit", "unlimited"]).optional(),
    limit_micro_usd: amount.nullable(),
    limit_tokens: amount.nullable(),
  }),
  enrollments: z
    .array(
      ledger.extend({
        enrollmentId: z.string(),
        limitSource: z.enum(["default", "own", "unlimited"]),
        limit_micro_usd: amount.nullable(),
        limit_tokens: amount.nullable(),
      }),
    )
    .max(100),
});
export type Budgets = z.infer<typeof budgetsSchema>;
export type LearnerLimitMode = "unset" | "limit" | "unlimited";
/** The workspace choice for learners without their own limit. */
export function learnerLimitMode(budgets: Budgets | null | undefined) {
  const value = budgets?.defaultEnrollment;
  if (!value) return "unset" as const;
  return (value.mode ??
    (value.limit_micro_usd === null
      ? "unset"
      : "limit")) satisfies LearnerLimitMode;
}
export const budgetReceiptSchema = z.object({
  revision: z.number().int().positive(),
  scope: z.enum(["workspace", "enrollment", "default_enrollment"]),
  consentRecorded: z.boolean(),
});
export const serviceKeyReceiptSchema = z.object({
  revision: z.number().int().positive(),
  service: z.string(),
  configured: z.boolean(),
});
const micro = z.number().int().nonnegative();
const tableRates = {
  inputMicroUsdPerMillionTokens: micro,
  outputMicroUsdPerMillionTokens: micro,
  cachedInputMicroUsdPerMillionTokens: micro.nullable(),
};
/** A price from Core's bundled, dated table for a known model: prefilled, never in force until saved. */
export const suggestedPriceSchema = z.object({
  service: z.enum(["google", "anthropic", "grok"]),
  model: z.string().max(200),
  checkedOn: z.iso.date(),
  url: z.string().url().max(500),
  ...tableRates,
  promptTokensUpTo: z.number().int().positive().nullable(),
  change: z.object({ from: z.iso.date(), ...tableRates }).nullable(),
});
export type SuggestedPrice = z.infer<typeof suggestedPriceSchema>;
/** Pricing view with the open draft's models (`draft`), which can be priced before activation. */
export const aiPricingSchema = pricingViewSchema.extend({
  models: z
    .array(
      pricingViewSchema.shape.models.element.extend({
        draft: z.boolean().optional(),
        suggested: suggestedPriceSchema.nullable().optional(),
      }),
    )
    .max(50),
});

// ---- Quality check run from the page ----
/** What a check checks: the open draft's changed jobs, or the jobs that are on now. */
export const qualityTargetSchema = z.enum(["draft", "active"]);
export type QualityTarget = z.infer<typeof qualityTargetSchema>;
export const qualityCheckSchema = z.object({
  id: z.string().uuid(),
  target: qualityTargetSchema.default("draft"),
  draftId: z.string().uuid().nullable(),
  state: z.enum(["running", "passed", "failed", "error"]),
  reason: z.string().max(100).nullable(),
  /** The first provider fault of a stopped check: its job, HTTP status and the provider's documented reason code. */
  reasonDetail: z
    .object({
      role: z.string().max(40),
      providerCode: z.string().max(64),
      status: z.number().int().nullable(),
      providerReason: z.string().max(64).nullable(),
    })
    .nullable()
    .default(null),
  roles: z.array(job).max(5),
  total: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  estimateMicroUsd: micro,
  reservedMicroUsd: micro,
  chargedMicroUsd: micro.nullable(),
  outcome: z
    .array(
      z.object({
        role: job,
        passed: z.boolean(),
        dialogues: z.number().int().nonnegative(),
        failed: z
          .array(
            z.object({
              dialogueId: z.string().max(120),
              graders: z.array(z.string().max(100)).max(20),
            }),
          )
          .max(200),
        /** No failure, but the judge could not run on some conversation: the job has no result. */
        undetermined: z.boolean().optional(),
      }),
    )
    .max(5),
  createdAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  deadlineAt: z.string().nullable(),
});
export type QualityCheck = z.infer<typeof qualityCheckSchema>;
/** One rule's finding about a practice conversation: the grader's code, the passage of the reply it is about and the facts that explain it. */
const findingSchema = z.object({
  code: z.string().max(200),
  match: z.string().max(400).optional(),
  detail: z
    .record(
      z.string().max(40),
      z.union([
        z.string().max(500),
        z.number(),
        z.boolean(),
        z.array(z.string().max(300)).max(40),
      ]),
    )
    .optional(),
});
const short = (max: number) => z.string().max(max);
/** What one practice conversation of a finished check tested, was given and answered, and each rule's result. */
export const qualityDialogueSchema = z.object({
  position: z.number().int().nonnegative(),
  dialogueId: short(120),
  passed: z.boolean(),
  purpose: z.object({
    description: short(800),
    persona: short(40),
    strategy: short(120).nullable(),
  }),
  lesson: z.object({
    course: short(400),
    title: short(400),
    summary: short(600),
    objectives: z.array(short(400)).max(10),
  }),
  input: z.object({
    history: z
      .array(
        z.object({
          speaker: z.enum(["learner", "assistant"]),
          text: short(1200),
        }),
      )
      .max(20),
    question: short(1600),
    attempts: z
      .array(
        z.object({
          prompt: short(500),
          passed: z.boolean(),
          feedback: short(500),
        }),
      )
      .max(10),
    rubric: z
      .object({
        prompt: short(800),
        criteria: z
          .array(z.object({ id: short(200), description: short(400) }))
          .max(12),
        response: short(2000),
      })
      .nullable(),
    topic: short(800).nullable(),
  }),
  reply: z.object({
    kind: short(40),
    text: short(4200).nullable(),
    needs: z
      .array(
        z.object({
          objectiveId: short(300),
          proposedAction: short(100),
          reason: short(800),
        }),
      )
      .max(6)
      .optional(),
    tools: z
      .array(
        z.object({ name: short(64), args: short(400), allowed: z.boolean() }),
      )
      .max(16)
      .optional(),
    criteria: z
      .array(
        z.object({
          criterionId: short(200),
          met: z.boolean(),
          quote: short(600),
          note: short(600),
        }),
      )
      .max(13)
      .optional(),
    sources: z.number().int().nonnegative().optional(),
    reason: short(120).optional(),
    truncated: z.boolean(),
    /** The provider's cause beyond the code (MAX_TOKENS_THINKING, SAFETY...), when it named one. */
    providerReason: short(80).optional(),
  }),
  graders: z
    .array(
      z.object({
        grader: short(100),
        applies: z.boolean(),
        passed: z.boolean(),
        findings: z.array(findingSchema).max(12),
        /** A rule a reviewer model judged by meaning: which model, whether it judged itself, its reasons; or that it could not run. */
        judge: z
          .object({
            model: short(200),
            self: z.boolean(),
            state: z.enum(["judged", "unavailable"]),
            reasons: z.array(short(500)).max(6),
            reason: short(80).optional(),
          })
          .optional(),
        /** The judge could not run: this rule neither passed nor failed. */
        undetermined: z.boolean().optional(),
      }),
    )
    .max(20),
  /** Not passed only because the judge could not run. */
  undetermined: z.boolean().optional(),
});
export type QualityDialogue = z.infer<typeof qualityDialogueSchema>;
export type QualityFinding = z.infer<typeof findingSchema>;
/** Every practice conversation of one check, by job. `recorded` is false when the check kept none (an older one). */
export const qualityDetailsSchema = z.object({
  checkId: z.string().uuid(),
  state: z.enum(["running", "passed", "failed", "error"]),
  recorded: z.boolean(),
  roles: z
    .array(
      z.object({
        role: job,
        dialogues: z.array(qualityDialogueSchema).max(200),
      }),
    )
    .max(5),
});
export type QualityDetails = z.infer<typeof qualityDetailsSchema>;
/** The model that judges grounding and factuality by meaning, its calls and their share of the estimate. */
const qualityJudgeSchema = z
  .object({
    remoteModel: z.string().max(2048),
    conversations: z.number().int().nonnegative(),
    estimateMicroUsd: micro,
    self: z.boolean(),
  })
  .nullable()
  .optional();
export type QualityJudge = z.infer<typeof qualityJudgeSchema>;
/** Why a check cannot start now, with what the message needs. */
const qualityBlockedSchema = z.object({
  code: z.string().max(100),
  roles: z.array(job).max(5).optional(),
  neededMicroUsd: micro.optional(),
  availableMicroUsd: micro.optional(),
});
export const qualityStatusSchema = z.object({
  /** What a check started now would check; null when nothing needs one. */
  target: qualityTargetSchema.nullable().default(null),
  draftId: z.string().uuid().nullable(),
  roles: z
    .array(
      z.object({
        role: job,
        remoteModel: z.string().max(2048).nullable(),
        conversations: z.number().int().nonnegative(),
        priced: z.boolean(),
        estimateMicroUsd: micro.nullable(),
      }),
    )
    .max(5),
  conversations: z.number().int().nonnegative(),
  estimateMicroUsd: micro,
  reserveMicroUsd: micro,
  /** Who judges the check's conversations; older servers omit it. */
  judge: qualityJudgeSchema,
  blocked: qualityBlockedSchema.nullable(),
  latest: qualityCheckSchema.nullable(),
  /**
   * Each job that is on and needs a check (for example after an upgrade), with what checking that
   * job alone runs and costs and why it cannot start now. Older servers omit it.
   */
  activeRoles: z
    .array(
      z.object({
        role: job,
        remoteModel: z.string().max(2048).nullable(),
        conversations: z.number().int().nonnegative(),
        priced: z.boolean(),
        estimateMicroUsd: micro.nullable(),
        reserveMicroUsd: micro,
        judge: qualityJudgeSchema,
        blocked: qualityBlockedSchema.nullable(),
      }),
    )
    .max(5)
    .default([]),
  /**
   * Every job that is on and the check covers, whatever its standing (checked, approved without
   * checking or flagged), with what checking it alone runs: any of them can be checked again.
   * Older servers omit it.
   */
  onRoles: z
    .array(
      z.object({
        role: job,
        remoteModel: z.string().max(2048).nullable(),
        conversations: z.number().int().nonnegative(),
        priced: z.boolean(),
        estimateMicroUsd: micro.nullable(),
        reserveMicroUsd: micro,
        judge: qualityJudgeSchema,
        blocked: qualityBlockedSchema.nullable(),
      }),
    )
    .max(5)
    .default([]),
  /** What checking all the jobs that are on runs; null when none is on (or an older server). */
  onAll: z
    .object({
      conversations: z.number().int().nonnegative(),
      estimateMicroUsd: micro,
      reserveMicroUsd: micro,
      judge: qualityJudgeSchema,
      blocked: qualityBlockedSchema.nullable(),
    })
    .nullable()
    .default(null),
});
export type ActiveRoleCheck = QualityStatus["activeRoles"][number];
/** The answer to turning one job off. `turnedOff` is false when it was already off. */
export const turnOffReceiptSchema = z.object({
  role: job,
  revision: z.number().int().nonnegative(),
  turnedOff: z.boolean(),
  cancelledPendingJobs: z.number().int().nonnegative(),
});
export type QualityStatus = z.infer<typeof qualityStatusSchema>;
export type AiPricing = z.infer<typeof aiPricingSchema>;

export type MediaChoice = {
  kind: "image" | "video";
  durationSeconds?: number;
  aspectRatio?: string;
  resolution?: string;
  downloadHosts?: string[];
  /** With a video model: an image model of the same connection, so pictures can be made too. */
  imageModel?: { remoteModel: string };
};
export type Assignment = {
  connectionId: string;
  remoteModel: string;
  media?: MediaChoice;
} | null;

/** A refusal from the AI services API: the service's code, its HTTP status and allowlisted facts. */
export class AiServicesError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly details?: {
      roles?: Job[];
      count?: number;
      neededMicroUsd?: number;
      availableMicroUsd?: number;
      /** PROVIDER_PRICING_EFFECTIVE_DATE_INVALID: the earliest start (the start of the price in
       * force now; absent when none is) and the latest start a new price may have, ISO times. */
      earliest?: string;
      latest?: string;
    },
  ) {
    super(code);
    this.name = "AiServicesError";
  }
}
export interface AiServicesPort {
  setup(workspace: string, signal?: AbortSignal): Promise<ProviderSetup>;
  connections(workspace: string, signal?: AbortSignal): Promise<Connections>;
  testKey(
    workspace: string,
    input: { kind: string; key: string },
  ): Promise<z.infer<typeof keyTestSchema>>;
  addConnection(
    workspace: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      kind: string;
      key: string;
      name?: string;
      skipTest?: boolean;
    },
  ): Promise<z.infer<typeof connectionReceiptSchema>>;
  replaceKey(
    workspace: string,
    id: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      key: string;
      skipTest?: boolean;
    },
  ): Promise<z.infer<typeof connectionReceiptSchema>>;
  testConnection(
    workspace: string,
    id: string,
  ): Promise<z.infer<typeof connectionTestSchema>>;
  removeConnection(
    workspace: string,
    id: string,
    input: { expectedRevision: number; idempotencyKey: string },
  ): Promise<unknown>;
  models(
    workspace: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<ModelList>;
  currentDraft(workspace: string, signal?: AbortSignal): Promise<Draft | null>;
  draftFromModels(
    workspace: string,
    input: {
      baseRevision: number;
      assignments: Partial<Record<Job, Assignment>>;
      jobPolicy?: unknown;
    },
  ): Promise<Draft>;
  draftFromJson(
    workspace: string,
    input: { baseRevision: number; configuration: unknown; jobPolicy: unknown },
  ): Promise<Draft>;
  discardDraft(workspace: string): Promise<unknown>;
  activate(
    workspace: string,
    id: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      confirmCancelRunning: boolean;
    },
  ): Promise<z.infer<typeof activationSchema>>;
  /** An owner's approval without a check: of a job in the open draft, or of a job's exact active revision. */
  approve(
    workspace: string,
    input:
      | { idempotencyKey: string; draftId: string; role: Job; reason: string }
      | {
          idempotencyKey: string;
          role: Job;
          revisionDigest: string;
          reason: string;
        },
  ): Promise<z.infer<typeof overrideReceiptSchema>>;
  /** Turns one job of the active setup off: learners lose it until it is turned on again. Older servers lack it. */
  turnOff?(
    workspace: string,
    input: { expectedRevision: number; idempotencyKey: string; role: Job },
  ): Promise<z.infer<typeof turnOffReceiptSchema>>;
  pricing(workspace: string, signal?: AbortSignal): Promise<AiPricing>;
  savePrice(
    workspace: string,
    input: PriceInput,
  ): Promise<z.infer<typeof priceReceiptSchema>>;
  saveCostSettings(
    workspace: string,
    input: {
      idempotencyKey: string;
      expectedRevision: number;
      requirePricing: boolean;
      acknowledgeConservativeCharge?: boolean;
    },
  ): Promise<z.infer<typeof costSettingsReceiptSchema>>;
  budgets(workspace: string, signal?: AbortSignal): Promise<Budgets>;
  saveBudget(
    workspace: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      scope: "workspace" | "default_enrollment";
      /** `default_enrollment` only: "unlimited" is "no limit per learner" and has no limits. */
      mode?: "limit" | "unlimited";
      limits?: { microUsd: number; tokens?: number };
      paidWorkApproved: boolean;
    },
  ): Promise<z.infer<typeof budgetReceiptSchema>>;
  /** What learners spend, for choosing a per-learner limit. Older servers lack it. */
  learnerSpend?: LearnerSpendPort["learnerSpend"];
  /** AI calls whose cost stayed unknown, and the owner's decision that settles one. Older servers lack them. */
  uncertainCalls?(
    workspace: string,
    signal?: AbortSignal,
  ): Promise<UncertainCalls>;
  settleUncertainCall?(
    workspace: string,
    ledgerId: string,
    input: SettleCallInput,
  ): Promise<z.infer<typeof settledCallSchema>>;
  evals(workspace: string, signal?: AbortSignal): Promise<EvalStatus>;
  qualityStatus(
    workspace: string,
    signal?: AbortSignal,
  ): Promise<QualityStatus>;
  startQualityCheck(
    workspace: string,
    input:
      | { idempotencyKey: string; draftId: string }
      | { idempotencyKey: string; target: "active"; role?: Job },
  ): Promise<QualityCheck>;
  qualityCheck(
    workspace: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<QualityCheck>;
  /** What each practice conversation of a finished check said (older servers have no such route). */
  qualityCheckDetails?(
    workspace: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<QualityDetails>;
  spend(
    workspace: string,
    period: "day" | "month",
    signal?: AbortSignal,
  ): Promise<SpendView>;
  setServiceKey(
    workspace: string,
    id: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      key: string | null;
    },
  ): Promise<z.infer<typeof serviceKeyReceiptSchema>>;
}

// ---- Money ----
/** Exact decimal USD (up to six places) to integer micro-USD; null when not a valid amount. */
export function parseUsd(value: string, max = 1_000_000_000): number | null {
  const text = value.trim().replace(/^\$/, "");
  if (!/^\d{1,7}(?:\.\d{1,6})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const micro = Number(
    BigInt(whole!) * 1000000n + BigInt(fraction.padEnd(6, "0")),
  );
  return micro <= max ? micro : null;
}
/** Micro-USD as an editable decimal: two places, more only when needed. */
export function usdInput(micro: number | string | null | undefined) {
  if (micro === null || micro === undefined || micro === "") return "";
  const value = BigInt(micro),
    whole = value / 1000000n,
    fraction = String(value % 1000000n)
      .padStart(6, "0")
      .replace(/0+$/, "");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

// ---- What is on ----
/** Check states of a job that is on but has no passing check or owner approval for the current checks. */
export const NEEDS_CHECK_STATUSES = [
  "stale",
  "not_evaluated",
  "not_covered",
  "failed",
] as const;
export type ActiveCheck = EvalStatus["roles"][number] & { role: Job };
/**
 * Jobs that are on and still need a quality check or an owner's approval (for example after an
 * upgrade brought new checks). They keep working; changing their model needs one of the two.
 */
export function activeNeedingCheck(evals: EvalStatus | null): ActiveCheck[] {
  return (evals?.roles ?? []).filter(
    (r): r is ActiveCheck =>
      (JOBS as readonly string[]).includes(r.role) &&
      (NEEDS_CHECK_STATUSES as readonly string[]).includes(r.status),
  );
}
export interface ActiveRole {
  role: Job;
  modelId: string;
  connectionId: string | null;
  remoteModel: string | null;
  mediaKind: "image" | "video" | null;
  /** The image model bound beside a video model (media only). */
  image: { modelId: string; remoteModel: string | null } | null;
}
function imageOf(
  models: { id?: unknown; remoteModel?: unknown }[],
  modelId: unknown,
): ActiveRole["image"] {
  if (typeof modelId !== "string") return null;
  const model = models.find((m) => m.id === modelId);
  return {
    modelId,
    remoteModel:
      typeof model?.remoteModel === "string" ? model.remoteModel : null,
  };
}
/** Jobs of the active configuration with their connection and model. */
export function activeRoles(configuration: unknown): ActiveRole[] {
  const value = configuration as {
    registry?: {
      models?: { id?: unknown; providerId?: unknown; remoteModel?: unknown }[];
    };
    roles?: Record<
      string,
      | {
          modelId?: unknown;
          mediaKind?: unknown;
          imageModel?: { modelId?: unknown };
        }
      | undefined
    >;
  } | null;
  const models = Array.isArray(value?.registry?.models)
    ? value!.registry!.models!
    : [];
  const result: ActiveRole[] = [];
  for (const role of JOBS) {
    const binding = value?.roles?.[role];
    if (!binding || typeof binding.modelId !== "string") continue;
    const model = models.find((m) => m.id === binding.modelId);
    result.push({
      role,
      modelId: binding.modelId,
      connectionId:
        typeof model?.providerId === "string" ? model.providerId : null,
      remoteModel:
        typeof model?.remoteModel === "string" ? model.remoteModel : null,
      mediaKind:
        binding.mediaKind === "image" || binding.mediaKind === "video"
          ? binding.mediaKind
          : null,
      image: imageOf(models, binding.imageModel?.modelId),
    });
  }
  return result;
}
/** A price block: one model of one connection, priced once for every job that uses it. */
export interface PriceGroup {
  key: string;
  connectionId: string | null;
  remoteModel: string;
  roles: Job[];
  modelIds: string[];
  priced: boolean;
}
export function priceGroups(
  active: ActiveRole[],
  draft: Draft | null,
  pricing: AiPricing | null,
): PriceGroup[] {
  const rows: {
    role: Job;
    modelId: string;
    connectionId: string | null;
    remoteModel: string | null;
    draftPriced?: boolean | null | undefined;
  }[] = draft
    ? draft.roles.flatMap((r) => [
        {
          role: r.role,
          modelId: r.modelId,
          connectionId: r.connectionId,
          remoteModel: r.remoteModel,
          draftPriced: r.priced,
        },
        // An image model beside a video model is priced on its own.
        ...(r.imageModelId
          ? [
              {
                role: r.role,
                modelId: r.imageModelId,
                connectionId: r.connectionId,
                remoteModel: r.imageRemoteModel ?? null,
                draftPriced: r.imagePriced,
              },
            ]
          : []),
      ])
    : active.flatMap((r) => [
        r,
        ...(r.image
          ? [
              {
                role: r.role,
                modelId: r.image.modelId,
                connectionId: r.connectionId,
                remoteModel: r.image.remoteModel,
              },
            ]
          : []),
      ]);
  const groups = new Map<string, PriceGroup>();
  for (const row of rows) {
    const remote = row.remoteModel ?? row.modelId,
      key = `${row.connectionId ?? ""}\u0000${remote}`;
    const model = pricing?.models.find((m) => m.modelId === row.modelId);
    const priced =
      !!model?.coverage.find((c) => c.role === row.role)?.priced ||
      (row.draftPriced ?? false);
    const group = groups.get(key) ?? {
      key,
      connectionId: row.connectionId,
      remoteModel: remote,
      roles: [],
      modelIds: [],
      priced: true,
    };
    group.roles.push(row.role);
    if (!group.modelIds.includes(row.modelId)) group.modelIds.push(row.modelId);
    group.priced = group.priced && priced;
    groups.set(key, group);
  }
  return [...groups.values()];
}

export type SectionId =
  "connections" | "models" | "prices" | "spending" | "check";
export type SectionState =
  | { tone: "ok"; pill: "working" | "done" | "noLearnerLimit" }
  | {
      tone: "warn";
      pill:
        | "notConnected"
        | "notTested"
        | "modelNeeded"
        | "waitingCheck"
        | "activeNeedsCheck"
        | "notOn"
        | "priceNeeded"
        | "spendingOff"
        | "learnerLimitNeeded";
      count?: number;
    }
  | { tone: "bad"; pill: "keyProblem"; count: number }
  | { tone: "idle"; pill: "nothingYet" };
export type Issue =
  | { section: "connections"; kind: "connect" }
  | { section: "connections"; kind: "keyProblem"; count: number }
  | { section: "models"; kind: "models"; count: number }
  | { section: "models"; kind: "notOn" }
  | { section: "check"; kind: "check"; count: number }
  | { section: "prices"; kind: "prices"; count: number }
  | { section: "spending"; kind: "spending" }
  | { section: "spending"; kind: "learnerLimit" };
export interface PageStatus {
  /** Whether learners get AI help now: judged on the active setup only, never on a draft. */
  on: boolean;
  sections: Record<SectionId, SectionState>;
  /** While off: what is still missing before AI services are on (draft steps included). */
  issues: Issue[];
  /**
   * While on: what a saved draft still needs before it replaces the models that are on (a quality
   * check, a price, turning it on). Learners keep the active models meanwhile.
   */
  pending: Issue[];
}
/**
 * What the page says: per section a status, and for the page the list of what is still missing
 * before AI services are on (each with the section that fixes it). "On" is the active setup's
 * state: a draft waiting for a check or a price never turns AI services off, it is listed in
 * `pending` instead.
 */
export function pageStatus(input: {
  connections: Connections;
  setup: ProviderSetup;
  draft: Draft | null;
  pricing: AiPricing | null;
  budgets: Budgets | null;
  evals?: EvalStatus | null;
}): PageStatus {
  const issues: Issue[] = [];
  const list = input.connections.connections;
  const problems = list.filter(
    (c) =>
      c.keyStatus === "rejected" ||
      c.keyStatus === "unreachable" ||
      !c.keyStored,
  ).length;
  let connections: SectionState;
  if (!list.length) {
    connections = { tone: "warn", pill: "notConnected" };
    issues.push({ section: "connections", kind: "connect" });
  } else if (problems) {
    connections = { tone: "bad", pill: "keyProblem", count: problems };
    issues.push({
      section: "connections",
      kind: "keyProblem",
      count: problems,
    });
  } else if (list.every((c) => c.keyStatus === "untested"))
    connections = { tone: "warn", pill: "notTested" };
  else connections = { tone: "ok", pill: "working" };

  const active = activeRoles(input.setup.configuration);
  const draft = input.draft;
  // Learners lose AI help only when the active setup lacks something; the draft's steps don't count.
  let activeBroken = issues.length > 0;
  if (NEEDED_JOBS.some((role) => !active.some((a) => a.role === role)))
    activeBroken = true;
  const draftIssues: Issue[] = [];
  const missing = NEEDED_JOBS.filter(
    (role) =>
      !active.some((a) => a.role === role) &&
      !draft?.roles.some((d) => d.role === role),
  );
  let models: SectionState;
  if (missing.length) {
    models = { tone: "warn", pill: "modelNeeded", count: missing.length };
    issues.push({ section: "models", kind: "models", count: missing.length });
  } else if (draft && draft.waitingForCheck.length)
    models = { tone: "warn", pill: "waitingCheck" };
  else if (draft) {
    models = { tone: "warn", pill: "notOn" };
    draftIssues.push({ section: "models", kind: "notOn" });
  } else models = { tone: "ok", pill: "done" };

  let check: SectionState;
  if (draft && draft.waitingForCheck.length) {
    check = {
      tone: "warn",
      pill: "waitingCheck",
      count: draft.waitingForCheck.length,
    };
    draftIssues.push({
      section: "check",
      kind: "check",
      count: draft.waitingForCheck.length,
    });
  } else if (activeNeedingCheck(input.evals ?? null).length)
    // Jobs that are on keep working: a warning on the section, not a reason AI services are off.
    check = {
      tone: "warn",
      pill: "activeNeedsCheck",
      count: activeNeedingCheck(input.evals ?? null).length,
    };
  else if (!active.length && !draft)
    check = { tone: "idle", pill: "nothingYet" };
  else check = { tone: "ok", pill: "done" };

  const groups = priceGroups(active, draft, input.pricing).filter((g) =>
    g.roles.some((r) => r !== "media"),
  );
  const unpriced = groups.filter((g) => !g.priced).length;
  let prices: SectionState;
  if (!groups.length) prices = { tone: "idle", pill: "nothingYet" };
  else if (unpriced) {
    prices = { tone: "warn", pill: "priceNeeded", count: unpriced };
    draftIssues.push({ section: "prices", kind: "prices", count: unpriced });
  } else prices = { tone: "ok", pill: "done" };
  // The models that are on need their prices; a draft's unpriced model waits with the draft.
  if (
    priceGroups(active, null, input.pricing).some(
      (g) => g.roles.some((r) => r !== "media") && !g.priced,
    )
  )
    activeBroken = true;

  const total = Number(input.budgets?.workspace.limit_micro_usd ?? 0),
    perLearner = Number(input.budgets?.defaultEnrollment.limit_micro_usd ?? 0),
    mode = learnerLimitMode(input.budgets);
  let spending: SectionState;
  if (!total) {
    spending = { tone: "warn", pill: "spendingOff" };
    issues.push({ section: "spending", kind: "spending" });
  } else if (mode === "unlimited")
    // A deliberate choice, not a problem: the workspace total still caps spending.
    spending = { tone: "ok", pill: "noLearnerLimit" };
  else if (!perLearner) {
    spending = { tone: "warn", pill: "learnerLimitNeeded" };
    issues.push({ section: "spending", kind: "learnerLimit" });
  } else spending = { tone: "ok", pill: "done" };
  if (issues.some((i) => i.section === "spending")) activeBroken = true;
  if (activeBroken) {
    // Off: every step, in page order, including the draft's (they are the way to turn it on).
    const order: SectionId[] = [
      "connections",
      "models",
      "check",
      "prices",
      "spending",
    ];
    const all = [...issues, ...draftIssues].sort(
      (a, b) => order.indexOf(a.section) - order.indexOf(b.section),
    );
    return {
      on: false,
      sections: { connections, models, prices, spending, check },
      issues: all,
      pending: [],
    };
  }
  return {
    on: true,
    sections: { connections, models, prices, spending, check },
    issues: [],
    pending: draftIssues,
  };
}
export {
  evalStatusSchema,
  overrideReceiptSchema,
  providerSetupSchema,
  keyTestSchema,
  priceReceiptSchema,
  costSettingsReceiptSchema,
};
export type { EvalStatus, PricingView, ProviderSetup, PriceInput };
