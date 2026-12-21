import { createSwitchyard } from './create-app.ts'

process.umask(0o077)

async function start() {
  const runtime = await createSwitchyard({ listen: true })
  let stopped = false
  const shutdown = async () => {
    if (stopped) return
    stopped = true
    await runtime.shutdown()
    process.exit(0)
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void shutdown())
}
start().catch((e) => {
  console.error('Startup failed', e.code || e.name)
  process.exit(1)
})