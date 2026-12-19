import { serverMessageSchema } from "./serverMessages";
import { z } from "zod";
import type { ProviderSetupPort } from "./providerSetup";
import type { AiServicesPort } from "./aiServices";
import type { LearnerSpendPort } from "./learnerSpend";
import type { ProviderEvalPort } from "./providerEvals";
import type { ProviderCostPort } from "./providerCosts";
import type { ResearchAdminPort } from "./research";
import type { MediaAdminPort } from "./media";
import type { PeopleAdminPort } from "./people";
import type { LearnerDataPort } from "./learnerData";
import type { LearnerViewPort } from "./learnerView";
import type { HypothesisReadPort } from "./hypotheses";
import type { ReviewsPort } from "./reviews";
import type { GateReviewsPort } from "./gateReviews";
import type { ReleaseSafetyPort } from "./releaseSafety";
import type { CoursePackagePort } from "./coursePackages";
import type { CourseUpdatesPort } from "./courseUpdates";
import type { VersionMovesPort } from "./versionMoves";
import type { AuditPort, OverviewPort } from "./overview";
import type { PlacementAdminPort } from "./placementAdmin";
import type { SupervisionPort } from "./supervision";
import type { StudiesPort } from "./studies";
import type { EvidenceDisputesPort } from "./evidenceDisputes";
import type { AssessmentAdminPort } from "./assessmentAdmin";
import type { AdminSectionsPort } from "./adminSections";
import type { ConceptMappingPort } from "./conceptMappings";
import {
  policiesSchema,
  retryLinksSchema,
  syncSchema,
  workflowSchema,
  type RunInspectorPort,
} from "./runInspector";
import type { RegradePort } from "./corrections";
import type {
  LearningPolicy,
  ExtensionRequest,
  ExtensionPreview,
  ExtensionProposal,
  ExtensionProposalResult,
  EnrollmentMutationContext,
} from "./policy";
export type * from "./policy";

const text = z.string().max(12000);
const id = z.string().min(1).max(200);
export const permissionSchema = z.enum([
  "course.write",
  "course.read",
  "release.review",
  "release.publish",
  "enrollment.write",
  "enrollment.read",
  "evidence.review",
  "extension.propose",
  "policy.read",
  "policy.write",
  "provider.configure",
  "run.inspect",
  "run.payload",
  "learner.view",
  "audit.read",
  "supervision.control",
  "supervision.requeue",
  "supervision.settings",
  "run.retry",
  "evidence.regrade",
  "study.read",
  "study.manage",
  "study.export",
  "audit.export",
]);
export type Permission = z.infer<typeof permissionSchema>;
export const profileSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  goal: z.string().max(2000),
  pace: z.enum(["gentle", "steady", "focused"]),
});
export type Profile = z.infer<typeof profileSchema>;
export const courseSummarySchema = z.object({
  id,
  title: text,
  description: text,
  workspaceId: id.optional(),
  workspaceTitle: text.optional(),
  role: text.optional(),
  /** Set when access comes from a course grant that ends at this time. */
  accessExpiresAt: z.string().max(64).optional(),
  /** The version new learners get; null when none is live yet. Older servers omit it. */
  liveVersion: text.nullable().optional(),
  /** Learners enrolled now (active or paused). Only for roles that read enrollments. */
  learners: z.number().int().nonnegative().optional(),
  /** When the course last changed (its newest version). Older servers omit it. */
  updatedAt: z.string().max(64).optional(),
});
export const sessionSchema = z.object({
  actor: z.object({
    id,
    name: text,
    role: z.enum([
      "administrator",
      "reviewer",
      "observer",
      "member",
      "owner",
      "admin",
      "author",
      "instructor",
    ]),
  }),
  courses: z.array(courseSummarySchema),
  /** Workspaces this person owns or administers. Older servers omit it. */
  workspaces: z
    .array(z.object({ id, title: text, role: z.enum(["owner", "admin"]) }))
    .max(50)
    .default([]),
  /** Operator deployment switches staff should know about. Older servers omit it. */
  deployment: z
    .object({
      /** ALLOW_INSECURE_ORIGINS: plain-http origins outside Tailscale are trusted. */
      insecureOriginsAllowed: z.boolean().default(false),
    })
    .optional(),
});
export type AdminSession = z.infer<typeof sessionSchema>;
export const releaseSchema = z.object({
  id,
  version: text,
  availableForNewLearners: z.boolean().optional(),
  state: z.enum([
    "draft",
    "pending_review",
    "approved",
    "published",
    "archived",
  ]),
  notes: text,
  createdAt: text,
  /** True while the server is still running this release's checks (a large course just
   * installed or changed): `checks` is empty until they finish. Review and publication run every
   * check on the server regardless. */
  checking: z.boolean().optional(),
  /** warning: passed, but a standing limit staff should read (never blocks review). */
  checks: z.array(
    z.object({
      /** Server checks carry a code (`releaseChecks.<code>.*`); demo and older checks carry text. */
      label: text.optional(),
      passed: z.boolean(),
      detail: text.optional(),
      warning: z.boolean().optional(),
      code: z.string().max(80).optional(),
      params: z.record(z.string(), z.string().max(2000)).optional(),
    }),
  ),
});
export type Release = z.infer<typeof releaseSchema>;
export const evidenceSchema = z.object({
  id,
  objective: text,
  summary: text,
  status: z.enum(["accepted", "pending_review", "rejected", "stale"]),
  version: text,
  rubricVersion: text,
  receiptId: text.nullable(),
  reviewable: z.boolean().optional(),
  /** The attempt behind this evidence, and whether a scoped regrade may act on it now. */
  attemptId: id.optional(),
  regradable: z.boolean().optional(),
  passed: z.boolean().optional(),
  independent: z.boolean().optional(),
});
export const enrollmentSchema = z.object({
  id,
  learnerRef: id,
  revision: z.number().int().positive().optional(),
  /** No name for an erased enrollment: the admin words it (domain/learnerName.ts). */
  profile: profileSchema.extend({ displayName: z.string().trim().max(100) }),
  releaseVersion: text,
  status: z.enum(["active", "paused", "completed", "closed", "erased"]),
  completed: z.number().int().nonnegative(),
  required: z.number().int().positive(),
  evidence: z.array(evidenceSchema),
  lessons: z
    .array(
      z.object({
        id,
        status: z.enum(["available", "locked", "completed", "placed"]),
      }),
    )
    .optional(),
  placement: z
    .object({
      state: z.enum(["declined", "in_progress", "finished", "accepted"]),
      stopReason: text.nullable(),
      exemptEpisodeIds: z.array(id),
      startEpisodeId: id.nullable(),
      items: z.number().int().nonnegative().nullable(),
    })
    .nullable()
    .optional(),
});
export type Enrollment = z.infer<typeof enrollmentSchema>;
export const providerSchema = z.object({
  id,
  name: text,
  description: text,
  capabilities: z.array(text),
  configuration: z.enum(["absent", "pending_review", "configured"]),
  verification: z.enum(["not_run", "failed", "verified"]),
  connectionLabel: text,
  environment: text,
  /** A role slot's runtime status code when no model is configured. */
  runtimeStatus: z.string().max(80).optional(),
  enabled: z.boolean().optional(),
  /** A metadata change request awaits server operator review. */
  requestPending: z.boolean().optional(),
});
export type Provider = z.infer<typeof providerSchema>;
/** A wording code and its values (services/api/src/admin-routes.ts), or older servers' English. */
const coded = z.union([
  text,
  z.object({
    code: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/),
    params: z.record(z.string(), z.union([text, z.number()])).optional(),
  }),
]);
export type CodedText = z.infer<typeof coded>;
export const runSummarySchema = z.object({
  id,
  /** The agent role that ran; the app names it. Older servers sent an English label. */
  role: z.string().max(40).optional(),
  label: text.optional(),
  status: z.enum([
    "pending_review",
    "blocked",
    "completed",
    "failed",
    "queued",
    "running",
    "waiting",
    "verifying",
    "ready",
    "applied",
    "cancelled",
    "budget_wait",
    "analyzing",
    "building",
    "evaluating",
    "needs_input",
    "follow_up_due",
  ]),
  startedAt: text,
  contextVersion: text,
  toolCalls: z.number().int().nonnegative(),
  providerAttempts: z.number().int().nonnegative().nullable().optional(),
  artifactCount: z.number().int().nonnegative(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;
/** Deliberate allowlist: no raw model traces, private reasoning or arbitrary HTML. */
export const runSchema = runSummarySchema.extend({
  /** Older servers' English summary; current servers send `outcome` codes. */
  summary: text.optional(),
  outcome: z
    .object({
      runtimeReason: z.string().max(80).optional(),
      refusal: z.string().max(80).optional(),
      refusalBy: z.enum(["host", "core"]).optional(),
    })
    .optional(),
  events: z.array(
    z.object({
      id,
      time: text,
      label: text,
      status: text,
      detail: text.optional(),
    }),
  ),
  context: z.array(
    z.object({
      id,
      /** What the reference is; the app words it from `facts`. */
      kind: z
        .enum([
          "provider_binding",
          "tool_receipts",
          "enrollment",
          "checkpoint_input",
        ])
        .optional(),
      facts: z.record(z.string(), z.union([text, z.number()])).optional(),
      label: text.optional(),
      version: text.optional(),
      source: text.optional(),
      visibility: text.optional(),
    }),
  ),
  decisions: z.array(
    z.object({
      id,
      tool: text,
      outcome: z.enum(["allowed", "denied", "pending_review"]),
      reasonCode: text,
      explanation: coded,
      inputSummary: coded,
      budgetUnits: z.number().nonnegative(),
    }),
  ),
  artifacts: z.array(
    z.object({
      id,
      /** How the app names the artifact with its ID; older servers sent `name`. */
      nameCode: z
        .enum([
          "research_candidate",
          "ended_without_output",
          "refused_output",
          "artifact",
        ])
        .optional(),
      name: text.optional(),
      mediaType: z.enum(["text/plain", "application/json"]),
      status: z.enum(["pending_review", "approved", "rejected"]),
      preview: text,
      provenance: text.optional(),
    }),
  ),
  /** Provider calls as identifiers and counts; never prompts, context or output. */
  providerCalls: z
    .array(
      z.object({
        operationId: text,
        state: z.enum(["in_flight", "completed", "not_started", "uncertain"]),
        failureCode: text.nullable(),
        providerId: text.nullable(),
        modelId: text.nullable(),
        operation: text.nullable(),
        inputCharacters: z.number().nullable(),
        requestedMaxOutputTokens: z.number().nullable(),
        attempts: z.array(
          z.object({
            attempt: z.number().nullable(),
            status: z.number().nullable(),
            outcome: text.nullable(),
            tokens: z.object({
              input: z.number().nullable(),
              output: z.number().nullable(),
              total: z.number().nullable(),
            }),
          }),
        ),
        startedAt: text,
        durationMs: z.number().nullable(),
      }),
    )
    .optional(),
  /** Teaching hypothesis changes this run made: identifiers and states only. */
  hypothesisChanges: z
    .array(
      z.object({
        hypothesisId: text,
        action: text,
        revision: z.number(),
        kind: text,
        status: text,
        pinnedByLearner: z.boolean(),
        templateId: text.nullable(),
        time: text,
      }),
    )
    .optional(),
  verification: z
    .object({
      verifier: text,
      verdict: z.enum(["verified", "rejected", "revoked"]),
      applicationKind: text,
      verifiedAt: text,
      applied: z.object({ kind: text, at: text }).nullable(),
    })
    .nullable()
    .optional(),
  /** Debug inspector views: the workflow graph, policies and budgets, client and sync state. */
  workflow: workflowSchema.optional(),
  policies: policiesSchema.optional(),
  sync: syncSchema.optional(),
  /** A staff retry runs as a new run; each names the other. */
  retry: retryLinksSchema.optional(),
  /** Always withheld here; only the audited reveal returns a payload. */
  payload: z.literal("withheld").optional(),
});
export type SupervisorRun = z.infer<typeof runSchema>;
export const workspaceSchema = z.object({
  course: courseSummarySchema.extend({
    /** Course-authored category text (demo data). The connected API sends `categoryCode` instead. */
    category: text.optional(),
    /** What kind of page this is, as a code the admin app words in the reader's language. */
    categoryCode: z.enum(["course_workspace"]).optional(),
    objectives: z.array(text),
  }),
  revision: id,
  role: text.optional(),
  permissions: z.array(permissionSchema),
  releases: z.array(releaseSchema),
  enrollments: z.array(enrollmentSchema),
  providers: z.array(providerSchema),
  runs: z.array(runSummarySchema),
  toolBudget: z
    .object({
      limit_micro_usd: z.string(),
      limit_tokens: z.string(),
      used_micro_usd: z.string(),
      used_tokens: z.string(),
    })
    .nullable()
    .optional(),
});
export type CourseWorkspace = z.infer<typeof workspaceSchema>;
export const mutationSchema = z.object({
  workspace: workspaceSchema,
  receipt: z.object({
    id,
    authority: z.enum(["demo", "server"]),
    outcome: z.enum(["saved", "pending_review", "reserved", "published"]),
  }),
  message: serverMessageSchema,
});
export type MutationResult = z.infer<typeof mutationSchema>;
export interface MutationContext {
  expectedRevision: string;
  idempotencyKey: string;
  targetRevision?: number;
}
export type ReleaseAction =
  "submit-review" | "approve" | "publish" | "activate" | "archive";
export type EvidenceDecision = { decision: "accept" | "reject"; note: string };
export type ProviderConfig = { connectionLabel: string; environment: string };
/** Presentation port. Parent adapters import released SDK contracts and map here. */
export interface AdminClient {
  providerSetup?: ProviderSetupPort;
  /** The "AI services" page (connections, drafts, prices, limits). Connected servers only. */
  aiServices?: AiServicesPort;
  /** What learners spend on AI, for staff who may view enrollments (also the demo). */
  learnerSpend?: LearnerSpendPort;
  providerEvals?: ProviderEvalPort;
  /** Operator model pricing and reserved-versus-actual spend. Absent in demos. */
  providerCosts?: ProviderCostPort;
  /** Source catalog, inspection, review and optional delivery. Absent in demos that do not model it. */
  research?: ResearchAdminPort;
  /** Generated media jobs: cost, provider operation, review and optional delivery. */
  media?: MediaAdminPort;
  /** Staff generation and review of lesson reading-part recordings. */
  speech?: import("./speech").SpeechAdminPort;
  /** Workspace membership administration. Server authorization governs every change. */
  people?: PeopleAdminPort;
  /** Owner/admin export and irreversible erasure of one enrollment's personal data. */
  learnerData?: LearnerDataPort;
  /** Owner/admin read-only, audited view of what one learner sees. */
  learnerView?: LearnerViewPort;
  /** Read-only teaching hypotheses, probe runs and trigger decisions for one enrollment. */
  teachingHypotheses?: HypothesisReadPort;
  /** Written-answer (rubric) review queue and decisions. */
  reviews?: ReviewsPort;
  /** Learner requests to look at a gate decision again: uphold, or grant an audited exception. */
  gateReviews?: GateReviewsPort;
  /** What needs attention on one course. */
  overview?: OverviewPort;
  /** Workspace audit log; payloads only for allowlisted staff and system events. */
  audit?: AuditPort;
  /** Placement settings, per-enrollment exemptions and overrides, quality counters. */
  placement?: PlacementAdminPort;
  /** Answer keys, rubrics and test answers of the course's questions, with test runs. */
  assessments?: AssessmentAdminPort;
  /** Pause, stop and resume one enrollment's AI supervision. */
  supervision?: SupervisionPort;
  /** Educational evaluation studies: setup, arm balance, consent counts and the research export. */
  studies?: StudiesPort;
  /** Learners' open disputes of their evidence (never their reasons): resolve by reviewing the evidence. */
  evidenceDisputes?: EvidenceDisputesPort;
  /** Admin sections the live release declares (SDK defineAdminSection), rendered from their schema. */
  adminSections?: AdminSectionsPort;
  /** Audited payload reveal, sandboxed replay, scoped retry and an enrollment's runs (inspector from the learner view). */
  runInspector?: RunInspectorPort;
  /** Scoped regrade of one attempt: a new decision linked to the one it supersedes. */
  regrade?: RegradePort;
  /** Staff-authored concept mappings between two courses (owners/admins of both may change them). */
  conceptMappings?: ConceptMappingPort;
  adaptationRuntime?(): Promise<{
    adapters: {
      id: string;
      kind: string;
      implementationDigest: string;
      authorization: string;
    }[];
  }>;
  adaptationRegistry?(releaseId: string): Promise<{
    registryRevision: number;
    configured: boolean;
    configurationDigest: string | null;
  }>;
  approveAdaptationRegistry?(
    releaseId: string,
    expectedRegistryRevision: number,
    configuration: unknown,
  ): Promise<{ registryRevision: number }>;
  readonly mode: "demo" | "connected";
  getSession(signal?: AbortSignal): Promise<AdminSession>;
  getCourse(courseId: string, signal?: AbortSignal): Promise<CourseWorkspace>;
  getRun(
    courseId: string,
    runId: string,
    signal?: AbortSignal,
  ): Promise<SupervisorRun>;
  updateCourse(
    courseId: string,
    input: { title: string; description: string },
    context: MutationContext,
  ): Promise<MutationResult>;
  createRelease(
    courseId: string,
    input: { version: string; notes: string; manifest?: unknown },
    context: MutationContext,
  ): Promise<MutationResult>;
  getReleaseManifest?(
    courseId: string,
    releaseId: string,
    signal?: AbortSignal,
  ): Promise<{ manifest: unknown; notes: string; editable: boolean }>;
  updateRelease?(
    courseId: string,
    releaseId: string,
    input: { manifest: unknown; notes: string },
    context: MutationContext,
  ): Promise<MutationResult>;
  transitionRelease(
    courseId: string,
    releaseId: string,
    action: ReleaseAction,
    context: MutationContext,
    /** Selecting an older release (rollback) needs the digest of its reviewed impact; publishing a
     * version lower than one already published needs confirmOlderVersion. */
    confirmation?: { impactDigest?: string; confirmOlderVersion?: true },
  ): Promise<MutationResult>;
  /** Rollback impact, release diff and defective items. Absent in demos. */
  releaseSafety?: ReleaseSafetyPort;
  /** Check a draft before saving, preview it as representative learners, and analyse who
   * publishing it affects. Absent in demos. */
  releaseEditing?: import("./releaseEditing").ReleaseEditingPort;
  /** Platform readiness, integrations, billed costs, audit export and policy history. Owners and
   * administrators only; absent in demos. */
  platform?: import("./platform").PlatformPort;
  /** The staff notification center (the bell): what needs attention now, with read state. */
  notifications?: import("./notifications").NotificationsPort;
  /** Install a course from a course-package file or public GitHub release. Absent in demos. */
  coursePackages?: CoursePackagePort;
  /** A course's update source, manual checks and automatic-update setting. Absent in demos. */
  courseUpdates?: CourseUpdatesPort;
  /** Move enrolled learners to a newer version of their course: preview, confirm, undo. */
  versionMoves?: VersionMovesPort;
  enroll(
    courseId: string,
    input: { learnerRef: string; profile: Profile; releaseId?: string },
    context: MutationContext,
  ): Promise<MutationResult>;
  updateProfile(
    courseId: string,
    enrollmentId: string,
    profile: Profile,
    context: MutationContext,
  ): Promise<MutationResult>;
  reviewEvidence(
    courseId: string,
    enrollmentId: string,
    evidenceId: string,
    input: EvidenceDecision,
    context: MutationContext,
  ): Promise<MutationResult>;
  getPolicy(
    enrollmentId: string,
    signal?: AbortSignal,
  ): Promise<LearningPolicy>;
  previewExtension(
    enrollmentId: string,
    input: ExtensionRequest,
    signal?: AbortSignal,
  ): Promise<ExtensionPreview>;
  proposeExtension(
    enrollmentId: string,
    input: ExtensionProposal,
    context: EnrollmentMutationContext,
  ): Promise<ExtensionProposalResult>;
  previewPolicyChange?(
    enrollmentId: string,
    scopes: unknown[],
    signal?: AbortSignal,
  ): Promise<import("./policy").PolicyMigrationPreview>;
  migratePolicy?(
    enrollmentId: string,
    input: { previewId: string; previewDigest: string; reason: string },
    context: EnrollmentMutationContext,
  ): Promise<import("./policy").PolicyMigrationResult>;
  /** Individual accommodation or approved pause, authorized separately from extension pools. */
  previewAccommodation?(
    enrollmentId: string,
    input: import("./policy").AccommodationRequest,
    signal?: AbortSignal,
  ): Promise<import("./policy").AccommodationPreview>;
  applyAccommodation?(
    enrollmentId: string,
    input: { previewId: string; previewDigest: string; reason: string },
    context: EnrollmentMutationContext,
  ): Promise<import("./policy").AccommodationResult>;
  requestProviderConfig(
    courseId: string,
    providerId: string,
    input: ProviderConfig,
    context: MutationContext,
  ): Promise<MutationResult>;
  /** Course policy settings for new enrollments, with a feasibility and DST preview. */
  getPolicySettings?(
    courseId: string,
    signal?: AbortSignal,
  ): Promise<import("./policyLedger").PolicySettingsView>;
  previewPolicySettings?(
    courseId: string,
    settings: import("./policyLedger").PolicySettings,
  ): Promise<import("./policyLedger").PolicySettingsView>;
  savePolicySettings?(
    courseId: string,
    input: {
      expectedRevision: number;
      settings: import("./policyLedger").PolicySettings;
      reason: string;
    },
  ): Promise<import("./policyLedger").PolicySettingsView>;
  /** Graded-attempt use per check under the enrollment's assessment policy. */
  getAssessmentAttempts?(
    enrollmentId: string,
    signal?: AbortSignal,
  ): Promise<import("./assessmentAttempts").AssessmentAttempts>;
  /** Owners and administrators: one more graded attempt at a check, with a reason. */
  grantAssessmentAttempt?(
    enrollmentId: string,
    input: { checkId: string; reason: string },
    context: EnrollmentMutationContext,
  ): Promise<import("./assessmentAttempts").AssessmentAttempts>;
  /** Administrator step for learner-accepted terms that also need admin approval. */
  approveExtension?(
    enrollmentId: string,
    offerId: string,
    context: EnrollmentMutationContext,
  ): Promise<import("./policyLedger").LedgerResult>;
  rejectExtension?(
    enrollmentId: string,
    offerId: string,
    reason: string,
    context: EnrollmentMutationContext,
  ): Promise<import("./policyLedger").LedgerResult>;
  /** Revocation, refund and exceptional grant: previewed, then applied with a reason. */
  previewLedgerAction?(
    enrollmentId: string,
    action: import("./policyLedger").LedgerAction,
  ): Promise<import("./policyLedger").LedgerPreview>;
  applyLedgerAction?(
    enrollmentId: string,
    action: import("./policyLedger").LedgerAction,
    input: { previewId: string; previewDigest: string; reason: string },
    context: EnrollmentMutationContext,
  ): Promise<import("./policyLedger").LedgerResult>;
  previewCohortMigration?(
    courseId: string,
    change: import("./policyLedger").CohortChange,
  ): Promise<import("./policyLedger").CohortPreview>;
  applyCohortMigration?(
    courseId: string,
    input: {
      migrationId: string;
      previewDigest: string;
      reason: string;
      acknowledgedShortenedGrantIds: string[];
    },
  ): Promise<import("./policyLedger").CohortResult>;
  /** Organization ceilings (the outermost policy level), previewed against every course. */
  getPolicyCeilings?(
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<import("./policyLevels").CeilingsView>;
  previewPolicyCeilings?(
    workspaceId: string,
    ceilings: import("./policyLevels").OrganizationCeilings,
  ): Promise<import("./policyLevels").CeilingsView>;
  savePolicyCeilings?(
    workspaceId: string,
    input: {
      expectedRevision: number;
      ceilings: import("./policyLevels").OrganizationCeilings;
      reason: string;
    },
  ): Promise<import("./policyLevels").CeilingsView>;
  /** Extension offers, accommodations and pool use across every learner of a course. */
  getAllowances?(
    courseId: string,
    view: "pending" | "all",
    signal?: AbortSignal,
  ): Promise<import("./policyLevels").Allowances>;
  /** One reviewed accommodation or outage adjustment for several learners at once. */
  previewAccommodationBatch?(
    courseId: string,
    input: import("./policyLevels").BatchRequest,
  ): Promise<import("./policyLevels").BatchPreview>;
  applyAccommodationBatch?(
    courseId: string,
    input: { batchId: string; previewDigest: string; reason: string },
  ): Promise<import("./policyLevels").BatchResult>;
  getAccommodationBatches?(
    courseId: string,
    signal?: AbortSignal,
  ): Promise<import("./policyLevels").Batches>;
}
