import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Actor } from './auth.js';
import type { Database } from './database.js';

/**
 * Reading preferences of the signed-in person (app_users.reading_preferences, migration 132):
 * how lesson text is set for them, on every device. The server stores and returns the object
 * as given; what each value looks like is the apps' business. `null` means never saved, and
 * saving `null` clears it, so the apps fall back to their own defaults.
 */
type Auth = { authenticate(request: FastifyRequest): Promise<Actor> };
export interface ReadingPreferences {
  textSize: number;
  lineSpacing: 'compact' | 'normal' | 'roomy';
  lineWidth: 'narrow' | 'normal' | 'wide';
  typeface: 'sans' | 'serif';
  colours: 'auto' | 'light' | 'dark';
}
const properties = {
  textSize: { type: 'integer', minimum: 1, maximum: 6 },
  lineSpacing: { type: 'string', enum: ['compact', 'normal', 'roomy'] },
  lineWidth: { type: 'string', enum: ['narrow', 'normal', 'wide'] },
  typeface: { type: 'string', enum: ['sans', 'serif'] },
  colours: { type: 'string', enum: ['auto', 'light', 'dark'] },
};
// Strict: all five keys and nothing else, so a stored object is always complete for the apps.
const preferences = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
const body = { type: 'object', additionalProperties: false, required: ['preferences'], properties: { preferences: { anyOf: [preferences, { type: 'null' }] } } };

export function registerReadingPreferenceRoutes(app: FastifyInstance, db: Database, auth: Auth) {
  app.get('/api/me/reading-preferences', async request => {
    const actor = await auth.authenticate(request);
    const row = (await db.query<{ reading_preferences: ReadingPreferences | null }>('SELECT reading_preferences FROM app_users WHERE id=$1', [actor.id])).rows[0];
    return { preferences: row?.reading_preferences ?? null };
  });
  app.put('/api/me/reading-preferences', { schema: { body } }, async request => {
    const actor = await auth.authenticate(request);
    const { preferences: next } = request.body as { preferences: ReadingPreferences | null };
    // Clearing stores SQL NULL, never a JSON null: the column's CHECK allows only an object.
    await db.query('UPDATE app_users SET reading_preferences=$2::jsonb WHERE id=$1', [actor.id, next === null ? null : JSON.stringify(next)]);
    return { preferences: next };
  });
}
