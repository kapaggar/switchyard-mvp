import {
  existsSync,
  readFileSync,
  writeFileSync,
  createReadStream,
  createWriteStream,
  statSync,
  openSync,
  readSync,
  closeSync,
  appendFileSync,
  mkdirSync,
  rmSync,
  cpSync,
  mkdtempSync,
  linkSync,
} from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { requireIt } from '../server/util.ts'
// Offline physical backup of the embedded PostgreSQL pilot. Use a database-native process for external PostgreSQL.
process.umask(0o077)
const [op, targetArg, restoreArg] = process.argv.slice(2)
if (
  !['save', 'restore'].includes(op) ||
  !targetArg ||
  !process.env.SNAPSHOT_KEY_FILE ||
  process.env.DATABASE_URL ||
  process.env.DATABASE_URL_FILE
)
  throw Error(
    'Specify save ARCHIVE or restore ARCHIVE NEW_DIRECTORY, plus SNAPSHOT_KEY_FILE for a local pilot.',
  )
const target = resolve(targetArg),
  state = resolve(process.env.STATE_DIR || '.state')
const key = readFileSync(process.env.SNAPSHOT_KEY_FILE)
requireIt(key.length === 32)
if (existsSync(join(state, 'postgres/postmaster.pid')))
  throw Error('Stop the pilot before taking or restoring a snapshot.')
const magic = Buffer.from('SWY001')
if (op === 'save') {
  if (existsSync(target) || target.startsWith(state + '/')) throw Error('Use a new external archive path.')
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv)
  const staging = mkdtempSync(join(dirname(target), '.creating-'))
  const tmp = join(staging, 'snapshot')
  try {
    const items = ['postgres', 'private.json', 'sink', 'erasure'].filter((x) => existsSync(join(state, x)))
    requireIt(items.includes('postgres') && items.includes('private.json'))
    writeFileSync(tmp, Buffer.concat([magic, iv]), { flag: 'wx' })
    const pack = spawn('tar', ['-C', state, '-czf', '-', ...items], { stdio: ['ignore', 'pipe', 'inherit'] })
    const done = once(pack, 'exit')
    await pipeline(pack.stdout, cipher, createWriteStream(tmp, { flags: 'a' }))
    requireIt((await done)[0] === 0)
    appendFileSync(tmp, cipher.getAuthTag(), { flush: true })
    linkSync(tmp, target)
    console.log('Encrypted snapshot created.')
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
} else {
  if (!restoreArg || existsSync(restoreArg)) throw Error('Use a fresh restore directory.')
  const restore = resolve(restoreArg)
  const size = statSync(target).size,
    head = Buffer.alloc(18),
    tag = Buffer.alloc(16),
    fd = openSync(target, 'r')
  try {
    readSync(fd, head, 0, 18, 0)
    readSync(fd, tag, 0, 16, size - 16)
  } finally {
    closeSync(fd)
  }
  requireIt(head.subarray(0, 6).equals(magic) && size > 34)
  const plaintext = mkdtempSync(join(dirname(restore), '.decrypt-'))
  try {
    const dec = createDecipheriv('aes-256-gcm', key, head.subarray(6))
    dec.setAuthTag(tag)
    const tmp = join(plaintext, 'state.tgz')
    await pipeline(
      createReadStream(target, { start: 18, end: size - 17 }),
      dec,
      createWriteStream(tmp, { flags: 'wx' }),
    )
    mkdirSync(restore, { mode: 0o700 })
    writeFileSync(join(restore, 'restore.hold'), 'Incomplete restore. Keep isolated.\n', {
      flag: 'wx',
      flush: true,
    })
    execFileSync('tar', ['-xzf', tmp, '-C', restore])
    const latest = resolve(process.env.ERASURE_DIR || join(state, 'erasure'))
    if (existsSync(latest)) cpSync(latest, join(restore, 'erasure'), { recursive: true })
    writeFileSync(
      join(restore, 'delivery.paused'),
      'Reconcile receipts and remote acknowledgements before removing this marker.\n',
    )
    writeFileSync(
      join(restore, 'restore.hold'),
      'Workers are paused until source revocations and pending deliveries have been reconciled.\n',
    )
    console.log('Authenticated restore complete. Workers and delivery remain paused.')
  } finally {
    rmSync(plaintext, { recursive: true, force: true })
  }
}
