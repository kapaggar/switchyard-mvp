import { spawn } from 'node:child_process'
import { prepareHosted } from './hosted-setup.ts'

await prepareHosted()

const env = { ...process.env }
for (const key of Object.keys(env))
  if (
    /^(OWNER_DATABASE_URL|POSTGRES_.*URL.*|DATABASE_URL_UNPOOLED|SWITCHYARD_(EDITOR|REVIEWER)_.*)$/.test(key)
  )
    delete env[key]
const child = spawn(process.execPath, ['server/main.ts'], {
  stdio: 'inherit',
  env,
})
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig))
process.exitCode = await new Promise<number>((resolve) => child.on('exit', (n) => resolve(n ?? 1)))
