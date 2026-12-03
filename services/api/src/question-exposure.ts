import type { PoolClient } from 'pg';

/** Seeing a question survives a release move. Its ID cannot earn fresh independent
 * credit again. Evidence and active challenges still belong to their release. */
export async function exposedQuestionIds(client: PoolClient, enrollmentId: string) {
  const result = await client.query<{ assessment_id: string }>(
    'SELECT DISTINCT assessment_id FROM assessment_challenges WHERE enrollment_id=$1', [enrollmentId]);
  return result.rows.map(row => row.assessment_id);
}

export async function defectiveQuestionIds(client: PoolClient, releaseId: string) {
  const result = await client.query<{ assessment_id: string }>(
    'SELECT assessment_id FROM release_defective_items WHERE release_id=$1', [releaseId]);
  return result.rows.map(row => row.assessment_id);
}
