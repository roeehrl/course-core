import type { Assessment, ConfidenceCapture, GateDecisionStatus, NextAction } from "@course-core/sdk";
import type { LearnerCourse } from "@course-core/sdk/compiler";
import type { Profile } from "../domain/types";
import type { ClosureReport } from "./policyClient";
import { useEffect } from "react";
import { englishTranslator, useT, type MessageKey, type Translate } from "../i18n";
import { randomId, randomTraceparent } from "./webCrypto";

/** What every learner-visible question may carry: "I don't know" is offered unless the author
 * turned it off, and confidence is captured only when the item declares a scale. */
interface QuestionCommon {
  id: string; prompt: string; allowAbstain?: boolean; confidence?: ConfidenceCapture;
  /** Hints, easiest first. Not sent by the API until the SDK declares hints. */
  hints?: readonly string[];
}
export type Criterion = { id: string; description: string; required: boolean };
export type Question = QuestionCommon & (
  | { type: "choice"; options: { id: string; text: string }[] }
  | { type: "numeric" | "prediction"; unit?: string }
  | { type: "trace"; steps: { id: string; prompt: string }[] }
  | Pick<Extract<Assessment, { type: "code" }>, "type" | "language" | "starterCode">
  | Pick<Extract<Assessment, { type: "code_repair" }>, "type" | "language" | "starterCode">
  | { type: "rubric" | "counterexample" | "experiment_design" | "teach_back"; criteria: Criterion[] });
/** A sentence of a gate decision as a message code with parameters (see the API's gates.ts). */
export interface GateMessage { code: string; params?: Record<string, string | number | string[]>; detail?: GateMessage }
export interface GateMessages { reason: GateMessage; criteria: Record<string, GateMessage>; actions: (GateMessage | null)[] }
/** A server gate decision as the lesson shows it. The server recomputes it at every advance. */
export interface GateView {
  passed: boolean;
  objectives: { id: string; families: string[]; required: number; passed: boolean }[];
  status?: GateDecisionStatus;
  gateId?: string;
  gateVersion?: string;
  learnerVisibleReason?: string;
  criterionResults?: { criterionId: string; kind?: string; met: boolean | "pending"; reason: string }[];
  nextActions?: NextAction[];
  /** The same reason, criteria and next steps as message codes, shown in the learner's language. */
  messages?: GateMessages | null;
  decisionId?: string | null;
  /** The learner's latest request for a staff review of this gate. */
  review?: { requestId: string; state: "open" | "upheld" | "exception_granted"; reviewerNote: string | null; requestedAt: string; decidedAt: string | null } | null;
  /** A standing staff exception: the learner may advance although the decision is not ready. */
  exception?: { requestId: string; grantedAt: string | null } | null;
}
export interface Challenge {
  challengeId: string;
  episodeId: string;
  question: Question;
  independentEligible: boolean;
  mode: string;
  expiresAt?: string;
  /** Why the question counts as practice: help from the companion, a hint or the explanation, a
   * fresh question, or a question seen before. Null or absent when it counts, or when the reason
   * was not recorded (older questions). */
  practiceReason?: "companion" | "hint" | "solution" | "fresh_question" | "seen_before" | null;
}
export interface ClosedRecordNotice {
  evidenceId: string;
  assessmentId: string;
  objectiveId: string;
  reason: string | null;
  withdrawnAt: string;
}
/** The move offered to a learner with personal changes (course version moves). Lesson titles are course text. */
export interface CourseVersionOffer {
  moveId: string;
  offeredAt: string;
  fromVersion: string;
  toVersion: string;
  personalChanges: { count: number; items: { episodeId: string; title: string; kind: string }[] };
  keeps: { lessons: number; checkpointsCarried: number; checkpointsAgain: number; removed: number };
}
export interface ReadingPreview {
  episodeId: string;
  title: string;
  blocks: { id: string; markdown: string }[];
}
export interface ServerSnapshot {
  enrollmentId: string;
  revision: number;
  profile: Profile;
  courseDigest: string;
  planRevision?:number;
  adaptationRequirements?: { episodeId: string; blockId: string; classification: "required" | "optional"; insertedEpisode?: boolean }[];
  recovery?:{episodeId:string;required:true;readAhead?:ReadingPreview|null;freshCheck:{objectiveId:string;familyId:string;plannedMinutes:number;additionalEpisodes:number}|null}[];
  status: string;
  complete: boolean;
  closureReport?: ClosureReport | null;
  /** Evidence withdrawn after the course closed (for example a defective item). The course is
   * not reopened; the closure report stays as it was recorded. */
  closedRecordNotices?: ClosedRecordNotice[];
  /** Staff recently moved this learner to the course version they are on now; null or absent otherwise. */
  courseVersionNotice?: {
    id: string;
    fromVersion: string;
    toVersion: string;
    movedAt: string;
    /** Checkpoints passed on the earlier version that carried over unchanged. */
    carriedCheckpoints?: number;
    /** The move set the learner's personal changes aside: they accepted it, or staff moved them anyway. */
    personalChanges?: "accepted" | "forced" | null;
    personalChangesArchived?: number;
  } | null;
  /** A newer version the learner may move to by dropping their personal changes; null or absent otherwise. */
  courseVersionOffer?: CourseVersionOffer | null;
  nextEpisodeId: string | null;
  course: LearnerCourse;
  inaccessibleEpisodeIds: string[];
  /** The research-study version in force, when the learner joined one; null or absent otherwise. */
  studyArm?: { label: string; behaviour: "fixed" | "chat_only" | "supervisor"; companion: boolean; supervision: boolean; measuresUsability?: boolean } | null;
  activeChallenges: Challenge[];
  /** Per lesson, how many of its check's answers counted (on your own) and how many were practice. */
  checkSummaries?: Readonly<Record<string, { own: number; practice: number }>>;
  lessons: {
    id: string;
    status: "available" | "locked" | "completed" | "placed";
    completedBlockIds: string[];
    gate: null | GateView;
  }[];
}
/** API error codes this client explains, each with an `apiClient.error.<CODE>` message. */
const EXPLAINED_CODES = new Set([
  "UNAUTHENTICATED",
  "ADAPTATION_NOT_AT_SAFE_BOUNDARY",
  "PENDING_CHANGE_RESOLVED",
  "LOGIN_CODE_INVALID",
  "LOGIN_CODES_DISABLED",
  "LOGIN_FAILED",
  "LOGIN_THROTTLED",
  "AUTH_BUSY",
  "PASSWORD_POLICY",
  "PASSWORD_UNCHANGED",
  "PASSWORD_CHANGE_REQUIRED",
  "CURRENT_PASSWORD_INCORRECT",
  "PASSWORD_NOT_SET",
  "PASSKEY_FAILED",
  "PASSKEY_CHALLENGE_INVALID",
  "PASSKEY_REGISTRATION_FAILED",
  "PASSKEY_ALREADY_REGISTERED",
  "PASSKEY_LIMIT",
  "PASSKEY_NOT_FOUND",
  "PASSKEY_NAME_INVALID",
  "PASSKEYS_UNAVAILABLE",
  "REAUTHENTICATION_REQUIRED",
  "STALE_REVISION",
  "EVIDENCE_REQUIRED",
  "GATE_NOT_READY",
  "GATE_DECISION_STALE",
  "GATE_DECISION_UNLINKED",
  "GATE_REVIEW_OPEN",
  "GATE_REVIEW_WINDOW_CLOSED",
  "GATE_REVIEW_NOT_OFFERED",
  "GATE_DECISION_NOT_REVIEWABLE",
  "GATE_EXCEPTION_GRANTED",
  "REVIEW_REASON_REQUIRED",
  "AGENT_AUTHORED_ANSWER",
  "ABSTAIN_NOT_ALLOWED",
  "INVALID_CONFIDENCE",
  "ASSESSMENT_HELP_CONSENT_REQUIRED",
  "CHALLENGE_EXPIRED",
  "PENDING_CORRUPT",
  "NETWORK_UNCERTAIN",
  "READ_TIMEOUT",
  "COVERAGE_REQUIRED",
  "FRESH_EVIDENCE_ITEM_REQUIRED",
  "ATTEMPT_LIMIT_REACHED",
  "RETRY_COOLDOWN",
  "DEADLINE_REACHED",
  "PREREQUISITE_NOT_READY",
  "EVALUATOR_NOT_CONFIGURED",
  "CODE_EVALUATOR_UNAVAILABLE",
  "CODE_SANDBOX_SETUP_SLOW",
  "CODE_LANGUAGE_UNAVAILABLE",
  "CODE_FIXTURE_NOT_FOUND",
  "INVALID_CODE_SUBMISSION",
  "STALE_POLICY_REVISION",
  "STALE_OFFER",
  "TERMS_CHANGED",
  "OFFER_EXPIRED",
  "INVALID_OFFER_STATE",
  "CONSENT_REQUIRED",
  "ACCESS_CLOSED",
  "HELP_BUDGET_EXHAUSTED",
  "PENDING_UNCERTAIN",
]);
/** The translator `CourseApiError.message` reads at the moment it is read. The host sets it
 * to the UI locale (`useApiErrorLocale`); otherwise messages are English. */
let activeTranslate: Translate | undefined;
export function setApiErrorTranslator(t: Translate | undefined) {
  activeTranslate = t;
}
/** Keeps `CourseApiError.message` in the current UI locale while the calling component is mounted. */
export function useApiErrorLocale() {
  const t = useT();
  activeTranslate = t;
  useEffect(() => {
    activeTranslate = t;
    return () => {
      if (activeTranslate === t) activeTranslate = undefined;
    };
  }, [t]);
}
/** The UI translator set by the host, or English: for messages built outside React. */
export function activeTranslator(): Translate {
  return activeTranslate ?? englishTranslator().t;
}
/** The learner-facing explanation of an API error code, in the translator's locale. Learner-safe
 * details make it specific: how many graded attempts a check allows, or when the next may start. */
export function apiErrorMessage(code: string, t: Translate = activeTranslator(), details?: Record<string, unknown>) {
  if (code === "ATTEMPT_LIMIT_REACHED" && typeof details?.limit === "number")
    return t("apiClient.error.ATTEMPT_LIMIT_REACHED.count", { count: details.limit });
  if (code === "RETRY_COOLDOWN" && typeof details?.retryAt === "string" && Number.isFinite(Date.parse(details.retryAt)))
    return t("apiClient.error.RETRY_COOLDOWN.at", { when: new Date(details.retryAt) });
  return EXPLAINED_CODES.has(code)
    ? t(`apiClient.error.${code}` as MessageKey)
    : t("apiClient.error.generic");
}
/** A Retry-After header in seconds: a number of seconds or an HTTP date (RFC 9110 §10.2.3). */
export function retryAfterSeconds(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : undefined;
}

export class CourseApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** Learner-safe facts from the server, such as a refused gate's next actions. */
    readonly details?: Record<string, unknown>,
  ) {
    super();
    // Read on access, so a message shown after a language change is in the new language.
    Object.defineProperty(this, "message", {
      get: () => apiErrorMessage(code, activeTranslator(), details),
      configurable: true,
      enumerable: false,
    });
  }
}
/** True for a request the app (or the page being left) cancelled on purpose:
 * nothing failed, so callers show no error for it. */
export function isAbortError(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}
function abortError() {
  // i18n-ignore: AbortError marker, callers show nothing for it
  const error = new Error("Request cancelled");
  error.name = "AbortError";
  return error;
}
/** Leaving the page (reload or navigation) cancels the app's reads cleanly.
 * Panels refresh in the background; a read the browser itself has to cancel, or
 * one started after navigation begins, is reported by WebKit as "Fetch API cannot
 * load … due to access control checks" although the app handles the failure.
 * From `beforeunload` on, reads are aborted as an ordinary AbortError instead and
 * new ones are not sent. Writes are untouched: the pending-command record already
 * resolves an interrupted write after the reload. If the page stays (a cancelled
 * navigation, or a restore from the back/forward cache), the next interaction or
 * `pageshow` re-enables reads. */
const departure = (() => {
  let controller = new AbortController();
  const target = typeof window === "undefined" ? undefined : window;
  if (typeof target?.addEventListener === "function") {
    const rearm = () => {
      if (controller.signal.aborted) controller = new AbortController();
    };
    target.addEventListener("beforeunload", () => controller.abort());
    // Mobile Safari often skips beforeunload; pagehide is its reliable signal.
    target.addEventListener("pagehide", () => controller.abort());
    target.addEventListener("pageshow", rearm);
    target.addEventListener("pointerdown", rearm, true);
    target.addEventListener("keydown", rearm, true);
  }
  return { signal: () => controller.signal };
})();
/** Aborts when the page starts to leave (see `departure`); for long-lived reads
 * such as the event stream that do not go through `request`. */
export const pageDepartureSignal = () => departure.signal();
/** One signal that aborts when either input does; `release` detaches it from
 * the long-lived page signal once the request settles. */
function eitherSignal(a: AbortSignal | undefined, b: AbortSignal) {
  const both = new AbortController(), stop = () => both.abort();
  a?.addEventListener("abort", stop, { once: true });
  b.addEventListener("abort", stop, { once: true });
  if (a?.aborted) both.abort();
  return {
    signal: both.signal,
    release: () => {
      a?.removeEventListener("abort", stop);
      b.removeEventListener("abort", stop);
    },
  };
}
/** A read that has not answered after this long fails with READ_TIMEOUT instead of
 * leaving the page waiting. Writes have no client timeout: a write may already have
 * been received, so it stays pending and is confirmed through its saved record. */
export const READ_TIMEOUT_MS = 20_000;
/** Reported in the event envelope; keep equal to app.json's expo.version. */
export const LEARNER_APP_VERSION = "0.1.0";
export function createCourseApi(
  options: {
    fetch?: typeof fetch;
    csrf?: () => string;
    pending?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    accountId?: string;
    onStorageUnavailable?: () => void;
    readTimeoutMs?: number;
  } = {},
) {
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const csrf =
    options.csrf ??
    (() =>
      typeof document === "undefined"
        ? ""
        : (document.cookie
            .split("; ")
            .find((value) => value.startsWith("course_csrf="))
            ?.slice("course_csrf=".length) ?? ""));
  type Pending = {
    semantic: string;
    idempotencyKey: string;
    expectedRevision: number;
    /** What the page showed for the request (the question an answer was for), so a request
     * replayed after a reload can be shown where it belongs. Never sent. */
    shown?: unknown;
  };
  const memory = new Map<string, Pending | null>();
  const recovered = new Map<
    string,
    { action: string; data: Record<string, unknown>; result: unknown; shown?: unknown }
  >();
  let warned = false;
  function warnStorage() {
    if (!warned) {
      warned = true;
      options.onStorageUnavailable?.();
    }
  }
  const pendingKey = (id: string) =>
    // i18n-ignore: storage key
    `course:pending:${options.accountId ?? "current"}:${id}`;
  /** Keys whose latest record could not be written to storage: this page's
   * memory is then the only, and authoritative, copy. */
  const unsaved = new Set<string>();
  function readPending(key: string): Pending | null {
    // Storage is shared with this account's other tabs (and survives a closed
    // tab), so it is read every time; memory is only the fallback.
    if (!options.pending || unsaved.has(key)) return memory.get(key) ?? null;
    let raw: string | null = null;
    try {
      raw = options.pending.getItem(key);
    } catch {
      warnStorage();
      return memory.get(key) ?? null;
    }
    if (!raw) {
      memory.delete(key);
      return null;
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new CourseApiError("PENDING_CORRUPT", 0);
    }
    const p = value as Pending | null;
    if (
      !p ||
      typeof p.semantic !== "string" ||
      typeof p.idempotencyKey !== "string" ||
      p.idempotencyKey.length < 8 ||
      !Number.isSafeInteger(p.expectedRevision) ||
      p.expectedRevision < 0
    )
      throw new CourseApiError("PENDING_CORRUPT", 0);
    memory.set(key, p);
    return p;
  }
  let clientSequence = 0;
  function writePending(key: string, value: Pending | null) {
    memory.set(key, value);
    try {
      if (value) options.pending?.setItem(key, JSON.stringify(value));
      else options.pending?.removeItem(key);
      unsaved.delete(key);
    } catch {
      unsaved.add(key);
      warnStorage();
    }
    if (!options.pending) warnStorage();
  }
  async function request<T>(
    url: string,
    method = "GET",
    payload?: unknown,
    transport: { signal?: AbortSignal; keepalive?: boolean } = {},
  ): Promise<T> {
    const leaving = method === "GET" ? departure.signal() : undefined;
    if (leaving?.aborted) throw abortError();
    const combined = leaving ? eitherSignal(transport.signal, leaving) : undefined;
    // Reads give up after READ_TIMEOUT_MS so a stalled connection ends in a clear message.
    const deadline = leaving ? new AbortController() : undefined;
    const timer = deadline
      ? setTimeout(() => deadline.abort(), options.readTimeoutMs ?? READ_TIMEOUT_MS)
      : undefined;
    const timed = deadline && combined ? eitherSignal(combined.signal, deadline.signal) : undefined;
    const signal = timed?.signal ?? combined?.signal ?? transport.signal;
    try {
      return await send<T>(url, method, payload, signal, transport.keepalive);
    } catch (error) {
      if (deadline?.signal.aborted && !leaving?.aborted && !transport.signal?.aborted)
        throw new CourseApiError("READ_TIMEOUT", 0);
      throw error;
    } finally {
      clearTimeout(timer);
      timed?.release();
      combined?.release();
    }
  }
  /** `keepalive` lets a small report (for example "left this part") finish while the page unloads. */
  async function send<T>(url: string, method: string, payload: unknown, signal: AbortSignal | undefined, keepalive?: boolean): Promise<T> {
    let response: Response;
    // Event envelope facts for the learning events this request may record (advisory; see event-envelope.ts).
    const envelope: Record<string, string> =
      method === "GET"
        ? {}
        : {
            "X-Course-Platform": "web",
            "X-Course-App-Version": LEARNER_APP_VERSION,
            "X-Course-Client-Sequence": String(++clientSequence),
            "X-Course-Occurred-At": new Date().toISOString(),
          };
    try {
      response = await fetcher(url, {
        method,
        signal,
        credentials: "same-origin",
        cache: "no-store",
        ...(keepalive ? { keepalive: true } : {}),
        redirect: "error",
        headers: {
          Accept: "application/json",
          ...(payload === undefined
            ? {}
            : { "Content-Type": "application/json" }),
          ...(method === "GET" ? {} : { "X-CSRF-Token": csrf() }),
          ...envelope,
          traceparent: randomTraceparent(),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
    } catch {
      if (signal?.aborted) throw abortError();
      throw new CourseApiError("NETWORK_UNCERTAIN", 0);
    }
    const data = await response.json().catch(() => null);
    if (signal?.aborted && data === null) throw abortError();
    if (!response.ok) {
      const details: Record<string, unknown> | undefined = data?.details && typeof data.details === "object" ? data.details : undefined;
      // A rate limit (the server's, or a proxy's in front of it) says when to ask again in its
      // Retry-After header; the body's own figure wins when it has one.
      const retryAfter = response.status === 429 ? retryAfterSeconds(response.headers?.get?.("Retry-After") ?? null) : undefined;
      throw new CourseApiError(
        typeof data?.error === "string" ? data.error : "UNAVAILABLE",
        response.status,
        retryAfter !== undefined && details?.retryAfter === undefined && details?.retryAfterSeconds === undefined
          ? { ...details, retryAfterSeconds: retryAfter }
          : details,
      );
    }
    if (!data || typeof data !== "object")
      throw new CourseApiError("INVALID_RESPONSE", 502);
    return data as T;
  }
  async function command<T>(
    snapshot: ServerSnapshot,
    action: string,
    data: Record<string, unknown>,
    { shown }: { shown?: unknown } = {},
  ): Promise<T> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/.test(action))
      throw new CourseApiError("INVALID_ACTION", 400);
    const semantic = JSON.stringify({ action, data }),
      // i18n-ignore: storage key
      storageKey = `course:pending:${options.accountId ?? "current"}:${snapshot.enrollmentId}`;
    let pending: Pending | undefined;
    const previous = readPending(storageKey);
    if (
      previous &&
      typeof previous.semantic === "string" &&
      typeof previous.idempotencyKey === "string" &&
      Number.isSafeInteger(previous.expectedRevision)
    ) {
      if (previous.semantic !== semantic)
        throw new CourseApiError("PENDING_UNCERTAIN", 0);
      pending = previous;
    }
    pending ??= {
      semantic,
      idempotencyKey: randomId(),
      expectedRevision: snapshot.revision,
      ...(shown !== undefined ? { shown } : {}),
    };
    writePending(storageKey, pending);
    try {
      const result = await request<T>(
        `/api/enrollments/${encodeURIComponent(snapshot.enrollmentId)}/${action}`,
        "POST",
        {
          ...data,
          expectedRevision: pending.expectedRevision,
          idempotencyKey: pending.idempotencyKey,
        },
      );
      writePending(storageKey, null);
      return result;
    } catch (error) {
      if (
        error instanceof CourseApiError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        writePending(storageKey, null);
      }
      throw error;
    }
  }
  async function resumePending(enrollmentId: string) {
    const previous = readPending(pendingKey(enrollmentId));
    if (!previous) return;
    let operation: { action: string; data: Record<string, unknown> };
    try {
      operation = JSON.parse(previous.semantic);
    } catch {
      throw new CourseApiError("PENDING_CORRUPT", 0);
    }
    if (
      !operation ||
      typeof operation.action !== "string" ||
      !operation.data ||
      typeof operation.data !== "object" ||
      Array.isArray(operation.data)
    )
      throw new CourseApiError("PENDING_CORRUPT", 0);
    try {
      const result = await command(
        { enrollmentId, revision: previous.expectedRevision } as ServerSnapshot,
        operation.action,
        operation.data,
      );
      recovered.set(enrollmentId, { ...operation, result, ...(previous.shown !== undefined ? { shown: previous.shown } : {}) });
    } catch (error) {
      if (!(
        error instanceof CourseApiError &&
        error.status >= 400 &&
        error.status < 500
      ))
        throw error;
    }
  }
  /** A best-effort POST of an empty body that may outlive the page (keepalive): no retry, no
   * pending record and no result. For reports such as "the learner left" whose loss the server
   * covers on its own (a study session also ends after a quiet period). */
  function notify(url: string): Promise<void> {
    try {
      return fetcher(url, {
        method: "POST",
        keepalive: true,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-CSRF-Token": csrf() },
        body: "{}",
      }).then(
        () => undefined,
        () => undefined,
      );
    } catch {
      // The page is going away; nothing to report to.
      return Promise.resolve();
    }
  }
  return {
    request,
    command,
    notify,
    resumePending,
    hasPending: (enrollmentId: string) =>
      Boolean(readPending(pendingKey(enrollmentId))),
    /** The action of the saved, unconfirmed request (for wording only), or null. */
    pendingAction: (enrollmentId: string): string | null => {
      const pending = readPending(pendingKey(enrollmentId));
      if (!pending) return null;
      try {
        const action = (JSON.parse(pending.semantic) as { action?: unknown }).action;
        return typeof action === "string" ? action : "";
      } catch {
        return "";
      }
    },
    takeRecovered: (enrollmentId: string) => {
      const result = recovered.get(enrollmentId);
      recovered.delete(enrollmentId);
      return result;
    },
    load: async (enrollmentId: string) => {
      await resumePending(enrollmentId);
      return request<ServerSnapshot>(
        `/api/enrollments/${encodeURIComponent(enrollmentId)}`,
      );
    },
  };
}
export type CourseApi = ReturnType<typeof createCourseApi>;
