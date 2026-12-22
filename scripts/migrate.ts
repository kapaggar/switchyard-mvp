import { Client } from 'pg'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
const dir = resolve(process.env.STATE_DIR || '.state')
const cfg = JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
const ownerFile = process.env.OWNER_DATABASE_URL_FILE
if (ownerFile && statSync(ownerFile).mode & 0o077) throw Error('Protect migration credentials with mode 0600')
const url =
  (ownerFile ? readFileSync(ownerFile, 'utf8').trim() : process.env.OWNER_DATABASE_URL) ||
  'postgres://postgres:' + cfg.localDatabase + '@127.0.0.1:' + (process.env.PG_PORT || 55438) + '/postgres'
const u = new URL(url)
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
  (u.searchParams.get('sslmode') !== 'verify-full' || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
)
  throw Error('Use verified TLS for the migration connection.')
const db = new Client({ connectionString: url })
try {
  await db.connect()
  await db.query('BEGIN')
  await db.query('SET LOCAL search_path=pg_catalog,public')
  await db.query("SELECT pg_advisory_xact_lock(hashtext('switchyard_schema_v2'))")
  await db.query('SET LOCAL search_path=public,pg_catalog')
  if (!/^[a-zA-Z0-9_-]{40,60}$/.test(cfg.appDatabase)) throw Error('Invalid DB password format')
  if (!(await db.query("SELECT FROM pg_roles WHERE rolname='switchyard'")).rowCount) {
    await db.query("CREATE ROLE switchyard LOGIN NOBYPASSRLS NOSUPERUSER PASSWORD '" + cfg.appDatabase + "'")
  }
  await db.query(readFileSync('server/schema.sql', 'utf8'))
  await db.query('COMMIT')
  console.log('Database schema ready.')
} catch (e: any) {
  await db.query('ROLLBACK').catch(() => {})
  console.error(
    'Database migration stopped. Check owner privileges, the database connection and schema compatibility.',
    /^[A-Z0-9]{5}$/.test(e?.code) ? e.code : '',
  )
  process.exitCode = 1
} finally {
  await db.end()
}
