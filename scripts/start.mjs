import { existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
process.umask(0o077)
const root = fileURLToPath(new URL('../', import.meta.url))
if (process.env.STATE_DIR) process.env.STATE_DIR = resolve(process.env.STATE_DIR)
process.chdir(root)
const env = process.env
const fail = (s) => {
  console.error('Switchyard startup stopped. ' + s)
  process.exit(1)
}
if (env.SWITCHYARD_HOST === 'apps') fail('Use the separate hosted entry point only on the provider.')
const [major, minor] = process.versions.node.split('.').map(Number)
if (major !== 24 || minor < 12) fail('Use Node 24.12 or later in the 24.x series.')
if (process.getuid?.() === 0) fail('Start as an unprivileged service user.')
if (env.DATABASE_URL_FILE) {
  if (env.DATABASE_URL) fail('Supply one source for the runtime database URL.')
  try {
    if (statSync(env.DATABASE_URL_FILE).mode & 0o077)
      fail('Protect the runtime database file with mode 0600.')
    env.DATABASE_URL = readFileSync(env.DATABASE_URL_FILE, 'utf8').trim()
    if (!env.DATABASE_URL) fail('Empty runtime database URL file.')
  } catch {
    fail('Cannot read the runtime database URL file.')
  }
}
if (env.OWNER_DATABASE_URL || env.OWNER_DATABASE_URL_FILE)
  fail('Use npm run migrate separately. Remove owner access from the service environment.')
if (env.DATABASE_URL) {
  try {
    const u = new URL(env.DATABASE_URL)
    if (!['postgres:', 'postgresql:'].includes(u.protocol) || decodeURIComponent(u.username) !== 'switchyard')
      fail('Use a dedicated switchyard runtime database login.')
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
      (u.searchParams.get('sslmode') !== 'verify-full' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    )
      fail('External PostgreSQL requires sslmode=verify-full and trusted TLS.')
  } catch {
    fail('Invalid runtime database configuration.')
  }
}
for (const f of [
  'server/schema.sql',
  'server/boot.ts',
  'server/create-app.ts',
  'server/contracts-bundle.ts',
  'server/main.ts',
  'scripts/pilot.ts',
  'public/index.html',
  'public/app.js',
  'public/style.css',
  'public/favicon.svg',
  'node_modules/pg/package.json',
  'node_modules/@nestjs/core/package.json',
  ...[
    'workflow.schema',
    'notice.schema',
    'classification.schema',
    'build.schema',
    'triage',
    'rules-only',
  ].map((f) => 'contracts/design/workflows/' + f + '.json'),
]) {
  if (!existsSync(f))
    fail(
      'Missing release file ' +
        f +
        '. Install the complete release, including the Node API, schema and built console.',
    )
}
const state = resolve(env.STATE_DIR || '.state')
if (!existsSync(state + '/private.json') && (existsSync(state + '/postgres/PG_VERSION') || env.DATABASE_URL))
  fail(
    'Restore the original private settings. For a new external database, initialize a fresh protected volume first.',
  )
const names = ['CONSOLE', 'SIGNED', 'LAB', 'SINK']
const sockets = names.map((n, i) => [n, Number(env[n + '_PORT'] || 8080 + i)])
if (!env.DATABASE_URL) sockets.push(['PG', Number(env.PG_PORT || 55438)])
const seen = new Set()
for (const [name, port] of sockets) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || seen.has(port))
    fail('Invalid or overlapping ' + name + '_PORT.')
  seen.add(port)
  const inUse = await new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port })
    s.setTimeout(1000)
    s.once('error', (e) => resolve(e.code !== 'ECONNREFUSED'))
    s.once('timeout', () => {
      s.destroy()
      resolve(true)
    })
    s.once('connect', () => {
      s.destroy()
      resolve(true)
    })
  })
  if (inUse) fail(name + '_PORT is occupied or cannot be checked. Check existing service processes.')
}
const hosts = names.slice(0, 3).map((n, i) => env[n + '_ORIGIN'] || 'http://127.0.0.1:' + sockets[i][1])
try {
  const parsed = hosts.map((x) => new URL(x))
  if (parsed.some((u, i) => u.origin !== hosts[i]))
    fail('Use bare origins without paths or trailing slashes.')
  const dev = parsed.every(
    (u, i) => u.hostname === '127.0.0.1' && u.protocol === 'http:' && u.port === String(sockets[i][1]),
  )
  if (
    !dev &&
    (!parsed.every((u) => u.protocol === 'https:') || new Set(parsed.map((u) => u.hostname)).size !== 3)
  )
    fail('Configure three different private HTTPS names or keep all loopback defaults.')
  if (!dev && (env.TEST_QUOTAS === '1' || env.TEST_LOST_ACK === '1'))
    fail('Test mode cannot be served on private origins.')
} catch {
  fail('Invalid origin configuration.')
}
if (process.argv.includes('--check')) {
  console.log(
    'Preflight passed. Runtime, release files, origins and local ports are ready. Database access is checked at startup.',
  )
  process.exit(0)
}
const child = spawn(process.execPath, ['scripts/pilot.ts'], { env, stdio: 'inherit' })
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill('SIGTERM'))
child.on('error', () => fail('Could not start the service.'))
child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
