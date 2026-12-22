import { readFileSync } from 'node:fs'
import { TOTP } from 'otpauth'
import { Webhook } from 'standardwebhooks'
import { cfg, dir, origins } from '../server/core.ts'
import { id } from '../server/util.ts'
import assert from 'node:assert/strict'
export const fixture = { kind: 'build.failed', stage: 'integration', signal: 'runner_offline' }
export const signedNew = {
  name: 'build_probe',
  profile: 'standard-v1',
  purpose: 'build_test',
  key_alias: 'build_1',
  capture: 'build_v1',
  ack_status: 202,
  expires_at: new Date(Date.now() + 86400000).toISOString(),
}
export const labNew = {
  name: 'lab_probe',
  profile: 'lab',
  purpose: 'inspection',
  capture: 'synthetic_preview',
  ack_status: 202,
  expires_at: signedNew.expires_at,
}
export function creds(name: string) {
  const info = JSON.parse(readFileSync(dir + '/enrollment.json', 'utf8'))[name]
  return { name, password: info.password, code: new TOTP({ secret: info.totp_base32 }).generate() }
}
export async function signIn(name: string) {
  const login = await fetch(origins.console + '/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(creds(name)),
  })
  assert.equal(login.status, 200, 'login ' + name)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const session = (await (
    await fetch(origins.console + '/v1/session', { headers: { cookie } })
  ).json()) as any
  const headers = { cookie, 'x-csrf-token': session.csrf }
  return {
    session,
    headers,
    call: async (path: string, method = 'GET', body?: any, more: any = {}, expect = 200) => {
      const r = await fetch(origins.console + path, {
        method,
        headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}), ...more },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = (await r.json()) as any
      assert.equal(
        r.status,
        expect,
        method + ' ' + path.split('/')[2] + ' error ' + data.code + ' status ' + r.status,
      )
      return data
    },
  }
}
export async function send(url: string, body: any, mid = id(), options: any = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  const now = new Date(Date.now() - (options.age || 0))
  const sig = new Webhook(cfg.spaces[options.ws || 'sandbox'].keys[options.key || 'build_1']).sign(
    mid,
    now,
    raw,
  )
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': mid,
      'webhook-timestamp': String(Math.floor(+now / 1000)),
      'webhook-signature': options.invalid ? 'v1,bad' : sig,
    },
    body: raw,
  })
}
export const match = (revision: number) => ({ 'if-match': '"' + revision + '"' })
export const idem = () => ({ 'idempotency-key': id() })
