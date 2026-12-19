import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor, authService } from "./auth.js";
import { memberRole, permitRelease, workspaceRole } from "./course-access.js";
import { afterCommitTransaction, onCommit } from "./after-commit.js";
import { transaction, type Database } from "./database.js";
import { ApiError, requireCondition } from "./errors.js";
import { appendEvent } from "./events.js";
import { requireSameRequest } from "./erased-digests.js";
import { digestJson } from "./repository.js";
import { readRelease } from "./release-cache.js";
import { assertPolicyAction } from "./policy-adapter.js";
import { policyEpisodeId } from "./repository.js";
import { recordSpendEvents, type SpendEvent } from "./provider-costs.js";
import {
  googleSpeechSynthesizer,
  SPEECH_CREDENTIAL,
  SpeechProviderError,
  type SpeechSynthesizer,
} from "./google-speech.js";
import { displayTimings, lessonSpeechScript, timeSpokenWords } from "./lesson-speech-script.js";
import { speechLanguageCode, speechLocale } from "./lesson-speech-i18n.js";

/**
 * Stored narration for lesson reading parts. Staff generate and review a recording; learners
 * hear only an approved take, through same-origin authorized byte ranges. Listening never
 * records reading coverage or evidence. The speech key stays in the workspace vault.
 */
export { SPEECH_CREDENTIAL };

const idempotencyKey = z.string().regex(/^[A-Za-z0-9:_-]{8,200}$/);
const partId = z.string().regex(/^[a-z][a-z0-9._:-]{0,127}$/);
const generateSchema = z.strictObject({
  episodeId: partId,
  blockId: partId,
  idempotencyKey,
});
const reviewSchema = z.strictObject({
  decision: z.enum(["approved", "rejected"]),
  assetSha256: z.string().regex(/^[a-f0-9]{64}$/),
  rationale: z.string().trim().min(3).max(2000),
  findings: z.strictObject({ equations: z.boolean(), code: z.boolean(), names: z.boolean() }),
  idempotencyKey,
});
const priceSchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  idempotencyKey,
  microUsdPerMillionCharacters: z.number().int().min(1).max(1_000_000_000),
});

type CredentialLookup = (workspaceId: string) => Promise<string | undefined>;

export interface LessonSpeechOptions {
  credential?: CredentialLookup;
  synthesizer?: SpeechSynthesizer;
}

interface ReleaseRow {
  id: string;
  workspace_id: string;
  digest: string;
  status: string;
  learner_bundle: { locale?: unknown; chapters?: { episodes?: { id: string; blocks?: { id: string; type: string; markdown?: string }[] }[] }[] };
}

interface RecordingRow {
  id: string;
  workspace_id: string;
  release_id: string;
  course_digest: string;
  episode_id: string;
  block_id: string;
  locale: string;
  spoken_script: string;
  display_tokens: unknown;
  spoken_words: unknown;
  mime_type: string;
  byte_length: number;
  sha256: string;
  state: string;
  character_count: number;
  estimate_micro_usd: string;
  reserved_micro_usd: string;
  failure_code: string | null;
  created_at: Date;
  reviewed_at: Date | null;
}

const estimateOf = (characters: number, price: number) => Math.max(1, Math.ceil((characters * price) / 1_000_000));

function textPart(bundle: ReleaseRow["learner_bundle"], episodeId: string, blockId: string) {
  for (const chapter of bundle.chapters ?? []) {
    for (const episode of chapter.episodes ?? []) {
      if (episode.id !== episodeId) continue;
      const block = (episode.blocks ?? []).find((row) => row.id === blockId);
      requireCondition(block && block.type === "text" && typeof block.markdown === "string", "SPEECH_PART_NOT_FOUND", 404);
      return { markdown: block.markdown, locale: speechLocale(bundle.locale) };
    }
  }
  throw new ApiError(404, "SPEECH_PART_NOT_FOUND");
}

async function sendSpeechAudio(db: Database, recordingId: string, range: string | undefined, reply: FastifyReply) {
  const meta = (await db.query<{ mime_type: string; byte_length: number; sha256: string }>(
    "SELECT mime_type,byte_length,sha256 FROM lesson_speech_recordings WHERE id=$1 AND content IS NOT NULL",
    [recordingId],
  )).rows[0];
  requireCondition(meta, "SPEECH_NOT_FOUND", 404);
  const size = meta.byte_length;
  let start = 0, end = size - 1, partial = false;
  if (range) {
    const match = /^bytes=(\d{0,12})-(\d{0,12})$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    if (match[1]) { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
    else start = Math.max(0, size - Number(match[2]));
    if (start > end || start >= size) return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    partial = true;
  }
  const length = end - start + 1;
  const chunk = (await db.query<{ part: Buffer }>(
    "SELECT substring(content FROM $2 FOR $3) AS part FROM lesson_speech_recordings WHERE id=$1",
    [recordingId, start + 1, length],
  )).rows[0]!.part;
  reply.header("Content-Type", meta.mime_type).header("Accept-Ranges", "bytes").header("Content-Length", String(length))
    .header("ETag", `"${meta.sha256}"`).header("Content-Disposition", "inline").header("Cache-Control", "private, no-store");
  if (partial) reply.code(206).header("Content-Range", `bytes ${start}-${end}/${size}`);
  return reply.send(chunk);
}

export function createLessonSpeech(db: Database, options: LessonSpeechOptions = {}) {
  const synthesizer = options.synthesizer ?? googleSpeechSynthesizer();
  const credential = options.credential ?? (async () => undefined);

  async function releaseRow(releaseId: string) {
    const row = (await db.query<ReleaseRow>("SELECT id,workspace_id,digest,status,learner_bundle FROM course_releases WHERE id=$1", [releaseId])).rows[0];
    requireCondition(row, "RELEASE_NOT_FOUND", 404);
    return row;
  }

  async function command<T>(actor: Actor, workspaceId: string, key: string, digest: string, execute: (client: PoolClient) => Promise<T>) {
    return afterCommitTransaction(db, async (client) => {
      const old = (await client.query<{ request_digest: string; response: T }>(
        "SELECT request_digest,response FROM lesson_speech_commands WHERE workspace_id=$1 AND idempotency_key=$2",
        [workspaceId, key],
      )).rows[0];
      if (old) {
        requireSameRequest(old.request_digest, digest, "IDEMPOTENCY_CONFLICT");
        return { replayed: true as const, response: old.response };
      }
      const response = await execute(client);
      await client.query(
        "INSERT INTO lesson_speech_commands(workspace_id,idempotency_key,request_digest,actor_id,response) VALUES($1,$2,$3,$4,$5)",
        [workspaceId, key, digest, actor.id, JSON.stringify(response)],
      );
      return { replayed: false as const, response };
    });
  }

  async function priceOf(client: Database | PoolClient, workspaceId: string) {
    return (await client.query<{ micro_usd_per_million_characters: string; revision: number }>(
      "SELECT micro_usd_per_million_characters,revision FROM lesson_speech_prices WHERE workspace_id=$1",
      [workspaceId],
    )).rows[0];
  }

  async function list(actor: Actor, releaseId: string) {
    const release = await releaseRow(releaseId);
    await permitRelease(db, actor, release, "course.read");
    const configured = Boolean(await credential(release.workspace_id));
    const price = await priceOf(db, release.workspace_id);
    const budget = (await db.query<{ limit_micro_usd: string; used_micro_usd: string }>(
      "SELECT limit_micro_usd,used_micro_usd FROM supervisor_workspace_budgets WHERE workspace_id=$1",
      [release.workspace_id],
    )).rows[0];
    const parts: { episodeId: string; blockId: string; characters: number; estimateMicroUsd: number | null }[] = [];
    for (const chapter of release.learner_bundle.chapters ?? []) {
      for (const episode of chapter.episodes ?? []) {
        for (const block of episode.blocks ?? []) {
          if (block.type !== "text" || typeof block.markdown !== "string") continue;
          const script = lessonSpeechScript(block.markdown, release.learner_bundle.locale);
          parts.push({
            episodeId: episode.id,
            blockId: block.id,
            characters: script.script.length,
            estimateMicroUsd: price ? estimateOf(script.script.length, Number(price.micro_usd_per_million_characters)) : null,
          });
        }
      }
    }
    const recordings = (await db.query<RecordingRow>(
      `SELECT id,workspace_id,release_id,course_digest,episode_id,block_id,locale,spoken_script,display_tokens,spoken_words,
              mime_type,byte_length,sha256,state,character_count,estimate_micro_usd,reserved_micro_usd,failure_code,created_at,reviewed_at
         FROM lesson_speech_recordings WHERE release_id=$1 ORDER BY created_at DESC`,
      [releaseId],
    )).rows;
    return {
      releaseId,
      courseDigest: release.digest,
      credentialConfigured: configured,
      price: price ? { microUsdPerMillionCharacters: Number(price.micro_usd_per_million_characters), revision: price.revision } : null,
      budget: budget ? { limitMicroUsd: Number(budget.limit_micro_usd), usedMicroUsd: Number(budget.used_micro_usd) } : null,
      parts,
      recordings: recordings.map((row) => ({
        id: row.id,
        episodeId: row.episode_id,
        blockId: row.block_id,
        state: row.state,
        sha256: row.sha256,
        spokenScript: row.spoken_script,
        characterCount: row.character_count,
        estimateMicroUsd: Number(row.estimate_micro_usd),
        failureCode: row.failure_code,
        audioUrl: `/api/admin/speech/${row.id}/audio`,
        createdAt: row.created_at.toISOString(),
        reviewedAt: row.reviewed_at?.toISOString() ?? null,
      })),
    };
  }

  async function setPrice(actor: Actor, workspaceId: string, raw: unknown) {
    await workspaceRole(db, actor, workspaceId, ["owner", "admin"]);
    const parsed = priceSchema.safeParse(raw);
    requireCondition(parsed.success, "SPEECH_PRICE_INVALID", 400);
    const input = parsed.data;
    const digest = digestJson({ kind: "speech_price", workspaceId, ...input });
    return (await command(actor, workspaceId, input.idempotencyKey, digest, async (client) => {
      const current = await priceOf(client, workspaceId);
      requireCondition((current?.revision ?? 0) === input.expectedRevision, "STALE_REVISION", 409);
      const revision = input.expectedRevision + 1;
      await client.query(
        `INSERT INTO lesson_speech_prices(workspace_id,micro_usd_per_million_characters,revision,changed_by)
         VALUES($1,$2,$3,$4)
         ON CONFLICT (workspace_id) DO UPDATE SET micro_usd_per_million_characters=EXCLUDED.micro_usd_per_million_characters,
           revision=EXCLUDED.revision, changed_by=EXCLUDED.changed_by, changed_at=clock_timestamp()`,
        [workspaceId, input.microUsdPerMillionCharacters, revision, actor.id],
      );
      await appendEvent(client, {
        workspaceId, actorId: actor.id, actorKind: "staff", type: "lesson.speech.price_changed",
        payload: { revision, microUsdPerMillionCharacters: input.microUsdPerMillionCharacters },
        idempotencyKey: `lesson.speech.price:${workspaceId}:${revision}`,
      });
      return { revision, microUsdPerMillionCharacters: input.microUsdPerMillionCharacters };
    })).response;
  }

  async function generate(actor: Actor, releaseId: string, raw: unknown) {
    const release = await releaseRow(releaseId);
    await workspaceRole(db, actor, release.workspace_id, ["owner", "admin"]);
    requireCondition(release.status === "published" || release.status === "archived", "SPEECH_RELEASE_UNPUBLISHED", 409);
    const parsed = generateSchema.safeParse(raw);
    requireCondition(parsed.success, "SPEECH_GENERATE_INVALID", 400);
    const input = parsed.data;
    const part = textPart(release.learner_bundle, input.episodeId, input.blockId);
    const built = lessonSpeechScript(part.markdown, part.locale);
    requireCondition(built.spoken.length > 0 && built.script.length > 0, "SPEECH_PART_EMPTY", 409);
    requireCondition(built.script.length <= 20000, "SPEECH_PART_TOO_LONG", 409);
    const key = await credential(release.workspace_id);
    requireCondition(key, "SPEECH_KEY_MISSING", 409);
    const digest = digestJson({ kind: "speech_generate", releaseId, ...input });

    const reserved = await command(actor, release.workspace_id, input.idempotencyKey, digest, async (client) => {
      const open = (await client.query<{ id: string; state: string }>(
        "SELECT id,state FROM lesson_speech_recordings WHERE release_id=$1 AND episode_id=$2 AND block_id=$3 AND state IN ('generating','under_review','uncertain')",
        [releaseId, input.episodeId, input.blockId],
      )).rows[0];
      requireCondition(!open, open?.state === "uncertain" || open?.state === "generating" ? "SPEECH_UNCERTAIN" : "SPEECH_REVIEW_PENDING", 409);
      const price = await priceOf(client, release.workspace_id);
      requireCondition(price, "SPEECH_PRICE_MISSING", 409);
      const estimate = estimateOf(built.script.length, Number(price.micro_usd_per_million_characters));
      await client.query("INSERT INTO supervisor_workspace_budgets(workspace_id) VALUES($1) ON CONFLICT DO NOTHING", [release.workspace_id]);
      const budget = (await client.query<{ limit_micro_usd: string; used_micro_usd: string }>(
        "SELECT limit_micro_usd,used_micro_usd FROM supervisor_workspace_budgets WHERE workspace_id=$1 FOR UPDATE",
        [release.workspace_id],
      )).rows[0]!;
      const available = Number(budget.limit_micro_usd) - Number(budget.used_micro_usd);
      requireCondition(Number(budget.limit_micro_usd) > 0, "SPEECH_BUDGET_MISSING", 409);
      requireCondition(available >= estimate, "SPEECH_BUDGET_EXCEEDED", 409);
      const id = randomUUID();
      await client.query(
        `INSERT INTO lesson_speech_recordings(
           id,workspace_id,release_id,course_digest,episode_id,block_id,locale,spoken_script,display_tokens,spoken_words,
           state,character_count,estimate_micro_usd,reserved_micro_usd,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'generating',$11,$12,$12,$13)`,
        [id, release.workspace_id, releaseId, release.digest, input.episodeId, input.blockId, built.locale, built.script,
          JSON.stringify(built.display), JSON.stringify(built.spoken), built.script.length, estimate, actor.id],
      );
      await client.query(
        `INSERT INTO provider_spend_ledger(id,source,source_ref,attempt,workspace_id,enrollment_id,role,model_id,state,reserved_micro_usd,reserved_tokens,charged_micro_usd)
         VALUES($1,'speech',$2,1,$3,NULL,'speech','google-cloud-tts','reserved',$4,0,$4)`,
        [randomUUID(), id, release.workspace_id, estimate],
      );
      await client.query(
        "UPDATE supervisor_workspace_budgets SET used_micro_usd=used_micro_usd+$2 WHERE workspace_id=$1",
        [release.workspace_id, estimate],
      );
      const events: SpendEvent[] = [{ kind: "reserved", role: "speech", microUsd: estimate, modelId: "google-cloud-tts", basis: "reserved_ceiling" }];
      onCommit(client, () => recordSpendEvents(events));
      await appendEvent(client, {
        workspaceId: release.workspace_id, actorId: actor.id, actorKind: "staff", type: "lesson.speech.generation_started",
        payload: { recordingId: id, releaseId, episodeId: input.episodeId, blockId: input.blockId, estimateMicroUsd: estimate },
        idempotencyKey: `lesson.speech.generation_started:${id}`,
      });
      return { id, estimate, spoken: built.spoken, display: built.display, locale: built.locale, script: built.script };
    });

    // A replay never calls the provider again. An unfinished reservation is held as unknown.
    const current = (await db.query<RecordingRow>("SELECT * FROM lesson_speech_recordings WHERE id=$1", [reserved.response.id])).rows[0];
    requireCondition(current, "SPEECH_NOT_FOUND", 404);
    if (reserved.replayed) {
      if (current.state === "generating") await settleFailure(current.id, release.workspace_id, reserved.response.estimate, false);
      const latest = (await db.query<RecordingRow>("SELECT * FROM lesson_speech_recordings WHERE id=$1", [current.id])).rows[0]!;
      if (latest.state === "failed" || latest.state === "uncertain" || latest.state === "generating") {
        throw new ApiError(409, latest.failure_code ?? "SPEECH_PROVIDER_UNKNOWN");
      }
      return staffView(latest);
    }

    let take;
    try {
      take = await synthesizer.synthesize({
        key,
        words: reserved.response.spoken.map((word) => word.text),
        languageCode: speechLanguageCode(speechLocale(reserved.response.locale)),
      });
    } catch (error) {
      const definite = error instanceof SpeechProviderError ? error.definite : false;
      await settleFailure(reserved.response.id, release.workspace_id, reserved.response.estimate, definite);
      throw new ApiError(409, definite ? "SPEECH_PROVIDER_REJECTED" : "SPEECH_PROVIDER_UNKNOWN");
    }

    const timed = timeSpokenWords(reserved.response.spoken, take.marks, take.durationMs);
    const tokens = displayTimings(reserved.response.display, timed);
    await transaction(db, async (client) => {
      await client.query(
        `UPDATE lesson_speech_recordings SET mime_type='audio/wav', byte_length=$2, sha256=$3, content=$4,
           display_tokens=$5, spoken_words=$6, state='under_review' WHERE id=$1 AND state='generating'`,
        [reserved.response.id, take.wav.length, take.sha256, take.wav, JSON.stringify(tokens), JSON.stringify(timed)],
      );
      await client.query(
        `UPDATE provider_spend_ledger SET state='reconciled', actual_micro_usd=$2, charged_micro_usd=$2,
           released_micro_usd=reserved_micro_usd-$2, settled_at=clock_timestamp()
         WHERE source='speech' AND source_ref=$1 AND attempt=1 AND state='reserved'`,
        [reserved.response.id, reserved.response.estimate],
      );
      await appendEvent(client, {
        workspaceId: release.workspace_id, actorId: actor.id, actorKind: "staff", type: "lesson.speech.generated",
        payload: { recordingId: reserved.response.id, sha256: take.sha256, characters: reserved.response.script.length },
        idempotencyKey: `lesson.speech.generated:${reserved.response.id}`,
      });
    });
    return staffView((await db.query<RecordingRow>("SELECT * FROM lesson_speech_recordings WHERE id=$1", [reserved.response.id])).rows[0]!);
  }

  async function settleFailure(recordingId: string, workspaceId: string, estimate: number, definite: boolean) {
    await transaction(db, async (client) => {
      if (definite) {
        await client.query(
          `UPDATE provider_spend_ledger SET state='not_started', charged_micro_usd=0, released_micro_usd=reserved_micro_usd, settled_at=clock_timestamp()
           WHERE source='speech' AND source_ref=$1 AND attempt=1 AND state='reserved'`,
          [recordingId],
        );
        await client.query("UPDATE supervisor_workspace_budgets SET used_micro_usd=GREATEST(0, used_micro_usd-$2) WHERE workspace_id=$1", [workspaceId, estimate]);
        await client.query(
          "UPDATE lesson_speech_recordings SET state='failed', failure_code='SPEECH_PROVIDER_REJECTED' WHERE id=$1 AND state='generating'",
          [recordingId],
        );
      } else {
        await client.query(
          `UPDATE provider_spend_ledger SET state='uncertain', settled_at=clock_timestamp()
           WHERE source='speech' AND source_ref=$1 AND attempt=1 AND state='reserved'`,
          [recordingId],
        );
        await client.query(
          "UPDATE lesson_speech_recordings SET state='uncertain', failure_code='SPEECH_PROVIDER_UNKNOWN' WHERE id=$1 AND state='generating'",
          [recordingId],
        );
      }
    });
  }

  async function review(actor: Actor, recordingId: string, raw: unknown) {
    const row = (await db.query<RecordingRow>("SELECT * FROM lesson_speech_recordings WHERE id=$1", [recordingId])).rows[0];
    requireCondition(row, "SPEECH_NOT_FOUND", 404);
    await permitRelease(db, actor, { id: row.release_id, workspace_id: row.workspace_id }, "release.review");
    const parsed = reviewSchema.safeParse(raw);
    requireCondition(parsed.success, "SPEECH_REVIEW_INVALID", 400);
    const input = parsed.data;
    requireCondition(row.state === "under_review", "SPEECH_NOT_REVIEWABLE", 409);
    requireCondition(row.sha256 === input.assetSha256, "SPEECH_ASSET_CHANGED", 409);
    if (input.decision === "approved") {
      requireCondition(input.findings.equations && input.findings.code && input.findings.names, "SPEECH_REVIEW_FINDINGS", 409);
    }
    const digest = digestJson({ kind: "speech_review", recordingId, ...input });
    return (await command(actor, row.workspace_id, input.idempotencyKey, digest, async (client) => {
      if (input.decision === "approved") {
        await client.query(
          "UPDATE lesson_speech_recordings SET state='rejected', reviewed_by=$2, reviewed_at=clock_timestamp(), review_rationale=$3 WHERE release_id=$1 AND episode_id=$4 AND block_id=$5 AND state='approved'",
          [row.release_id, actor.id, "Replaced by a later approved recording.", row.episode_id, row.block_id],
        );
      }
      await client.query(
        "UPDATE lesson_speech_recordings SET state=$2, reviewed_by=$3, reviewed_at=clock_timestamp(), review_rationale=$4 WHERE id=$1 AND state='under_review'",
        [recordingId, input.decision, actor.id, input.rationale],
      );
      await appendEvent(client, {
        workspaceId: row.workspace_id, actorId: actor.id, actorKind: "staff", type: "lesson.speech.reviewed",
        payload: { recordingId, decision: input.decision, sha256: row.sha256 },
        idempotencyKey: `lesson.speech.reviewed:${recordingId}:${input.decision}`,
      });
      return { id: recordingId, state: input.decision, sha256: row.sha256 };
    })).response;
  }

  async function staffAudio(actor: Actor, recordingId: string) {
    const row = (await db.query<RecordingRow>("SELECT * FROM lesson_speech_recordings WHERE id=$1", [recordingId])).rows[0];
    requireCondition(row, "SPEECH_NOT_FOUND", 404);
    await permitRelease(db, actor, { id: row.release_id, workspace_id: row.workspace_id }, "course.read");
    return row.id;
  }

  async function learnerSpeech(actor: Actor, enrollmentId: string, episodeId: string, blockId: string) {
    const enrollment = await learnerEnrollment(actor, enrollmentId);
    await assertReadable(enrollment, episodeId);
    const release = await readRelease(db, enrollment.course_release_id, enrollment.workspace_id);
    requireCondition(release, "ENROLLMENT_NOT_FOUND", 404);
    textPart(release.learner_bundle as ReleaseRow["learner_bundle"], episodeId, blockId);
    const configured = Boolean(await credential(enrollment.workspace_id));
    const approved = (await db.query<RecordingRow>(
      `SELECT * FROM lesson_speech_recordings
        WHERE release_id=$1 AND course_digest=$2 AND episode_id=$3 AND block_id=$4 AND state='approved'`,
      [release.id, release.digest, episodeId, blockId],
    )).rows[0];
    if (!configured || !approved) {
      return { status: "unavailable" as const, grantsCredit: false, marksRead: false };
    }
    return {
      status: "ready" as const,
      grantsCredit: false,
      marksRead: false,
      recordingId: approved.id,
      mimeType: approved.mime_type,
      sha256: approved.sha256,
      audioUrl: `/api/enrollments/${enrollmentId}/speech/${approved.id}/audio`,
      tokens: approved.display_tokens,
      words: approved.spoken_words,
    };
  }

  async function learnerAudio(actor: Actor, enrollmentId: string, recordingId: string) {
    const enrollment = await learnerEnrollment(actor, enrollmentId);
    const row = (await db.query<RecordingRow>("SELECT * FROM lesson_speech_recordings WHERE id=$1", [recordingId])).rows[0];
    requireCondition(row && row.release_id === enrollment.course_release_id && row.state === "approved", "SPEECH_NOT_FOUND", 404);
    await assertReadable(enrollment, row.episode_id);
    return row.id;
  }

  async function learnerEnrollment(actor: Actor, enrollmentId: string) {
    requireCondition(z.string().uuid().safeParse(enrollmentId).success, "ENROLLMENT_NOT_FOUND", 404);
    const enrollment = (await db.query<{ id: string; workspace_id: string; course_release_id: string; status: string; user_id: string }>(
      "SELECT id,workspace_id,course_release_id,status,user_id FROM enrollments WHERE id=$1",
      [enrollmentId],
    )).rows[0];
    requireCondition(enrollment && enrollment.user_id === actor.id && enrollment.status !== "erased", "ENROLLMENT_NOT_FOUND", 404);
    await memberRole(db, actor, enrollment.workspace_id);
    return enrollment;
  }

  async function assertReadable(enrollment: { id: string; course_release_id: string; workspace_id: string }, episodeId: string) {
    const release = await readRelease(db, enrollment.course_release_id, enrollment.workspace_id);
    requireCondition(release, "ENROLLMENT_NOT_FOUND", 404);
    try {
      await transaction(db, async (client) => {
        await assertPolicyAction(client, enrollment.id, policyEpisodeId(release, episodeId), "read", new Date().toISOString());
      });
    } catch (error) {
      if (error instanceof ApiError) throw new ApiError(404, "SPEECH_NOT_FOUND");
      throw error;
    }
  }

  return { list, setPrice, generate, review, staffAudio, learnerSpeech, learnerAudio, sendAudio: (id: string, range: string | undefined, reply: FastifyReply) => sendSpeechAudio(db, id, range, reply) };
}

function staffView(row: RecordingRow) {
  return {
    id: row.id,
    episodeId: row.episode_id,
    blockId: row.block_id,
    state: row.state,
    sha256: row.sha256,
    spokenScript: row.spoken_script,
    characterCount: row.character_count,
    estimateMicroUsd: Number(row.estimate_micro_usd),
    failureCode: row.failure_code,
    audioUrl: `/api/admin/speech/${row.id}/audio`,
  };
}

export function registerLessonSpeechRoutes(app: FastifyInstance, db: Database, auth: ReturnType<typeof authService>, speech: ReturnType<typeof createLessonSpeech>) {
  const uuid = { type: "string", format: "uuid" };
  const params = (...names: string[]) => ({ type: "object", additionalProperties: false, required: names, properties: Object.fromEntries(names.map((n) => [n, uuid])) });
  app.get("/api/admin/releases/:releaseId/speech", { schema: { params: params("releaseId") } }, async (request) =>
    speech.list(await auth.authenticate(request), (request.params as { releaseId: string }).releaseId));
  app.post("/api/admin/releases/:releaseId/speech/generate", { schema: { params: params("releaseId") }, bodyLimit: 4096 }, async (request) =>
    speech.generate(await auth.authenticate(request), (request.params as { releaseId: string }).releaseId, request.body));
  app.put("/api/admin/workspaces/:workspaceId/speech-price", { schema: { params: params("workspaceId") }, bodyLimit: 4096 }, async (request) =>
    speech.setPrice(await auth.authenticate(request), (request.params as { workspaceId: string }).workspaceId, request.body));
  app.post("/api/admin/speech/:recordingId/review", { schema: { params: params("recordingId") }, bodyLimit: 8192 }, async (request) =>
    speech.review(await auth.authenticate(request), (request.params as { recordingId: string }).recordingId, request.body));
  app.get("/api/admin/speech/:recordingId/audio", { schema: { params: params("recordingId") } }, async (request, reply) => {
    const id = await speech.staffAudio(await auth.authenticate(request), (request.params as { recordingId: string }).recordingId);
    return speech.sendAudio(id, request.headers.range, reply);
  });
  app.get("/api/enrollments/:enrollmentId/speech", {
    schema: {
      params: params("enrollmentId"),
      querystring: {
        type: "object", additionalProperties: false, required: ["episodeId", "blockId"],
        properties: { episodeId: { type: "string", pattern: "^[a-z][a-z0-9._:-]{0,127}$" }, blockId: { type: "string", pattern: "^[a-z][a-z0-9._:-]{0,127}$" } },
      },
    },
  }, async (request) => {
    const query = request.query as { episodeId: string; blockId: string };
    return speech.learnerSpeech(await auth.authenticate(request), (request.params as { enrollmentId: string }).enrollmentId, query.episodeId, query.blockId);
  });
  app.get("/api/enrollments/:enrollmentId/speech/:recordingId/audio", { schema: { params: params("enrollmentId", "recordingId") } }, async (request, reply) => {
    const p = request.params as { enrollmentId: string; recordingId: string };
    const id = await speech.learnerAudio(await auth.authenticate(request), p.enrollmentId, p.recordingId);
    return speech.sendAudio(id, request.headers.range, reply);
  });
}