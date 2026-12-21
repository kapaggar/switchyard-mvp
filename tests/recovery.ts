import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { db, tx, dir, open, origins } from '../server/core.ts'
import { erase } from '../server/maintenance.ts'
import { signIn, labNew } from './fixtures.ts'
if (!dir.startsWith('/tmp/') || process.env.DATABASE_URL)
  throw Error('Only use the isolated recovery wrapper')
try {
  switch (process.argv[2]) {
    case 'seed': {
      const a = await signIn('builder')
      const ep = await a.call('/v1/endpoints', 'POST', labNew, {}, 201)
      for (const message of ['ping', 'pong']) {
        const r = await fetch(ep.write_url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message }),
        })
        assert.equal(r.status, 202)
        await r.json()
      }
      break
    }
    case 'erase': {
      await tx('sandbox', async (c) => {
        const { rows } = await c.query('SELECT id FROM events ORDER BY received_at')
        assert.equal(rows.length, 2)
        await erase(c, { name: 'builder', ws: 'sandbox' }, rows[0].id)
      })
      break
    }
    case 'check': {
      assert.ok(existsSync(dir + '/restore.hold') && existsSync(dir + '/delivery.paused'))
      const status = await fetch(origins.console + '/health')
      assert.equal(((await status.json()) as any).recovery, true)
      assert.equal((await fetch(origins.console + '/auth/config')).status, 404)
      await assert.rejects(fetch(origins.signed + '/h/test'))
      await assert.rejects(fetch(origins.lab + '/lab/test'))
      await tx('sandbox', async (c) => {
        const { rows } = await c.query('SELECT * FROM events ORDER BY received_at')
        assert.equal(rows.length, 2)
        assert.equal(rows[0].erased, true)
        assert.equal(rows[0].projection, null)
        assert.equal(JSON.parse(open('sandbox', rows[1].id, rows[1].projection).projection).message, 'pong')
      })
      console.log('PASS aged snapshot, post-backup erasure, surviving projection, auth and ingress isolation')
      break
    }
    default:
      throw Error('Specify a drill stage')
  }
} finally {
  await db.end()
}
