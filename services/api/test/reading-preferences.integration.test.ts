import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../src/database.js';
import { createTestDatabase, type TestDatabase } from './test-database.js';
import { createServer } from '../src/server.js';
import { issueLoginCode } from '../src/auth.js';

// Real HTTP and PostgreSQL 17: the signed-in person's reading preferences (reading-preferences.ts).
const origin = 'http://localhost:4387';
const schema = `reading_preferences_${randomUUID().replaceAll('-', '')}`;
const workspace = randomUUID(), url = '/api/me/reading-preferences';
let db: Database, app: Awaited<ReturnType<typeof createServer>>, testDatabase: TestDatabase | undefined;
interface Session { userId: string; cookie: string; csrf: string }

async function session(role: string): Promise<Session> {
  const id = randomUUID();
  await db.query('INSERT INTO app_users(id,subject,display_name) VALUES($1,$2,$3)', [id, `reading:${id}`, `${role} user`]);
  await db.query('INSERT INTO memberships(workspace_id,user_id,role) VALUES($1,$2,$3)', [workspace, id, role]);
  const r = await app.inject({ method: 'POST', url: '/auth/redeem', headers: { origin }, payload: { token: await issueLoginCode(db, id) } });
  expect(r.statusCode).toBe(200);
  return { userId: id, cookie: r.cookies.map(c => `${c.name}=${c.value}`).join('; '), csrf: r.json().csrfToken };
}
const get = (who: Session) => app.inject({ method: 'GET', url, headers: { origin, cookie: who.cookie } });
const put = (who: Session, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'PUT', url, headers: { origin, cookie: who.cookie, 'x-csrf-token': who.csrf, ...headers }, payload: payload as object });
const stored = async (who: Session) => (await db.query('SELECT reading_preferences FROM app_users WHERE id=$1', [who.userId])).rows[0].reading_preferences;

const chosen = { textSize: 4, lineSpacing: 'roomy', lineWidth: 'narrow', typeface: 'serif', colours: 'dark' };

beforeAll(async () => {
  testDatabase = await createTestDatabase(schema);
  db = createDatabase(testDatabase.url);
  app = await createServer(db, { loginCodes: true, origin, secureCookies: false });
  await db.query('INSERT INTO workspaces(id,slug,title) VALUES($1,$2,$3)', [workspace, 'reading', 'Reading']);
}, 30000);
afterAll(async () => {
  await app?.close();
  await db?.end();
  await testDatabase?.drop();
});

describe('reading preferences', () => {
  it('are null until saved, read back as saved, belong to one person, and null clears them', async () => {
    const learner = await session('learner'), other = await session('learner');
    let r = await get(learner);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ preferences: null });

    r = await put(learner, { preferences: chosen });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ preferences: chosen });
    expect((await get(learner)).json()).toEqual({ preferences: chosen });
    expect(await stored(learner)).toEqual(chosen);
    // Every allowed value at its bounds, and a later save replaces the whole object.
    for (const next of [{ textSize: 1, lineSpacing: 'compact', lineWidth: 'normal', typeface: 'sans', colours: 'auto' }, { textSize: 6, lineSpacing: 'normal', lineWidth: 'wide', typeface: 'serif', colours: 'light' }]) {
      expect((await put(learner, { preferences: next })).json()).toEqual({ preferences: next });
      expect((await get(learner)).json()).toEqual({ preferences: next });
    }
    // Another person, in the same workspace, sees and changes only their own.
    expect((await get(other)).json()).toEqual({ preferences: null });
    expect((await put(other, { preferences: chosen })).statusCode).toBe(200);
    expect((await get(learner)).json().preferences.textSize).toBe(6);

    r = await put(learner, { preferences: null });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ preferences: null });
    expect((await get(learner)).json()).toEqual({ preferences: null });
    expect(await stored(learner)).toBeNull();
    expect((await get(other)).json()).toEqual({ preferences: chosen });
  });

  it('is open to staff as well as learners', async () => {
    const owner = await session('owner');
    expect((await put(owner, { preferences: chosen })).json()).toEqual({ preferences: chosen });
    expect((await get(owner)).json()).toEqual({ preferences: chosen });
  });

  it('refuses every other shape and keeps what was saved', async () => {
    const learner = await session('learner');
    expect((await put(learner, { preferences: chosen })).statusCode).toBe(200);
    const { colours: _colours, ...missing } = chosen;
    const invalid: [string, unknown][] = [
      ['text size below the range', { preferences: { ...chosen, textSize: 0 } }],
      ['text size above the range', { preferences: { ...chosen, textSize: 7 } }],
      ['a fractional text size', { preferences: { ...chosen, textSize: 2.5 } }],
      ['a text size as a string', { preferences: { ...chosen, textSize: '4' } }],
      ['an unknown line spacing', { preferences: { ...chosen, lineSpacing: 'loose' } }],
      ['an unknown line width', { preferences: { ...chosen, lineWidth: 'full' } }],
      ['an unknown typeface', { preferences: { ...chosen, typeface: 'mono' } }],
      ['unknown colours', { preferences: { ...chosen, colours: 'sepia' } }],
      ['a missing key', { preferences: missing }],
      ['an extra key', { preferences: { ...chosen, fontWeight: 'bold' } }],
      ['an empty object', { preferences: {} }],
      ['a list', { preferences: [chosen] }],
      ['a string', { preferences: 'dark' }],
      ['no preferences key', {}],
      ['an extra key beside preferences', { preferences: chosen, userId: randomUUID() }],
    ];
    for (const [what, payload] of invalid) {
      const r = await put(learner, payload);
      expect(r.statusCode, what).toBe(400);
      expect(r.json().error, what).toBe('INVALID_REQUEST');
    }
    expect((await get(learner)).json()).toEqual({ preferences: chosen });
  });

  it('needs a session, and saving needs the CSRF token and a trusted origin like every other change', async () => {
    const learner = await session('learner');
    expect((await app.inject({ method: 'GET', url, headers: { origin } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url, headers: { origin }, payload: { preferences: chosen } })).statusCode).toBe(401);
    const noToken = await app.inject({ method: 'PUT', url, headers: { origin, cookie: learner.cookie }, payload: { preferences: chosen } });
    expect([noToken.statusCode, noToken.json().error]).toEqual([403, 'CSRF_REJECTED']);
    expect((await put(learner, { preferences: chosen }, { 'x-csrf-token': 'A'.repeat(43) })).statusCode).toBe(403);
    expect((await put(learner, { preferences: chosen }, { origin: 'https://elsewhere.example' })).statusCode).toBe(403);
    expect((await get(learner)).json()).toEqual({ preferences: null });
  });
});
