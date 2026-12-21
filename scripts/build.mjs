import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, readFileSync } from 'node:fs'
mkdirSync('public', { recursive: true })
execFileSync(
  process.execPath,
  ['node_modules/@angular/compiler-cli/bundles/src/bin/ngc.js', '-p', 'web/tsconfig.json'],
  { stdio: 'inherit' },
)
import { transformAsync } from '@babel/core'
import linker from '@angular/compiler-cli/linker/babel'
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
