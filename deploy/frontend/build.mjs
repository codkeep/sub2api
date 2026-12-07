import { spawnSync } from 'node:child_process'
import { assemble } from './assemble.mjs'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
const web = join(repo, 'backend', 'internal', 'web')
const temp = join(repo, 'tmp')
const output = join(web, 'dist')

// Only replace generated files within the checkout; refuse redirected paths.
function verifyLocal(path) {
  if (!path.startsWith(repo + sep) || realpathSync(dirname(path)) !== dirname(path) ||
      (existsSync(path) && realpathSync(path) !== path)) {
    throw new Error(`Unexpected build path: ${path}`)
  }
}

function build(project, variant, target) {
  const cwd = join(repo, project)
  const outDir = relative(cwd, target).split(sep).join('/')
  const args = ['run', 'build', '--base', '/', '--assetsDir', `assets/${variant}`, '--outDir', outDir, '--emptyOutDir']
  const options = {
    cwd,
    stdio: 'inherit',
    // Local preview dotenv files must never select an API host for a release.
    env: { ...process.env, NODE_ENV: 'production', VITE_API_BASE_URL: '/api/v1', VITE_GATEWAY_BASE_URL: '', VITE_WS_BASE_URL: '' },
  }
  if (!args.every(arg => /^[\w./-]+$/.test(arg))) throw new Error('Unexpected build arguments')
  const result = process.platform === 'win32'
    ? spawnSync(`pnpm ${args.join(' ')}`, { ...options, shell: true })
    : spawnSync('pnpm', args, options)
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${project} build failed (exit ${result.status ?? result.signal})`)
}

verifyLocal(temp)
mkdirSync(temp, { recursive: true })
const stage = mkdtempSync(join(temp, 'frontend-release-'))
const backup = join(stage, 'previous-dist')
try {
  const legacy = join(stage, 'legacy')
  const portal = join(stage, 'portal')
  const dist = join(stage, 'dist')
  build('frontend', 'legacy', legacy)
  build('admin-frontend-user', 'portal', portal)
  assemble(legacy, portal, dist)
  mkdirSync(web, { recursive: true })
  verifyLocal(output)
  verifyLocal(dist)
  if (existsSync(output)) renameSync(output, backup)
  try {
    renameSync(dist, output)
  } catch (error) {
    if (existsSync(backup)) renameSync(backup, output)
    throw error
  }
  console.log(`Both frontend entries assembled in ${relative(repo, output)}`)
} finally {
  verifyLocal(stage)
  if (existsSync(backup) && !existsSync(output)) {
    // Preserve the former release if Windows could not restore it in-place.
    console.error(`Could not restore the former frontend dist; retained at ${backup}`)
  } else {
    rmSync(stage, { recursive: true, force: true })
  }
}
