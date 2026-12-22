import { existsSync } from 'node:fs'
import { createLocalSecrets } from './init-secrets.ts'

process.umask(0o077)
const dir = await createLocalSecrets()
if (existsSync(dir + '/private.json')) {
  console.log(
    process.env.SWITCHYARD_HOST === 'apps'
      ? 'Hosted secret material ready under STATE_DIR.'
      : 'Created private settings and enrollment.json. Enroll accounts separately, then move the enrollment file to protected storage.',
  )
}