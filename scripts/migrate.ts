import { Client } from 'pg'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const dir = resolve(process.env.STATE_DIR || '.state')
const cfg = JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
const url =
  process.env.OWNER_DATABASE_URL ||
  'postgres://postgres:' + cfg.localDatabase + '@127.0.0.1:' + (process.env.PG_PORT || 55438) + '/postgres'
const db = new Client({ connectionString: url })
await db.connect()
try {
  await db.query('BEGIN')
  if (!/^[a-zA-Z0-9_-]{40,60}$/.test(cfg.appDatabase)) throw Error('Invalid DB password format')
  if (!(await db.query("SELECT FROM pg_roles WHERE rolname='switchyard'")).rowCount) {
    await db.query("CREATE ROLE switchyard LOGIN NOBYPASSRLS NOSUPERUSER PASSWORD '" + cfg.appDatabase + "'")
  }
  await db.query(readFileSync('server/schema.sql', 'utf8'))
  await db.query('COMMIT')
  console.log('Database schema ready.')
} finally {
  await db.end()
}
