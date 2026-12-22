/** Exercise the existing provider handler over loopback. No real hosted state or network. */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Secret, TOTP } from 'otpauth'
import { Client } from 'pg'

process.umask(0o077)
const root = mkdtempSync('/tmp/switchyard-adapter-')
const native = resolve('node_modules/@embedded-postgres/' + process.platform + '-' + process.arch)
const pg = native + '/native/bin/'
await (await import(pathToFileURL(native + '/scripts/hydrate-symlinks.js').href)).hydrateSymlinks()
const data = root + '/cluster'
const api = 'http://127.0.0.1:18585'
const random = () => randomBytes(24).toString('base64url')
const dbPassword = random()
const user = 'profile_check'
const password = random()
const seed = new Secret({ size: 20 }).base32
const owner = 'postgres://postgres:' + dbPassword + '@127.0.0.1:55581/postgres'
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'LANG', 'NO_PROXY', 'no_proxy'].includes(key)) delete process.env[key]
}
Object.assign(process.env, {
  HOME: root,
  STATE_DIR: root + '/runtime',
  CONSOLE_PORT: '18585',
  APP_ORIGIN: api,
  CURSOR_APP_ID: 'isolated-test',
  SWITCHYARD_EDITOR_USER: user,
  SWITCHYARD_EDITOR_PASSWORD: password,
  SWITCHYARD_EDITOR_TOTP: seed,
  SWITCHYARD_REVIEWER_USER: 'review_check',
  SWITCHYARD_REVIEWER_PASSWORD: random(),
  SWITCHYARD_REVIEWER_TOTP: new Secret({ size: 20 }).base32,
})
const ctl = (...args: string[]) =>
  execFileSync(pg + 'pg_ctl', ['-D', data, '-w', ...args], { stdio: 'ignore' })
const { default: handler } = await import('../api/server.ts')
const listener = createServer(handler)
let started = false
let pools: typeof import('../server/core.ts') | undefined
try {
  writeFileSync(root + '/owner', dbPassword + '\n', { mode: 0o600 })
  execFileSync(
    pg + 'initdb',
    [
      '-D',
      data,
      '-U',
      'postgres',
      '--auth=scram-sha-256',
      '--pwfile=' + root + '/owner',
      '--encoding=UTF8',
      '--locale=C',
    ],
    { stdio: 'ignore' },
  )
  ctl('-l', root + '/db.log', '-o', "-p 55581 -h 127.0.0.1 -k '' -c log_min_error_statement=panic", 'start')
  started = true
  listener.listen(18585, '127.0.0.1')
  await once(listener, 'listening')
  const request = (path: string, opt: any = {}) =>
    fetch(api + path, { signal: AbortSignal.timeout(25000), ...opt })
  const offline = await request('/auth/config')
  assert.equal(offline.status, 503)
  assert.deepEqual(await offline.json(), { code: 'unavailable' })
  process.env.OWNER_DATABASE_URL = owner
  const config = await request('/auth/config')
  assert.equal(config.status, 200, 'fresh setup must return JSON')
  assert.deepEqual(await config.json(), { sso: false, configured: true })
  pools = await import('../server/core.ts')
  const login = await request('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: user, password, code: new TOTP({ secret: seed }).generate() }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const me = await request('/v1/session', { headers: { cookie } })
  assert.equal(me.status, 200)
  const identity = (await me.json()) as any
  const create = await request('/v1/endpoints', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': identity.csrf },
    body: JSON.stringify({
      name: 'adapter_check',
      profile: 'lab',
      purpose: 'inspection',
      capture: 'synthetic_preview',
      ack_status: 202,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    }),
  })
  assert.equal(create.status, 201)
  const lab = (await create.json()) as any
  assert.ok(new URL(lab.write_url).origin === api)
  const ack = await request(new URL(lab.write_url).pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"message":"hello"}',
  })
  assert.equal(ack.status, 202)
  const read = await request('/v1/events/' + ((await ack.json()) as any).receipt_id, { headers: { cookie } })
  assert.equal(read.status, 200)
  assert.ok(JSON.stringify(await read.json()).includes('hello'))
  const { prepareHosted } = await import('../api/hosted-setup.ts')
  await prepareHosted()
  assert.equal((await request('/v1/session', { headers: { cookie } })).status, 200)
  const service = new Client({ connectionString: owner })
  await service.connect()
  try {
    const r = await service.query('SELECT payload,enrollment FROM hosted_private WHERE id=1')
    const stored = JSON.stringify(r.rows)
    assert.ok(!stored.includes(password) && !stored.includes(seed))
    assert.deepEqual(r.rows[0].enrollment, {})
    assert.ok(
      !(await service.query("SELECT has_table_privilege('switchyard','hosted_private','SELECT') AS allowed"))
        .rows[0].allowed,
    )
  } finally {
    await service.end()
  }
  console.log(
    'PASS local provider handler, generic startup error, retry, login, projected webhook, repeat setup and session',
  )
} finally {
  if (listener.listening) {
    listener.closeAllConnections()
    listener.close()
  }
  if (pools) await Promise.all([pools.db.end(), pools.work.end(), pools.intake.end()])
  if (started) ctl('-m', 'fast', 'stop')
  if (!existsSync(data + '/postmaster.pid')) rmSync(root, { recursive: true, force: true })
}
