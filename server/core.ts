import { createHmac, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { readFileSync, statSync, existsSync } from 'node:fs'
import { Pool } from 'pg'
import type { PoolClient } from 'pg'
import { digest, requireIt, stable, isId } from './util.ts'
export const env = process.env
export const hosted = env.SWITCHYARD_HOST === 'apps'
export const serverlessRuntime =
  hosted && (!!env.VERCEL || !!env.AWS_LAMBDA_FUNCTION_NAME || !!env.CURSOR_APP_ID)
export const dir = resolve(env.STATE_DIR || '.state')
if ((env.TEST_LOST_ACK === '1' || env.TEST_QUOTAS === '1') && !dir.startsWith('/tmp/switchyard-test-'))
  throw Error('Test switches require an isolated temporary state directory.')
export const settings = () => JSON.parse(readFileSync(dir + '/private.json', 'utf8'))
export const cfg = settings()
if (
  !serverlessRuntime &&
  existsSync(dir + '/private.json') &&
  (statSync(dir + '/private.json').mode & 0o077) !== 0
)
  throw Error('Set private.json permissions to 0600')
export const spaces = Object.keys(cfg.spaces)
export const ports = {
  console: +(env.CONSOLE_PORT || (hosted && env.PORT) || 8080),
  signed: +(env.SIGNED_PORT || 8081),
  lab: +(env.LAB_PORT || 8082),
  sink: +(env.SINK_PORT || 8083),
}
const hostedOrigin =
  env.APP_ORIGIN ||
  env.CURSOR_APP_URL ||
  (env.CURSOR_APP_HOST ? 'https://' + env.CURSOR_APP_HOST : '') ||
  'https://switchyard.apps.grok.bot'
const localOrigins = {
  console: env.CONSOLE_ORIGIN || 'http://127.0.0.1:' + ports.console,
  signed: env.SIGNED_ORIGIN || 'http://127.0.0.1:' + ports.signed,
  lab: env.LAB_ORIGIN || 'http://127.0.0.1:' + ports.lab,
}
function currentOrigin() {
  if (!hosted) return localOrigins.console
  if (env.APP_ORIGIN) return env.APP_ORIGIN
  if (publicHost.startsWith('127.0.0.1:') || publicHost.startsWith('localhost:'))
    return 'http://' + publicHost
  if (publicHost) return 'https://' + publicHost
  return hostedOrigin
}
export const origins = {
  get console() {
    return hosted ? currentOrigin() : localOrigins.console
  },
  get signed() {
    return hosted ? currentOrigin() : localOrigins.signed
  },
  get lab() {
    return hosted ? currentOrigin() : localOrigins.lab
  },
}
for (const o of hosted ? [hostedOrigin] : Object.values(localOrigins)) {
  const u = new URL(o)
  requireIt(
    o === u.origin && (u.protocol === 'https:' || (u.hostname === '127.0.0.1' && u.protocol === 'http:')),
  )
}
if (!hosted) requireIt(new Set(Object.values(localOrigins).map((x) => new URL(x).host)).size === 3)
export const loopback = '127.0.0.1'
export const addr = hosted ? '0.0.0.0' : loopback
export let publicHost = hosted ? new URL(hostedOrigin).host : ''
export function requestHost(headers: { host?: string; 'x-forwarded-host'?: string | string[] }) {
  if (!hosted) return headers.host
  const forwarded = headers['x-forwarded-host']
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded
  const first = String(value || '')
    .split(',')[0]
    .trim()
  return first || headers.host
}
function hostedPublicHost(host: string) {
  return (
    host === new URL(hostedOrigin).host ||
    (!!env.APP_HOST && host === env.APP_HOST) ||
    (!!env.CURSOR_APP_HOST && host === env.CURSOR_APP_HOST)
  )
}
export function hostAllowed(host: string | undefined, expected: string) {
  if (!host) return false
  if (host === expected) return true
  if (!hosted) return false
  return (
    hostedPublicHost(host) || host === '127.0.0.1:' + ports.console || host === 'localhost:' + ports.console
  )
}
export function noteHost(host: string | undefined) {
  if (hosted && host && hostedPublicHost(host)) publicHost = host
}
export function originAllowed(origin: string | undefined, reqHost?: string) {
  if (!origin) return true
  if (origin === origins.console) return true
  if (!hosted) return false
  const host = reqHost || publicHost
  if (origin === 'https://' + host || origin === 'http://' + host) return true
  try {
    const u = new URL(origin)
    return u.origin === origin && u.protocol === 'https:' && hostedPublicHost(u.host)
  } catch {
    return false
  }
}
export const cookieSecure = hosted || origins.console.startsWith('https:')
function fromFile() {
  if (!env.DATABASE_URL_FILE) return
  if (statSync(env.DATABASE_URL_FILE).mode & 0o077) throw Error('Protect the database secret with mode 0600')
  const dsn = readFileSync(env.DATABASE_URL_FILE, 'utf8').trim()
  if (!dsn) throw Error('Empty database secret')
  return dsn
}
export const dsn =
  env.DATABASE_URL ||
  fromFile() ||
  'postgres://switchyard:' + cfg.appDatabase + '@127.0.0.1:' + (env.PG_PORT || 55438) + '/postgres'
function mk(max: number) {
  const pool = new Pool({
    connectionString: dsn,
    max,
    connectionTimeoutMillis: serverlessRuntime ? 12000 : 3000,
    idleTimeoutMillis: serverlessRuntime ? 5000 : 15000,
    statement_timeout: serverlessRuntime ? 15000 : 5000,
    ssl: ['127.0.0.1', '[::1]', 'localhost'].includes(new URL(dsn).hostname)
      ? undefined
      : { rejectUnauthorized: true },
  })
  pool.on('error', () => console.error('Database connection interrupted'))
  return pool
}
export const db = mk(serverlessRuntime ? 2 : 12),
  // Keep the 16-connection intake budget. A lab burst must not exhaust
  // the signed workflow listener's PostgreSQL connections.
  intake = {
    lab: mk(serverlessRuntime ? 1 : 12),
    signed: mk(serverlessRuntime ? 1 : 4),
    async end() {
      await Promise.all([this.lab.end(), this.signed.end()])
    },
  },
  work = mk(serverlessRuntime ? 1 : 8)
export type DB = PoolClient
export type User = { name: string; ws: string; roles: string[] }
export function role(u: User, ...roles: string[]) {
  requireIt(
    roles.some((r) => u.roles.includes(r)),
    403,
    'forbidden',
  )
}
export const mac = (v: string | Buffer) =>
  createHmac('sha256', Buffer.from(cfg.mac, 'base64url')).update(v).digest('hex')
export function seal(ws: string, rid: string, data: any) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', Buffer.from(cfg.spaces[ws].dataKey, 'base64url'), iv)
  c.setAAD(Buffer.from(ws + ':' + rid))
  return Buffer.concat([iv, c.update(JSON.stringify(data)), c.final(), c.getAuthTag()]).toString('base64')
}
export function open(ws: string, rid: string, data: string) {
  const v = Buffer.from(data, 'base64'),
    c = createDecipheriv('aes-256-gcm', Buffer.from(cfg.spaces[ws].dataKey, 'base64url'), v.subarray(0, 12))
  c.setAAD(Buffer.from(ws + ':' + rid))
  c.setAuthTag(v.subarray(-16))
  return JSON.parse(Buffer.concat([c.update(v.subarray(12, -16)), c.final()]).toString())
}
export async function tx<T>(ws: string, fn: (c: DB) => Promise<T>, pool = db): Promise<T> {
  requireIt(spaces.includes(ws) && /^[a-z][a-z0-9_]{0,31}$/.test(ws), 403, 'workspace')
  const c = await pool.connect()
  try {
    await c.query("BEGIN; SET LOCAL app.space = '" + ws + "'")
    const result = await fn(c)
    await c.query('COMMIT')
    return result
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}
export async function one(c: DB, q: string, args: any[] = []) {
  const r = (await c.query(q, args)).rows[0]
  requireIt(r, 404, 'not_found')
  return r
}
export async function audit(c: DB, u: User, action: string, res: string | null = null, context: any = {}) {
  await c.query('INSERT INTO audit(space,actor,action,resource,context) VALUES ($1,$2,$3,$4,$5)', [
    u.ws,
    mac(u.name).slice(0, 16),
    action,
    res,
    context,
  ])
}
export async function feed(c: DB, ep: string, event: string, kind = 'receipt') {
  await c.query(
    `WITH n AS (UPDATE endpoints SET seq=seq+1 WHERE id=$1 RETURNING space,seq)
 INSERT INTO feed(space,endpoint_id,seq,event_id,kind) SELECT space,$1,seq,$2,$3 FROM n`,
    [ep, event, kind],
  )
}
export async function command(c: DB, u: User, req: any, fn: () => Promise<any>) {
  const key = req.headers['idempotency-key']
  requireIt(isId(key), 400, 'idempotency_key_required')
  const hash = digest(stable([req.method, req.url, req.body ?? null, req.headers['if-match'] ?? null]))
  const inserted = await c.query(
    'INSERT INTO commands(space,actor,key,digest) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [u.ws, u.name, key, hash],
  )
  if (!inserted.rowCount) {
    const saved = await one(c, 'SELECT * FROM commands WHERE actor=$1 AND key=$2', [u.name, key])
    requireIt(saved.digest === hash, 409, 'idempotency_conflict')
    return saved.result
  }
  const value = await fn()
  await c.query('UPDATE commands SET result=$1 WHERE key=$2 AND actor=$3', [value, key, u.name])
  return value
}
export function revision(req: any, row: any) {
  requireIt(req.headers['if-match'] === '"' + row.revision + '"', 412, 'stale_revision')
}
export const policy = digest(
  stable({
    version: '1.0.0',
    model: env.MODEL_ID || 'cpu-v1',
    backend: env.MODEL_MODE || 'cpu',
    connector: 'local-qa-sink-v1',
    revision: env.POLICY_REVISION || '1',
  }),
)
