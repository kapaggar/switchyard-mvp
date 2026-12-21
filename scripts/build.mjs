import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, copyFileSync, readFileSync } from 'node:fs'

async function buildToolsPresent() {
  try {
    await import('esbuild')
    await import('@babel/core')
    return existsSync('node_modules/@angular/compiler-cli/bundles/src/bin/ngc.js')
  } catch {
    return false
  }
}

if (!(await buildToolsPresent())) {
  if (existsSync('public/app.js') && existsSync('public/index.html')) {
    console.log('Build tools unavailable; using committed Angular console.')
    process.exit(0)
  }
  throw Error('Build tools missing and public/app.js is not present.')
}

const { build } = await import('esbuild')
const { transformAsync } = await import('@babel/core')
const linker = (await import('@angular/compiler-cli/linker/babel')).default

mkdirSync('public', { recursive: true })
execFileSync(
  process.execPath,
  ['node_modules/@angular/compiler-cli/bundles/src/bin/ngc.js', '-p', 'web/tsconfig.json'],
  { stdio: 'inherit' },
)
const angular = {
  name: 'angular-aot',
  setup(ctx) {
    ctx.onLoad({ filter: /\.mjs$/ }, async ({ path }) => {
      if (!path.includes('@angular')) return
      const code = readFileSync(path, 'utf8')
      if (!code.includes('ngDeclare')) return
      const result = await transformAsync(code, {
        filename: path,
        babelrc: false,
        configFile: false,
        plugins: [linker],
        compact: true,
      })
      return { contents: result.code, loader: 'js' }
    })
  },
}
await build({
  plugins: [angular],
  entryPoints: ['out/main.js'],
  outfile: 'public/app.js',
  format: 'esm',
  target: 'es2016',
  bundle: true,
  minify: true,
  legalComments: 'eof',
  define: { ngDevMode: 'false' },
})
for (const name of ['style.css', 'index.html', 'favicon.svg']) copyFileSync('web/' + name, 'public/' + name)
console.log('Built local Angular console.')
