import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { Client } from 'pg'

process.umask(0o077)
process.env.SWITCHYARD_HOST = 'apps'
process.env.MODEL_MODE ||= 'cpu'
process.env.STATE_DIR ||= resolve('/tmp/switchyard-hosted')
process.env.CONSOLE_PORT ||= process.env.PORT || '8080'
process.env.SINK_PORT ||= '18083'

const dir = resolve(process.env.STATE_DIR)
const ownerUrl = process.env.OWNER_DATABASE_URL || process.env.DATABASE_URL || ''
if (!ownerUrl) throw Error('DATABASE_URL is required for the hosted profile.')
if (!process.env.PORT && !process.env.CONSOLE_PORT) throw Error('PORT is required for the hosted profile.')

mkdirSync(dir, { recursive: true, mode: 0o700 })

function ssl(url: string) {
  return /sslmode=require|neon\.tech|amazonaws\.com/.test(url) ? { rejectUnauthorized: true } : undefined
}

async function owner() {
  const db = new Client({ connectionString: ownerUrl, ssl: ssl(ownerUrl) })
  await db.connect()
  return db
}

function writeSecret(name: string, value: unknown) {
  writeFileSync(dir + '/' + name, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

const db = await owner()
try {
  await db.query(`CREATE TABLE IF NOT EXISTS hosted_private (
    id int PRIMARY KEY CHECK (id = 1),
    payload jsonb NOT NULL,
    enrollment jsonb NOT NULL,
    setup_open boolean NOT NULL DEFAULT true,
    setup_owner text,
    setup_token text
  )`)
  await db.query('ALTER TABLE hosted_private ADD COLUMN IF NOT EXISTS setup_owner text')
  await db.query('ALTER TABLE hosted_private ADD COLUMN IF NOT EXISTS setup_token text')
  const saved = (
    await db.query('SELECT payload, enrollment, setup_open, setup_owner, setup_token FROM hosted_private WHERE id=1')
  ).rows[0]
  const defaults = ['builder', 'reviewer', 'observer', 'other']
  const renameDefaults = (payload: any, enrollment: any) => {
    if (!defaults.some((name) => payload?.users?.[name])) return { payload, enrollment, changed: false }
    const users: any = {},
      creds: any = {}
    for (const [name, user] of Object.entries(payload.users || {})) {
      const next = defaults.includes(name) ? 'u' + randomBytes(9).toString('hex') : name
      users[next] = user
      if (enrollment?.[name]) creds[next] = enrollment[name]
    }
    return { payload: { ...payload, users }, enrollment: creds, changed: true }
  }
  if (saved) {
    let payload = saved.payload,
      enrollment = saved.enrollment,
      setupOpen = saved.setup_open
    const rotated = renameDefaults(payload, enrollment)
    if (rotated.changed) {
      payload = rotated.payload
      enrollment = rotated.enrollment
      setupOpen = true
    }
    let setupToken = typeof saved.setup_token === 'string' && saved.setup_token.length >= 32 ? saved.setup_token : ''
    if (setupOpen && !setupToken) setupToken = randomBytes(32).toString('base64url')
    if (rotated.changed || setupToken !== saved.setup_token) {
      await db.query(
        'UPDATE hosted_private SET payload=$1::jsonb, enrollment=$2::jsonb, setup_open=$3, setup_token=$4 WHERE id=1',
        [JSON.stringify(payload), JSON.stringify(enrollment), setupOpen, setupToken || saved.setup_token],
      )
    }
    writeSecret('private.json', payload)
    if (setupOpen) {
      writeSecret('enrollment.json', enrollment)
      writeFileSync(dir + '/setup.open', '1\n', { mode: 0o600 })
      writeFileSync(dir + '/setup.token', setupToken + '\n', { mode: 0o600 })
    }
  } else {
    execFileSync(process.execPath, ['scripts/init.ts'], { stdio: 'inherit' })
    const payload = JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
    const enrollment = JSON.parse(readFileSync(dir + '/enrollment.json', 'utf8'))
    const setupToken = randomBytes(32).toString('base64url')
    await db.query(
      'INSERT INTO hosted_private(id, payload, enrollment, setup_open, setup_token) VALUES (1, $1::jsonb, $2::jsonb, true, $3)',
      [JSON.stringify(payload), JSON.stringify(enrollment), setupToken],
    )
    writeFileSync(dir + '/setup.open', '1\n', { mode: 0o600 })
    writeFileSync(dir + '/setup.token', setupToken + '\n', { mode: 0o600 })
  }

  const cfg = JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
  if (!/^[a-zA-Z0-9_-]{40,60}$/.test(cfg.appDatabase)) throw Error('Invalid DB password format')
  const role = (await db.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0]
  let appUrl = ownerUrl
  try {
    if (!(await db.query("SELECT FROM pg_roles WHERE rolname='switchyard'")).rowCount) {
      await db.query("CREATE ROLE switchyard LOGIN NOBYPASSRLS NOSUPERUSER PASSWORD '" + cfg.appDatabase + "'")
    } else {
      await db.query("ALTER ROLE switchyard LOGIN NOBYPASSRLS NOSUPERUSER PASSWORD '" + cfg.appDatabase + "'")
    }
    await db.query(readFileSync('server/schema.sql', 'utf8'))
    const rewritten = new URL(ownerUrl)
    rewritten.username = 'switchyard'
    rewritten.password = cfg.appDatabase
    appUrl = rewritten.toString()
  } catch (e: any) {
    if (role?.rolsuper || role?.rolbypassrls) throw e
    const me = (await db.query('SELECT current_user AS name')).rows[0].name
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(me)) throw Error('Unsupported database role name')
    await db.query(readFileSync('server/schema.sql', 'utf8').replaceAll(' TO switchyard', ' TO ' + me))
    appUrl = ownerUrl
  }
  try {
    await db.query('REVOKE ALL ON hosted_private FROM switchyard')
    await db.query(
      'GRANT SELECT (id, setup_open, setup_owner), UPDATE (setup_open, setup_owner) ON hosted_private TO switchyard',
    )
  } catch {
    // The fallback runtime role is the database owner and must keep full access for restart.
  }
  await db.query('UPDATE hosted_private SET setup_open=$1 WHERE id=1', [existsSync(dir + '/setup.open')])
  process.env.DATABASE_URL = appUrl
} finally {
  await db.end()
}

if (!existsSync('public/app.js')) execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' })

const child = spawn(process.execPath, ['server/main.ts'], {
  stdio: 'inherit',
  env: { ...process.env, SWITCHYARD_HOST: 'apps', DATABASE_URL: process.env.DATABASE_URL },
})
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig))
process.exitCode = await new Promise<number>((resolve) => child.on('exit', (n) => resolve(n ?? 1)))
