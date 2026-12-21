const hosted =
  process.env.SWITCHYARD_HOST === 'apps' ||
  !!process.env.CURSOR_APP_ID ||
  (!!process.env.DATABASE_URL && !!process.env.PORT)
if (hosted) await import('./hosted.ts')
else await import('../server/main.ts')
