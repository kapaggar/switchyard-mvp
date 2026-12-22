import { chromium } from 'playwright-core'
import { origins } from '../server/core.ts'
import { creds } from './fixtures.ts'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
if (!process.env.STATE_DIR?.startsWith('/tmp/')) throw Error('Use the disposable test runner')
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: process.env.TEST_SPKI
    ? ['--no-proxy-server', '--ignore-certificate-errors-spki-list=' + process.env.TEST_SPKI]
    : [],
})
const errors: string[] = []
const snap = async (p: any, n: string) => {
  if (process.env.TEST_SCREENSHOTS)
    await p.screenshot({ path: resolve(process.env.TEST_SCREENSHOTS, n + '.png') })
}
async function signIn(name: string) {
  const p = await browser.newPage({ viewport: { width: 1310, height: 910 } })
  p.setDefaultTimeout(22000)
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 110)))
  p.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('401')) console.log(m.text().slice(0, 110))
  })
  await p.goto(origins.console)
  await p.waitForTimeout(900)
  if (!(await p.getByLabel('Username').count())) {
    console.log('Page startup', (await p.locator('body').innerText()).slice(0, 130))
    await snap(p, 'boot')
  }
  await p.getByLabel('Username').waitFor()
  if (name === 'builder') await snap(p, 'signin')
  const u = creds(name)
  await p.getByLabel('Username').fill(name)
  await p.getByLabel('Password').fill(u.password)
  await p.getByLabel('Authenticator code').fill(u.code)
  await p.getByRole('button', { name: 'Sign in' }).click()
  await p.getByText('Sign out', { exact: false }).waitFor()
  return p
}
try {
  const broken = await browser.newPage()
  await broken.route('**/auth/config', async (route) =>
    route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Missing</h1>' }),
  )
  await broken.goto(origins.console)
  await broken.getByRole('button', { name: 'Retry connection' }).waitFor()
  assert.equal(await broken.getByLabel('Password').count(), 0)
  await broken.unroute('**/auth/config')
  await broken.getByRole('button', { name: 'Retry connection' }).click()
  await broken.getByLabel('Username').waitFor()
  await broken.close()
  console.log('PASS static-only error handling and retry')
  const a = await signIn('builder')
  const click = async (p: any, name: string) => p.getByRole('button', { name, exact: true }).click()
  await click(a, 'Create first endpoint')
  await a.getByLabel('Endpoint name').fill('build_notifications')
  await a.getByLabel('Sender').selectOption('standard-v1')
  await a.getByLabel('Capture').selectOption('build_v1')
  await click(a, 'Create endpoint')
  await click(a, 'Send test event')
  await a.getByText('Test event accepted', { exact: false }).waitFor()
  await click(a, 'View inbox')
  await a.getByText('Verified', { exact: true }).waitFor()
  await click(a, 'Workflow')
  await click(a, 'Generate draft')
  await click(a, 'Run simulation')
  await a.getByText('Ready for an independent reviewer.').waitFor()
  await snap(a, 'workflow')
  console.log('PASS browser login, endpoint, synthetic sender, inspector and draft flow')
  const b = await signIn('reviewer')
  await click(b, 'Workflow')
  await click(b, 'Run simulation')
  b.on('dialog', (d) => d.accept())
  await click(b, 'Publish tested version')
  await b.getByText('Version 1', { exact: true }).waitFor()
  await click(a, 'Inbox')
  a.on('dialog', (d) => d.accept())
  await click(a, 'Rotate URL')
  await click(a, 'Send test event')
  await a.getByText('Test event accepted', { exact: false }).waitFor()
  await click(a, 'View inbox')
  await a.locator('button.record').first().click()
  await a.getByText('succeeded', { exact: true }).waitFor({ timeout: 24000 })
  await click(a, 'Replay without sending')
  await a.getByText('Dry replay', { exact: true }).waitFor()
  await a.waitForTimeout(500)
  await snap(a, 'inbox')
  await a.setViewportSize({ width: 390, height: 844 })
  assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await snap(a, 'mobile')
  await a.getByText('Operations', { exact: false }).click()
  await a.getByText('Recent audit activity').waitFor()
  await a.getByText('Sign out', { exact: false }).click()
  await a.getByLabel('Username').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS browser independent publication, rotation, live trace, replay, mobile width, audit and sign out',
  )
} finally {
  if (errors.length) console.log(errors)
  await browser.close()
}
