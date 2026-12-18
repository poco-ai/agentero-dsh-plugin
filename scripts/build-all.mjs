import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tsc = join(root, 'node_modules/typescript/bin/tsc')
const packages = ['host', 'library', 'notes', 'pdf']
const noEmit = process.argv.includes('--noEmit')

function run(cwd, args) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

for (const name of packages) {
  const dir = join(root, 'packages', name)
  const emit = noEmit ? ['--noEmit'] : []
  if (!noEmit) rmSync(join(dir, 'lib'), { recursive: true, force: true })
  run(dir, [tsc, '-p', 'tsconfig.json', ...emit])
  run(dir, [tsc, '-p', 'tsconfig.client.json', ...emit])
  if (!noEmit) {
    run(dir, [join(root, 'scripts/build-client.mjs')])
    if (name === 'host') {
      const hostRequire = createRequire(join(dir, 'package.json'))
      const mermaidSource = hostRequire.resolve('mermaid/dist/mermaid.min.js')
      const vendorDir = join(dir, 'lib/vendor')
      mkdirSync(vendorDir, { recursive: true })
      copyFileSync(mermaidSource, join(vendorDir, 'mermaid.min.js'))
    }
    const client = readFileSync(join(dir, 'lib/client.js'), 'utf8')
    if (!client.startsWith('window.__ModuleLoader__.load(')) {
      throw new Error(`${name}: lib/client.js does not start with __ModuleLoader__.load`)
    }
    run(dir, ['--check', 'lib/index.js'])
    run(dir, ['--check', 'lib/client.js'])
  }
}
