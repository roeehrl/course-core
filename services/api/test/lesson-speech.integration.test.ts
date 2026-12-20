import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/database.js";
import { createTestDatabase, type TestDatabase } from "./test-database.js";
import { createServer } from "../src/server.js";
import { issueLoginCode } from "../src/auth.js";
import { credentialVault } from "../src/key-vault.js";
import { WorkspaceProviders } from "../src/provider-setup.js";
import { silentSpeechTake, SpeechProviderError, type SpeechSynthesizer } from "../src/google-speech.js";
import { fixture } from "./fixture.js";

const schema = "lesson_speech_" + randomUUID().replaceAll("-", "");
const workspace = randomUUID();
const origin = "http://localhost:4322";
const speechKey = "speech-test-key-not-real";
interface Session { id: string; cookie: string; csrf: string }
let db: Database, app: Awaited<ReturnType<typeof createServer>>, testDatabase: TestDatabase | undefined;
let owner: Session, reviewer: Session, learner: Session, other: Session, releaseId: string, enrollment: string, otherEnrollment: string;
const headers = (s: Session) => ({ cookie: s.cookie, origin, "x-csrf-token": s.csrf });
const key = () => "speech-" + randomUUID();
async function login(role: string) {
  const id = randomUUID();
  await db.query("INSERT INTO app_users(id,subject,display_name) VALUES($1,$2,$3)", [id, "test:" + id, `Speech ${role}`]);
  await db.query("INSERT INTO memberships(workspace_id,user_id,role) VALUES($1,$2,$3)", [workspace, id, role]);
  const r = await app.inject({ method: "POST", url: "/auth/redeem", headers: { origin }, payload: { token: await issueLoginCode(db, id) } });
  expect(r.statusCode).toBe(200);
  return { id, cookie: r.cookies.map((c) => `${c.name}=${c.value}`).join("; "), csrf: r.json().csrfToken };
}
const post = (s: Session, url: string, payload: unknown = {}) => app.inject({ method: "POST", url, headers: headers(s), payload: payload as object });
const put = (s: Session, url: string, payload: unknown = {}) => app.inject({ method: "PUT", url, headers: headers(s), payload: payload as object });
const get = (s: Session, url: string, extra: Record<string, string> = {}) => app.inject({ url, headers: { ...headers(s), ...extra } });

const calls: string[] = [];
let failUnknown = false;
const synthesizer: SpeechSynthesizer = {
  async synthesize({ key: used, words }) {
    calls.push(used);
    if (failUnknown) throw new SpeechProviderError("SPEECH_PROVIDER_UNKNOWN", false);
    return silentSpeechTake(words);
  },
};

beforeAll(async () => {
  testDatabase = await createTestDatabase(schema);
  db = createDatabase(testDatabase.url);
  const providers = new WorkspaceProviders(db, credentialVault(randomBytes(32)));
  app = await createServer(db, { loginCodes: true, origin, secureCookies: false, workspaceProviders: providers, speech: { synthesizer } });
  await db.query("INSERT INTO workspaces(id,slug,title) VALUES($1,$2,$3)", [workspace, "speech-" + workspace, "Speech"]);
  owner = await login("owner");
  reviewer = await login("reviewer");
  learner = await login("learner");
  other = await login("learner");
  const imported = await post(owner, `/api/workspaces/${workspace}/releases`, fixture());
  expect(imported.statusCode, imported.body).toBe(200);
  releaseId = imported.json().id;
  expect((await post(owner, `/api/releases/${releaseId}/publish`)).statusCode).toBe(200);
  enrollment = (await post(learner, "/api/enrollments", { releaseId })).json().id;
  otherEnrollment = (await post(other, "/api/enrollments", { releaseId })).json().id;
}, 30000);
afterAll(async () => {
  await app?.close();
  await db?.end();
  await testDatabase?.drop();
});

describe("lesson speech authorization, review and no credit", () => {
  it("keeps the lesson readable and says the recording is unavailable when no speech key is saved", async () => {
    const speech = await get(learner, `/api/enrollments/${enrollment}/speech?episodeId=min&blockId=min-text`);
    expect(speech.statusCode, speech.body).toBe(200);
    expect(speech.json()).toMatchObject({ status: "unavailable", grantsCredit: false, marksRead: false });
    expect(speech.body).not.toContain(speechKey);
    const snapshot = await get(learner, `/api/enrollments/${enrollment}`);
    expect(snapshot.statusCode).toBe(200);
    expect(JSON.stringify(snapshot.json())).toContain("The minimum is no greater");
    expect((await get(other, `/api/enrollments/${enrollment}/speech?episodeId=min&blockId=min-text`)).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/enrollments/${enrollment}/speech?episodeId=min&blockId=min-text` })).statusCode).toBe(401);
    expect((await post(learner, `/api/admin/releases/${releaseId}/speech/generate`, { episodeId: "min", blockId: "min-text", idempotencyKey: key() })).statusCode).toBe(403);
  });

  it("lets only the enrolled learner hear an approved recording, and listening grants no credit", async () => {
    const setup = await put(owner, `/api/admin/workspaces/${workspace}/provider-setup/service-keys/speech`, {
      expectedRevision: 0, idempotencyKey: key(), key: speechKey,
    });
    expect(setup.statusCode, setup.body).toBe(200);
    expect(setup.body).not.toContain(speechKey);
    expect((await put(owner, `/api/admin/workspaces/${workspace}/speech-price`, {
      expectedRevision: 0, idempotencyKey: key(), microUsdPerMillionCharacters: 16_000_000,
    })).statusCode).toBe(200);
    expect((await post(owner, `/api/admin/workspaces/${workspace}/provider-setup/budgets`, {
      expectedRevision: 0, idempotencyKey: key(), limits: { microUsd: 5_000_000, tokens: 1_000_000 }, paidWorkApproved: true,
    })).statusCode).toBe(200);

    const before = (await db.query("SELECT episode_id, completed_block_ids FROM episode_progress WHERE enrollment_id=$1 ORDER BY episode_id", [enrollment])).rows;
    const evidenceBefore = Number((await db.query("SELECT count(*) FROM evidence WHERE enrollment_id=$1", [enrollment])).rows[0]!.count);

    const generated = await post(owner, `/api/admin/releases/${releaseId}/speech/generate`, { episodeId: "min", blockId: "min-text", idempotencyKey: key() });
    expect(generated.statusCode, generated.body).toBe(200);
    expect(generated.json().state).toBe("under_review");
    expect(generated.body).not.toContain(speechKey);
    expect(calls).toEqual([speechKey]);

    const unreviewed = await get(learner, `/api/enrollments/${enrollment}/speech?episodeId=min&blockId=min-text`);
    expect(unreviewed.json().status).toBe("unavailable");
    expect((await get(learner, `/api/enrollments/${enrollment}/speech/${generated.json().id}/audio`)).statusCode).toBe(404);

    const approved = await post(reviewer, `/api/admin/speech/${generated.json().id}/review`, {
      decision: "approved", assetSha256: generated.json().sha256, rationale: "The spoken minimum matches the reading part.",
      findings: { equations: true, code: true, names: true }, idempotencyKey: key(),
    });
    expect(approved.statusCode, approved.body).toBe(200);

    const ready = await get(learner, `/api/enrollments/${enrollment}/speech?episodeId=min&blockId=min-text`);
    expect(ready.statusCode, ready.body).toBe(200);
    expect(ready.json()).toMatchObject({ status: "ready", grantsCredit: false, marksRead: false });
    expect(ready.body).not.toContain(speechKey);
    const audio = await get(learner, ready.json().audioUrl, { range: "bytes=0-15" });
    expect(audio.statusCode).toBe(206);
    expect(audio.headers["content-type"]).toBe("audio/wav");
    expect(audio.headers["content-range"]).toMatch(/^bytes 0-15\//);
    expect((await get(other, ready.json().audioUrl)).statusCode).toBe(404);
    expect((await get(other, `/api/enrollments/${otherEnrollment}/speech/${ready.json().recordingId}/audio`)).statusCode).toBe(200);
    expect((await app.inject({ url: ready.json().audioUrl })).statusCode).toBe(401);

    const after = (await db.query("SELECT episode_id, completed_block_ids FROM episode_progress WHERE enrollment_id=$1 ORDER BY episode_id", [enrollment])).rows;
    expect(after).toEqual(before);
    const evidenceAfter = Number((await db.query("SELECT count(*) FROM evidence WHERE enrollment_id=$1", [enrollment])).rows[0]!.count);
    expect(evidenceAfter).toBe(evidenceBefore);
    const snapshot = await get(learner, `/api/enrollments/${enrollment}`);
    expect(snapshot.json().lessons.find((row: { id: string }) => row.id === "min")?.completedBlockIds ?? []).not.toContain("min-text");
  });

  it("holds an unknown provider result and does not call the provider again for the same request", async () => {
    failUnknown = true;
    const before = calls.length;
    const idempotencyKey = key();
    const first = await post(owner, `/api/admin/releases/${releaseId}/speech/generate`, { episodeId: "max", blockId: "max-text", idempotencyKey });
    expect(first.statusCode, first.body).toBe(409);
    expect(first.json().error).toBe("SPEECH_PROVIDER_UNKNOWN");
    const replay = await post(owner, `/api/admin/releases/${releaseId}/speech/generate`, { episodeId: "max", blockId: "max-text", idempotencyKey });
    expect(replay.statusCode).toBe(409);
    expect(calls.length).toBe(before + 1);
    const ledger = (await db.query("SELECT state, enrollment_id FROM provider_spend_ledger WHERE source='speech' AND state='uncertain'")).rows;
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger[0]!.enrollment_id).toBeNull();
  });
});
