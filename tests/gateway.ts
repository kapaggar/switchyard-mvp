import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:https'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { plans } from '../server/workflow.ts'
// A temporary, mutually authenticated local test double exercises the bounded HTTP exchange.
// This process and the pilot never share a database. These are not model accuracy tests.
const temp = mkdtempSync('/tmp/switchyard-gateway-')
process.umask(0o077)
try {
  function ssl(...args: string[]) {
    execFileSync('openssl', args, { cwd: temp, stdio: 'ignore' })
  }
  ssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-keyout',
    'tls.key',
    '-out',
    'tls.crt',
    '-subj',
    '/CN=gateway.test',
    '-addext',
    'subjectAltName=DNS:gateway.test',
  )
  const cert = readFileSync(temp + '/tls.crt'),
    key = readFileSync(temp + '/tls.key')
  const seen: any[] = []
  let behavior = 'ok'
  const test = createServer(
    { cert, key, ca: cert, requestCert: true, rejectUnauthorized: true },
    async (req, res) => {
      let bytes = ''
      for await (const b of req) bytes += b.toString()
      seen.push({ url: req.url, body: JSON.parse(bytes) })
      if (behavior === 'redirect') {
        res.writeHead(302, { location: '/not-permitted' })
        res.end()
        return
      }
      if (behavior === 'pause') {
        setTimeout(() => res.end(), 500)
        return
      }
      const response =
        behavior === 'extra'
          ? { label: 'test', extra: true }
          : behavior === 'plan'
            ? plans.triage
            : { label: 'infra' }
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: behavior === 'partial' ? 'length' : 'stop',
              message: { content: JSON.stringify(response) },
            },
          ],
        }),
      )
    },
  )
  test.listen(0, '127.0.0.1')
  await once(test, 'listening')
  try {
    Object.assign(process.env, {
      MODEL_MODE: 'vllm',
      MODEL_HOST: 'gateway.test',
      MODEL_IP: '127.0.0.1',
      MODEL_ID: 'local-fixture',
      MODEL_PORT: String((test.address() as any).port),
      MODEL_CA: temp + '/tls.crt',
      MODEL_CERT: temp + '/tls.crt',
      MODEL_TLS_KEY: temp + '/tls.key',
      STATE_DIR: temp,
    })
    delete process.env.MODEL_KEY_FILE
    const { classify, propose } = await import('../server/model.ts')
    const input = { stage: 'unit', signal: 'runner_offline', unapproved: 'FAKE_CREDENTIAL_CANARY' }
    assert.deepEqual(await classify(input, 5000), { label: 'infra' })
    const message = seen[0].body
    assert.equal(seen[0].url, '/v1/chat/completions')
    assert.equal(message.tools, undefined)
    assert.ok(!JSON.stringify(message).includes(input.unapproved))
    assert.deepEqual(JSON.parse(message.messages[1].content), { stage: 'unit', signal: 'runner_offline' })
    assert.ok(message.structured_outputs.json)
    behavior = 'plan'
    assert.deepEqual(await propose('Classify failed builds and send to QA', null, 'author'), plans.triage)
    for (behavior of ['partial', 'extra', 'redirect', 'pause']) {
      assert.equal(await classify(input, behavior === 'pause' ? 120 : 5000), null)
    }
    const count = seen.length
    process.env.MODEL_IP = '192.0.2.1'
    assert.equal(await classify(input, 1000), null)
    assert.equal(count, seen.length)
    console.log(
      'PASS local mTLS model protocol, minimal fields, plan validation, partial output, schema violation, redirect, timeout and address restriction',
    )
  } finally {
    test.closeAllConnections()
    test.close()
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
