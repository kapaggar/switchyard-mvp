import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomBytes, scryptSync } from 'node:crypto'
import { Client } from 'pg'

// @embedded-sql

function ssl(url: string) {
  if (['127.0.0.1', '[::1]', 'localhost'].includes(new URL(url).hostname)) return undefined
  return { rejectUnauthorized: true }
}

function secret(name: string) {
  return process.env[name]?.trim() || ''
}

function applyConsoleSecrets(cfg: any) {
  const editorUser = secret('SWITCHYARD_EDITOR_USER')
  const editorPassword = secret('SWITCHYARD_EDITOR_PASSWORD')
  const editorTotp = secret('SWITCHYARD_EDITOR_TOTP')
  const reviewerUser = secret('SWITCHYARD_REVIEWER_USER')
  const reviewerPassword = secret('SWITCHYARD_REVIEWER_PASSWORD')
  const reviewerTotp = secret('SWITCHYARD_REVIEWER_TOTP')
  const reserved = new Set(['builder', 'reviewer', 'observer', 'other'])
  const ready =
    /^[\w.-]{1,64}$/.test(editorUser) &&
    /^[\w.-]{1,64}$/.test(reviewerUser) &&
    editorUser !== reviewerUser &&
    !reserved.has(editorUser) &&
    !reserved.has(reviewerUser) &&
    !Object.hasOwn(Object.prototype, editorUser) &&
    !Object.hasOwn(Object.prototype, reviewerUser) &&
    editorTotp !== reviewerTotp &&
    editorPassword.length >= 12 &&
    editorPassword.length < 128 &&
    reviewerPassword.length >= 12 &&
    reviewerPassword.length < 128 &&
    /^[A-Z2-7]{16,64}$/.test(editorTotp) &&
    /^[A-Z2-7]{16,64}$/.test(reviewerTotp)
  const users: any = Object.create(null)
  if (ready) {
    for (const [user, password, totp, roles] of [
      [editorUser, editorPassword, editorTotp, 'viewer inspector editor operator'],
      [reviewerUser, reviewerPassword, reviewerTotp, 'viewer reviewer'],
    ] as const) {
      // The binding includes the scrypt verifier. Reuse this user's existing
      // random salt so an unchanged identity survives another cold start.
      const oldSalt = cfg.users?.[user]?.salt
      const salt =
        typeof oldSalt === 'string' && /^[A-Za-z0-9_-]{22}$/.test(oldSalt)
          ? oldSalt
          : randomBytes(16).toString('base64url')
      users[user] = {
        salt,
        hash: scryptSync(password, salt, 32, { N: 32768, maxmem: 64 * 1024 * 1024 }).toString('hex'),
        totp,
        ws: 'sandbox',
        roles: roles.split(' '),
      }
    }
  }
  cfg.users = users
  cfg.hostedConfigured = ready
}

function hostedSecret(n = 43) {
  let s = randomBytes(n).toString('base64url')
  if (s.length < 40) s += randomBytes(16).toString('base64url')
  return s.slice(0, Math.min(60, Math.max(40, s.length)))
}

function workspaceSpace() {
  return {
    keys: Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        'build_' + (i + 1),
        'whsec_' + randomBytes(32).toString('base64'),
      ]),
    ),
    dataKey: randomBytes(32).toString('base64url'),
  }
}

function ensureHostedSecrets(cfg: any) {
  if (!cfg || typeof cfg !== 'object') throw Error('hosted_secrets_invalid')
  if (!cfg.spaces || typeof cfg.spaces !== 'object' || !Object.keys(cfg.spaces).length) {
    cfg.spaces = { sandbox: workspaceSpace(), second: workspaceSpace() }
  }
  for (const key of ['mac', 'localDatabase', 'appDatabase', 'relayKey', 'gatewayKey']) {
    if (typeof cfg[key] !== 'string' || !/^[a-zA-Z0-9_-]{40,60}$/.test(cfg[key])) cfg[key] = hostedSecret()
  }
  if (!cfg.users || typeof cfg.users !== 'object') cfg.users = {}
}

function createHostedBootstrap(dir: string) {
  writeFileSync(
    dir + '/private.json',
    JSON.stringify(
      {
        users: {},
        spaces: { sandbox: workspaceSpace(), second: workspaceSpace() },
        mac: hostedSecret(),
        localDatabase: hostedSecret(),
        appDatabase: hostedSecret(),
        relayKey: hostedSecret(),
        gatewayKey: hostedSecret(),
        hostedConfigured: false,
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  )
}

function payloadForDb(cfg: any) {
  const copy = structuredClone(cfg)
  for (const u of Object.values(copy.users || {}) as any[]) {
    if (u && typeof u === 'object') delete u.totp
  }
  return copy
}

async function hasTable(db: Client, name: string) {
  const row = (await db.query('SELECT to_regclass($1) AS t', ['public.' + name])).rows[0]
  return !!row?.t
}

async function switchyardRoleExists(db: Client) {
  return !!(await db.query("SELECT FROM pg_roles WHERE rolname='switchyard'")).rowCount
}

function runtimeOwnerUrl() {
  return (
    process.env.DATABASE_URL_UNPOOLED?.trim() ||
    process.env.POSTGRES_URL_NON_POOLING?.trim() ||
    process.env.OWNER_DATABASE_URL?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    ''
  )
}

function switchyardDatabaseUrl(ownerUrl: string, password: string) {
  const rewritten = new URL(ownerUrl.replace(/^postgres:/, 'postgresql:'))
  rewritten.username = 'switchyard'
  rewritten.password = password
  return rewritten.toString().replace(/^postgresql:/, 'postgres:')
}

async function assertSwitchyardRuntime(url: string) {
  const probe = new Client({ connectionString: url, ssl: ssl(url), connectionTimeoutMillis: 15_000 })
  try {
    await probe.connect()
    const identity = (
      await probe.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user')
    ).rows[0]
    if (!identity || identity.rolsuper || identity.rolbypassrls) throw Error('unsafe_database_role')
  } catch (e: any) {
    const message = e instanceof Error ? e.message : String(e)
    if (message === 'unsafe_database_role') throw e
    if (/password authentication failed|authentication failed/i.test(message))
      throw Error('database_auth_failed')
    if (
      /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout expired|remaining connection slots|does not exist/i.test(
        message,
      )
    )
      throw Error('database_connect_failed')
    throw Error('hosted_database_role_missing')
  } finally {
    try {
      await probe.end()
    } catch {
      // probe may never have connected
    }
  }
}

/** Provision hosted Postgres state, write private.json, and set DATABASE_URL for the app role. */
export async function prepareHosted() {
  process.umask(0o077)
  process.env.SWITCHYARD_HOST = 'apps'
  process.env.MODEL_MODE ||= 'cpu'
  process.env.STATE_DIR ||= resolve('/tmp/switchyard-hosted')
  process.env.CONSOLE_PORT ||= process.env.PORT || '8080'
  process.env.SINK_PORT ||= '18083'

  const dir = resolve(process.env.STATE_DIR)
  const ownerUrl =
    process.env.OWNER_DATABASE_URL?.trim() ||
    process.env.DATABASE_URL_UNPOOLED?.trim() ||
    process.env.POSTGRES_URL_NON_POOLING?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.POSTGRES_PRISMA_URL?.trim() ||
    ''
  if (!ownerUrl) throw Error('database_url_missing')
  mkdirSync(dir, { recursive: true, mode: 0o700 })

  function writeSecret(name: string, value: unknown) {
    writeFileSync(dir + '/' + name, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  }

  const db = new Client({ connectionString: ownerUrl, ssl: ssl(ownerUrl) })
  await db.connect()
  try {
    await db.query('BEGIN')
    await db.query("SELECT pg_advisory_xact_lock(hashtext('switchyard_schema_v2'))")
    await db.query(`CREATE TABLE IF NOT EXISTS hosted_private (
    id int PRIMARY KEY CHECK (id = 1),
    payload jsonb NOT NULL,
    enrollment jsonb NOT NULL,
    setup_open boolean NOT NULL DEFAULT true,
    setup_owner text
  )`)
    await db.query('ALTER TABLE hosted_private ADD COLUMN IF NOT EXISTS setup_owner text')
    const saved = (await db.query('SELECT payload, setup_open FROM hosted_private WHERE id=1')).rows[0]
    if (saved) {
      writeSecret('private.json', saved.payload)
    } else {
      createHostedBootstrap(dir)
      const payload = JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
      await db.query(
        'INSERT INTO hosted_private(id, payload, enrollment, setup_open) VALUES (1, $1::jsonb, $2::jsonb, false)',
        [JSON.stringify(payloadForDb(payload)), '{}'],
      )
    }

    const cfg = JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
    ensureHostedSecrets(cfg)
    applyConsoleSecrets(cfg)
    writeSecret('private.json', cfg)
    await db.query(
      'UPDATE hosted_private SET payload=$1::jsonb, enrollment=$2::jsonb, setup_open=false WHERE id=1',
      [JSON.stringify(payloadForDb(cfg)), '{}'],
    )
    if (!/^[a-zA-Z0-9_-]{40,60}$/.test(cfg.appDatabase)) throw Error('Invalid DB password format')
    const needsSchema =
      !(await hasTable(db, 'app_sessions')) ||
      !(await hasTable(db, 'app_totp_steps')) ||
      !(await db.query("SELECT to_regprocedure('public.claim_run(text[])') IS NOT NULL AS ready")).rows[0]
        .ready
    const needsSessions = !(await hasTable(db, 'console_sessions')) || !(await hasTable(db, 'totp_consumed'))
    if (!(await switchyardRoleExists(db))) {
      await db.query(
        "CREATE ROLE switchyard LOGIN NOBYPASSRLS NOSUPERUSER PASSWORD '" + cfg.appDatabase + "'",
      )
    }
    // Never change the cluster-wide login or its password during a cold start.
    // Pre-existing credentials are checked by the restricted runtime probe.
    if (needsSchema) await db.query(schemaSql)
    if (needsSessions) await db.query(consoleSessionsSql)
    await db.query(hostedSwitchyardGrantsSql)
    await db.query(hostedHardeningSql)
    await db.query('REVOKE ALL ON hosted_private FROM switchyard')
    await db.query('REVOKE ALL ON console_sessions,totp_consumed FROM switchyard')
    await db.query('COMMIT')
    const runtimeUrl = runtimeOwnerUrl() || ownerUrl
    const appUrl = switchyardDatabaseUrl(runtimeUrl, cfg.appDatabase)
    await assertSwitchyardRuntime(appUrl)
    process.env.DATABASE_URL = appUrl
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    await db.end()
  }
}
