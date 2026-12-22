import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { Secret, TOTP } from 'otpauth'
import { wait } from '../server/util.ts'
const root = mkdtempSync(resolve(tmpdir(), 'switchyard-site-'))
const state = root + '/state'
process.umask(0o077)
const env: Record<string, string> = {
  PATH: process.env.PATH!,
  HOME: root,
  STATE_DIR: state,
  PG_PORT: '55580',
  CONSOLE_PORT: '18530',
  SIGNED_PORT: '18531',
  LAB_PORT: '18532',
  SINK_PORT: '18533',
  MODEL_MODE: 'cpu',
}
const overrides: Record<string, string> = {}
const pass = randomBytes(22).toString('base64url'),
  seed = new Secret({ size: 20 }).base32
const fixtures = {
  EDITOR_USER: 'qa_editor',
  EDITOR_PASSWORD: pass,
  EDITOR_TOTP: seed,
  REVIEWER_USER: 'qa_reviewer',
  REVIEWER_PASSWORD: randomBytes(22).toString('base64url'),
  REVIEWER_TOTP: new Secret({ size: 20 }).base32,
}
const origin = 'http://127.0.0.1:' + env.CONSOLE_PORT
const startPath = resolve('scripts/start.mjs')
const pg = resolve(
  'node_modules/@embedded-postgres/' + process.platform + '-' + process.arch + '/native/bin/pg_ctl',
)
const record = state + '/private.json'
let child: any,
  pgRunning = false
function sync(args: string[], extra: Record<string, string> = {}, expected = 0) {
  const r = spawnSync(process.execPath, args, { env: { ...env, ...extra }, encoding: 'utf8', timeout: 22000 })
  assert.equal(r.status, expected, 'Unexpected status from ' + args[0])
  checkLog(r.stdout + r.stderr)
}
function checkLog(data: string) {
  for (const v of [pass, seed, fixtures.REVIEWER_PASSWORD, fixtures.REVIEWER_TOTP])
    assert.ok(!data.includes(v), 'Secret logged')
}
let captured = ''
async function start(extra: Record<string, string> = {}) {
  child = spawn(process.execPath, [startPath], {
    cwd: root,
    env: { ...env, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => (captured += chunk.toString()))
  for (let i = 0; i < 280; i++) {
    if (child.exitCode !== null) throw Error('Deployment exited before readiness')
    try {
      if ((await fetch(origin + '/ready', { signal: AbortSignal.timeout(600) })).ok) return
    } catch {}
    await wait(200)
  }
  throw Error('Deployment readiness timed out')
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
  child = null
  checkLog(captured)
}
try {
  for (const [k, v] of Object.entries(fixtures)) {
    const path = root + '/' + k
    writeFileSync(path, v, { mode: 0o600 })
    overrides['SWITCHYARD_' + k + '_FILE'] = path
  }
  sync(['scripts/init.ts'], { SWITCHYARD_EDITOR_USER: 'bad' }, 1)
  assert.ok(!existsSync(record))
  sync(['scripts/init.ts'], overrides)
  assert.ok(!existsSync(state + '/enrollment.json'))
  assert.equal(statSync(record).mode & 0o777, 0o600)
  const config = readFileSync(record, 'utf8')
  assert.ok(!config.includes(pass) && !config.includes(fixtures.REVIEWER_PASSWORD))
  const cfg = JSON.parse(config)
  const owner = 'postgres://postgres:' + cfg.localDatabase + '@127.0.0.1:55580/postgres'
  const user = 'postgres://switchyard:' + cfg.appDatabase + '@127.0.0.1:55580/postgres'
  writeFileSync(root + '/dsn', user, { mode: 0o600 })
  sync([startPath, '--check'], { DATABASE_URL: owner }, 1)
  sync([startPath, '--check'], { OWNER_DATABASE_URL: owner }, 1)
  sync([startPath, '--check'], { CONSOLE_PORT: env.LAB_PORT }, 1)
  sync([startPath, '--check'], { CONSOLE_ORIGIN: 'https://mixed.invalid' }, 1)
  sync([startPath, '--check'], { SWITCHYARD_HOST: 'apps' }, 1)
  await start({ PORT: '18999', CURSOR_APP_ID: 'ignored-on-prem' })
  assert.equal(
    (await fetch(origin + '/auth/config', { headers: { 'x-forwarded-host': 'not-trusted.invalid' } })).status,
    200,
  )
  // Call the runtime role check independently of the launcher guard.
  sync(
    [
      '--input-type=module',
      '-e',
      `import {verifyRuntime} from './server/boot.ts';import {db} from './server/core.ts';try{await verifyRuntime();process.exitCode=1}catch(e){if(e.message!=='unsafe_database_role')process.exitCode=1}finally{await db.end()}`,
    ],
    { DATABASE_URL: owner },
  )
  const loginInfo = JSON.stringify({
    name: fixtures.EDITOR_USER,
    password: pass,
    code: new TOTP({ secret: seed }).generate(),
  })
  const login = () =>
    fetch(origin + '/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: loginInfo,
    })
  const r = await Promise.all([login(), login()])
  assert.deepEqual(r.map((v) => v.status).sort(), [200, 401])
  const cookie = r
    .find((x) => x.ok)!
    .headers.get('set-cookie')!
    .split(';')[0]
  const me = async () => fetch(origin + '/v1/session', { headers: { cookie } })
  const principal = (await (await me()).json()) as any
  assert.equal(principal.name, fixtures.EDITOR_USER)
  console.log('PASS credential-file setup, no plaintext enrollment, duplicate TOTP race and owner rejection')
  await stop()
  assert.ok(!existsSync(state + '/postgres/postmaster.pid'))
  const control = (args: string[]) =>
    execFileSync(pg, ['-D', state + '/postgres', '-w', ...args], { stdio: 'ignore', env })
  control([
    '-l',
    state + '/postgres.log',
    '-o',
    "-p 55580 -h 127.0.0.1 -k '' -c log_min_error_statement=panic",
    'start',
  ])
  pgRunning = true
  sync(['scripts/migrate.ts'], { OWNER_DATABASE_URL: owner })
  await start({ DATABASE_URL_FILE: root + '/dsn' })
  assert.equal((await me()).status, 200)
  assert.equal((await login()).status, 401)
  assert.equal(
    (
      await fetch(origin + '/auth/logout', {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': principal.csrf },
      })
    ).status,
    200,
  )
  assert.equal((await me()).status, 401)
  console.log(
    'PASS startup outside project, idempotent migration, external PostgreSQL on loopback, restart session, TOTP reuse denial and logout',
  )
  await stop()
  control(['-m', 'fast', 'stop'])
  pgRunning = false
} finally {
  await stop()
  if (pgRunning)
    execFileSync(pg, ['-D', state + '/postgres', '-w', '-m', 'fast', 'stop'], { stdio: 'ignore', env })
  if (!existsSync(state + '/postgres/postmaster.pid')) rmSync(root, { recursive: true, force: true })
}
