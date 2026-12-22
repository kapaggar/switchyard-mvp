import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomBytes, scryptSync } from 'node:crypto'
import { resolve } from 'node:path'

/** Create private.json and enrollment.json under STATE_DIR when they are missing. */
export async function createLocalSecrets() {
  process.umask(0o077)
  const dir = resolve(process.env.STATE_DIR || '.state')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (existsSync(dir + '/private.json')) return dir
  const { Secret } = await import('otpauth')
  const rand = (n = 32) => randomBytes(n).toString('base64url')
  const hosted = process.env.SWITCHYARD_HOST === 'apps'
  const account = () => 'u' + randomBytes(9).toString('hex')
  const profiles = hosted
    ? [
        [account(), 'sandbox', 'viewer inspector editor operator'],
        [account(), 'sandbox', 'viewer reviewer'],
        [account(), 'sandbox', 'viewer'],
        [account(), 'second', 'viewer inspector editor operator'],
      ]
    : [
        ['builder', 'sandbox', 'viewer inspector editor operator'],
        ['reviewer', 'sandbox', 'viewer reviewer'],
        ['observer', 'sandbox', 'viewer'],
        ['other', 'second', 'viewer inspector editor operator'],
      ]
  const users: any = {},
    spaces: any = {},
    creds: any = {}
  for (const [user, ws, roles] of profiles) {
    const salt = rand(16),
      pass = rand(18),
      totp = new Secret({ size: 20 }).base32
    users[user] = {
      salt,
      hash: scryptSync(pass, salt, 32, { N: 32768, maxmem: 64 * 1024 * 1024 }).toString('hex'),
      totp,
      ws,
      roles: roles.split(' '),
    }
    creds[user] = { password: pass, totp_base32: totp }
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
    writeFileSync(dir + '/' + name, JSON.stringify(v, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  write('private.json', {
    users,
    spaces,
    mac: rand(),
    localDatabase: rand(),
    appDatabase: rand(),
    relayKey: rand(),
    gatewayKey: rand(),
  })
  if (!hosted) write('enrollment.json', creds)
  return dir
}