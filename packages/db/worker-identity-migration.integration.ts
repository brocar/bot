import { readFile } from 'node:fs/promises'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const WORKER_ID = '12345678-1234-4234-8234-123456789abc'
const PEER_WORKER_ID = '22345678-1234-4234-8234-123456789abc'
const ENROLLMENT_ID = '32345678-1234-4234-8234-123456789abc'
const CREATED_AT = '2030-01-01T00:00:00Z'
const EXPIRES_AT = '2030-01-02T00:00:00Z'

/** Exercises versioned DDL, not a schema push, with independent Postgres sessions. */
async function createFixture() {
  const schema = `worker_identity_${generateId().replaceAll('-', '')}`
  const migration = await readFile(
    new URL('./migrations/0545_worker_identity.sql', import.meta.url),
    'utf8'
  )
  const client = postgres(databaseUrl, { max: 2, onnotice: () => undefined })
  const sql = await client.reserve()
  async function apply() {
    for (const statement of migration
      .replaceAll('"public".', `"${schema}".`)
      .split('--> statement-breakpoint')) {
      if (statement.trim()) await sql.unsafe(statement)
    }
  }
  try {
    await sql.unsafe(`CREATE SCHEMA "${schema}"`)
    await sql.unsafe(`SET search_path TO "${schema}"`)
    await sql.unsafe(`
      CREATE TABLE "user" (id text PRIMARY KEY);
      CREATE TABLE workspace (id text PRIMARY KEY);
      INSERT INTO "user" VALUES ('issuer');
      INSERT INTO workspace VALUES ('workspace'), ('peer');
    `)
    await apply()
    return {
      sql,
      client,
      schema,
      apply,
      async cleanup() {
        try {
          await sql.unsafe('ROLLBACK')
          await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`)
        } finally {
          sql.release()
          await client.end()
        }
      },
    }
  } catch (error) {
    try {
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    } finally {
      sql.release()
      await client.end()
    }
    throw error
  }
}

const insertWorker = `INSERT INTO worker
  (id, workspace_id, name, platform, credential_hash, created_at, credential_expires_at)
  VALUES ($1, $2, 'Fixture device', 'linux', $3, $4, $5)`
const insertEnrollment = `INSERT INTO worker_enrollment
  (id, workspace_id, issued_by, code_hash, created_at, expires_at)
  VALUES ($1, 'workspace', 'issuer', $2, $3, $4)`

describe('worker identity migration preserves tenant and one-time enrollment integrity', () => {
  let fixture: Awaited<ReturnType<typeof createFixture>>

  beforeEach(async () => {
    fixture = await createFixture()
    await fixture.sql.unsafe(insertWorker, [
      WORKER_ID,
      'workspace',
      'a'.repeat(64),
      CREATED_AT,
      EXPIRES_AT,
    ])
    await fixture.sql.unsafe(insertWorker, [
      PEER_WORKER_ID,
      'peer',
      'b'.repeat(64),
      CREATED_AT,
      EXPIRES_AT,
    ])
    await fixture.sql.unsafe(insertEnrollment, [
      ENROLLMENT_ID,
      'c'.repeat(64),
      CREATED_AT,
      EXPIRES_AT,
    ])
  })

  afterEach(async () => {
    if (fixture) await fixture.cleanup()
  })

  it('rejects unknown workspace ownership and cross-workspace redemption in persisted rows', async () => {
    await expect(
      fixture.sql`UPDATE worker SET workspace_id = 'missing' WHERE id = ${WORKER_ID}`
    ).rejects.toMatchObject({ code: '23503' })
    await expect(
      fixture.sql`UPDATE worker_enrollment SET workspace_id = 'missing' WHERE id = ${ENROLLMENT_ID}`
    ).rejects.toMatchObject({ code: '23503' })
    await expect(
      fixture.sql`UPDATE worker_enrollment SET consumed_at = '2030-01-01T01:00:00Z',
        redeemed_worker_id = ${PEER_WORKER_ID} WHERE id = ${ENROLLMENT_ID}`
    ).rejects.toMatchObject({
      code: '23503',
      constraint_name: 'worker_enrollment_redeemed_worker_workspace_fk',
    })
    await fixture.sql`UPDATE worker_enrollment SET consumed_at = '2030-01-01T01:00:00Z',
      redeemed_worker_id = ${WORKER_ID} WHERE id = ${ENROLLMENT_ID}`
    await expect(
      fixture.sql`UPDATE worker SET workspace_id = 'peer' WHERE id = ${WORKER_ID}`
    ).rejects.toMatchObject({ code: '23503' })
  })

  it('keeps bearer digests globally unique even in another workspace', async () => {
    await expect(
      fixture.sql`UPDATE worker SET credential_hash = ${'a'.repeat(64)} WHERE id = ${PEER_WORKER_ID}`
    ).rejects.toMatchObject({ code: '23505', constraint_name: 'worker_credential_hash_unique' })
    await expect(
      fixture.sql`INSERT INTO worker_enrollment
        (id, workspace_id, issued_by, code_hash, created_at, expires_at)
        VALUES (${generateId()}, 'peer', 'issuer', ${'c'.repeat(64)}, ${CREATED_AT}, ${EXPIRES_AT})`
    ).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'worker_enrollment_code_hash_unique',
    })
  })

  it.each(['plaintext-join-secret', 'D'.repeat(64), 'g'.repeat(64), 'a'.repeat(63)])(
    'refuses a noncanonical secret digest (%#)',
    async (digest) => {
      await expect(
        fixture.sql`UPDATE worker SET credential_hash = ${digest} WHERE id = ${WORKER_ID}`
      ).rejects.toMatchObject({ code: '23514', constraint_name: 'worker_credential_hash_check' })
      await expect(
        fixture.sql`UPDATE worker_enrollment SET code_hash = ${digest} WHERE id = ${ENROLLMENT_ID}`
      ).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'worker_enrollment_code_hash_check',
      })
    }
  )

  it.each([
    ['credential_expires_at = created_at', 'worker_credential_lifetime_check'],
    ["revoked_at = created_at - interval '1 second'", 'worker_revoked_at_check'],
    ["platform = 'unknown'", 'worker_platform_check'],
    ["name = '   '", 'worker_name_check'],
    ["name = repeat('x', 129)", 'worker_name_check'],
  ])('rejects invalid device metadata: %s', async (assignment, constraint) => {
    await expect(
      fixture.sql.unsafe(`UPDATE worker SET ${assignment} WHERE id = $1`, [WORKER_ID])
    ).rejects.toMatchObject({ code: '23514', constraint_name: constraint })
  })

  it.each([
    ['expires_at = created_at', 'worker_enrollment_lifetime_check'],
    ["revoked_at = created_at - interval '1 second'", 'worker_enrollment_revoked_at_check'],
    ["consumed_at = created_at + interval '1 hour'", 'worker_enrollment_consumption_check'],
    [`redeemed_worker_id = '${WORKER_ID}'`, 'worker_enrollment_consumption_check'],
    [
      `consumed_at = expires_at, redeemed_worker_id = '${WORKER_ID}'`,
      'worker_enrollment_consumption_check',
    ],
    [
      `consumed_at = created_at - interval '1 second', redeemed_worker_id = '${WORKER_ID}'`,
      'worker_enrollment_consumption_check',
    ],
    [
      `consumed_at = created_at + interval '1 hour', revoked_at = created_at, redeemed_worker_id = '${WORKER_ID}'`,
      'worker_enrollment_consumption_check',
    ],
  ])('rejects contradictory enrollment lifecycle: %s', async (assignment, constraint) => {
    await expect(
      fixture.sql.unsafe(`UPDATE worker_enrollment SET ${assignment} WHERE id = $1`, [
        ENROLLMENT_ID,
      ])
    ).rejects.toMatchObject({ code: '23514', constraint_name: constraint })
  })

  it('retains consumed identity after issuer deletion and allows workspace cascade deletion', async () => {
    await fixture.sql`UPDATE worker_enrollment SET consumed_at = '2030-01-01T01:00:00Z',
      redeemed_worker_id = ${WORKER_ID} WHERE id = ${ENROLLMENT_ID}`
    await fixture.sql`DELETE FROM "user" WHERE id = 'issuer'`
    expect(await fixture.sql`SELECT issued_by, redeemed_worker_id FROM worker_enrollment`).toEqual([
      { issued_by: null, redeemed_worker_id: WORKER_ID },
    ])
    await expect(fixture.sql`DELETE FROM worker WHERE id = ${WORKER_ID}`).rejects.toMatchObject({
      code: '23503',
    })
    await fixture.sql`DELETE FROM workspace WHERE id = 'workspace'`
    expect(await fixture.sql`SELECT id FROM worker_enrollment`).toEqual([])
    expect(await fixture.sql`SELECT id FROM worker`).toEqual([{ id: PEER_WORKER_ID }])
  })

  it('survives DDL replay with enrolled devices, consumption and revocation intact', async () => {
    await fixture.sql`UPDATE worker SET revoked_at = '2030-01-01T02:00:00Z' WHERE id = ${WORKER_ID}`
    await fixture.sql`UPDATE worker_enrollment SET consumed_at = '2030-01-01T01:00:00Z',
      redeemed_worker_id = ${WORKER_ID} WHERE id = ${ENROLLMENT_ID}`
    await fixture.apply()
    expect(await fixture.sql`SELECT count(*)::int AS count FROM worker`).toEqual([{ count: 2 }])
    expect(
      await fixture.sql`SELECT redeemed_worker_id, consumed_at IS NOT NULL AS consumed,
      issued_by FROM worker_enrollment`
    ).toEqual([{ redeemed_worker_id: WORKER_ID, consumed: true, issued_by: 'issuer' }])
    expect(
      await fixture.sql`SELECT revoked_at IS NOT NULL AS revoked FROM worker WHERE id = ${WORKER_ID}`
    ).toEqual([{ revoked: true }])
  })

  it('serializes competing writes of the same enrollment digest across independent sessions', async () => {
    await fixture.sql`BEGIN`
    await fixture.sql.unsafe(insertEnrollment, [
      generateId(),
      'd'.repeat(64),
      CREATED_AT,
      EXPIRES_AT,
    ])
    const competing = fixture.client.begin(async (transaction) => {
      await transaction.unsafe(`SET LOCAL search_path TO "${fixture.schema}"`)
      await transaction.unsafe(insertEnrollment, [
        generateId(),
        'd'.repeat(64),
        CREATED_AT,
        EXPIRES_AT,
      ])
    })
    const rejected = expect(competing).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'worker_enrollment_code_hash_unique',
    })
    await fixture.sql`COMMIT`
    await rejected
    expect(
      await fixture.sql`SELECT count(*)::int AS count FROM worker_enrollment WHERE code_hash = ${'d'.repeat(64)}`
    ).toEqual([{ count: 1 }])
  })
})
