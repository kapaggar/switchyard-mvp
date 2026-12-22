import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
process.umask(0o077)
const dir = resolve(process.env.STATE_DIR || '.state'),
  port = Number(process.env.PG_PORT || 55438)
if (!process.env.DATABASE_URL && process.getuid?.() === 0)
  throw Error('Run the local PostgreSQL pilot as a non-root user.')
const tool = (file: string) => execFileSync(process.execPath, [file], { stdio: 'inherit' })
tool('scripts/init.ts')
for (const key of Object.keys(process.env))
  if (/^SWITCHYARD_(EDITOR|REVIEWER)_/.test(key)) delete process.env[key]
if (!existsSync('public/app.js')) tool('scripts/build.mjs')
let stop: () => void = () => {}
if (!process.env.DATABASE_URL) {
  const base = resolve('node_modules/@embedded-postgres/' + process.platform + '-' + process.arch)
  const bin = base + '/native/bin/'
  if (!existsSync(bin + 'initdb'))
    throw Error(
      'Use Linux x64/arm64 or macOS with optional dependencies, or configure a private PostgreSQL server.',
    )
  await (await import(pathToFileURL(base + '/scripts/hydrate-symlinks.js').href)).hydrateSymlinks()
  const data = dir + '/postgres'
  if (!existsSync(data + '/PG_VERSION')) {
    const pw = dir + '/init.pw'
    writeFileSync(pw, JSON.parse(readFileSync(dir + '/private.json', 'utf8')).localDatabase + '\n', {
      mode: 0o600,
    })
    try {
      execFileSync(
        bin + 'initdb',
        [
          '-D',
          data,
          '-U',
          'postgres',
          '--auth=scram-sha-256',
          '--pwfile=' + pw,
          '--encoding=UTF8',
          '--locale=C',
        ],
        { stdio: 'pipe' },
      )
    } finally {
      unlinkSync(pw)
    }
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port')
  const control = (args: string[]) =>
    execFileSync(bin + 'pg_ctl', ['-D', data, '-w', ...args], { stdio: 'inherit' })
  control([
    '-l',
    dir + '/postgres.log',
    '-o',
    `-p ${port} -h 127.0.0.1 -k '' -c log_min_error_statement=panic -c log_parameter_max_length_on_error=0`,
    'start',
  ])
  stop = () => {
    if (existsSync(data + '/postmaster.pid')) control(['-m', 'fast', 'stop'])
  }
}
let child: any
let exiting = false
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => {
    if (exiting) return
    exiting = true
    child?.kill('SIGTERM')
  })
try {
  if (!process.env.DATABASE_URL || process.env.OWNER_DATABASE_URL) tool('scripts/migrate.ts')
  const env = { ...process.env }
  delete env.OWNER_DATABASE_URL
  child = spawn(process.execPath, ['server/main.ts'], { stdio: 'inherit', env })
  process.exitCode = await new Promise<number>((resolve) => child.on('exit', (n: number) => resolve(n ?? 1)))
} finally {
  stop()
}
