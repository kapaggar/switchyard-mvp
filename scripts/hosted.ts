import { spawn } from 'node:child_process'
import { prepareHosted } from './hosted-setup.ts'

await prepareHosted()

const child = spawn(process.execPath, ['server/main.ts'], {
  stdio: 'inherit',
  env: { ...process.env, SWITCHYARD_HOST: 'apps', DATABASE_URL: process.env.DATABASE_URL },
})
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig))
process.exitCode = await new Promise<number>((resolve) => child.on('exit', (n) => resolve(n ?? 1)))