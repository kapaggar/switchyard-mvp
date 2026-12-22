import { existsSync, writeFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { randomBytes, scryptSync } from 'node:crypto'
import { Secret } from 'otpauth'
import { resolve } from 'node:path'

process.umask(0o077)
const dir = resolve(process.env.STATE_DIR || '.state')
const rand = (n = 32) => randomBytes(n).toString('base64url')
const configured = Object.keys(process.env).some((k) =>
  /^SWITCHYARD_(EDITOR|REVIEWER)_(USER|PASSWORD|TOTP)(_FILE)?$/.test(k),
)
function input(key: string) {
  const file = process.env[key + '_FILE']
  if (file && process.env[key] !== undefined) throw Error('Conflicting configuration sources for ' + key)
  if (!file) return process.env[key] || ''
  if (statSync(file).mode & 0o077) throw Error('Protect secret files with mode 0600')
  return readFileSync(file, 'utf8').replace(/\r?\n$/, '')
}
function bootstrap() {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if ((statSync(dir).mode & 0o077) !== 0) throw Error('STATE_DIR requires private permissions (0700).')
  if (existsSync(dir + '/private.json')) {
    if (configured)
      throw Error(
        'Initialization inputs are for an empty volume only. Remove the enrollment variables after provisioning.',
      )
    console.log('Existing settings preserved.')
    return
  }
  if (existsSync(dir + '/postgres/PG_VERSION') || existsSync(dir + '/enrollment.json'))
    throw Error('Incomplete state. Restore the matching private settings before startup.')
  const users: any = Object.create(null),
    spaces: any = {},
    creds: any = {}
  const accounts = configured
    ? [
        ['EDITOR', 'sandbox', 'viewer inspector editor operator'],
        ['REVIEWER', 'sandbox', 'viewer reviewer'],
      ]
    : [
        ['builder', 'sandbox', 'viewer inspector editor operator'],
        ['reviewer', 'sandbox', 'viewer reviewer'],
        ['observer', 'sandbox', 'viewer'],
        ['other', 'second', 'viewer inspector editor operator'],
      ]
  for (const [kind, ws, roles] of accounts) {
    const prefix = 'SWITCHYARD_' + kind + '_'
    const user = configured ? input(prefix + 'USER') : kind
    const pass = configured ? input(prefix + 'PASSWORD') : rand(18)
    const totp = configured
      ? input(prefix + 'TOTP')
          .toUpperCase()
          .replace(/[\s=]/g, '')
      : new Secret({ size: 20 }).base32
    if (
      !/^[a-zA-Z0-9][A-Za-z0-9_.-]{0,63}$/.test(user) ||
      Object.hasOwn(Object.prototype, user) ||
      Object.keys(users).some((k) => k.toLowerCase() === user.toLowerCase())
    )
      throw Error('Provide two distinct valid usernames.')
    if (pass.length < 12 || pass.length > 127)
      throw Error('Each provisioned password must have 12 to 127 characters.')
    if (
      !/^[A-Z2-7]{26,128}$/.test(totp) ||
      Secret.fromBase32(totp).base32 !== totp ||
      Object.values(users).some((v: any) => v.totp === totp)
    )
      throw Error('Use independent canonical Base32 TOTP seeds with at least 128 bits.')
    const salt = rand(16)
    users[user] = {
      salt,
      hash: scryptSync(pass, salt, 32, { N: 32768, maxmem: 64 * 1024 * 1024 }).toString('hex'),
      totp,
      ws,
      roles: roles.split(' '),
    }
    if (!configured) creds[user] = { password: pass, totp_base32: totp }
    if (!spaces[ws])
      spaces[ws] = {
        keys: Object.fromEntries(
          Array.from({ length: 12 }, (_, i) => [
            'build_' + (i + 1),
            'whsec_' + randomBytes(32).toString('base64'),
          ]),
        ),
        dataKey: rand(),
      }
  }
  const write = (name: string, v: any) =>
    writeFileSync(dir + '/' + name, JSON.stringify(v, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
  if (!configured) write('enrollment.json', creds)
  write('private.json', {
    users,
    spaces,
    mac: rand(),
    localDatabase: rand(),
    appDatabase: rand(),
    relayKey: rand(),
    gatewayKey: rand(),
  })
  console.log(
    configured
      ? 'Provisioned two operators. No enrollment file was created.'
      : 'Generated enrollment.json in the private state directory. Enroll separately, then move it to protected storage.',
  )
}
try {
  bootstrap()
} catch (e: any) {
  console.error(
    'Initialization stopped.',
    e.code ? 'Check input file permissions and private state.' : e.message,
  )
  process.exit(1)
}
