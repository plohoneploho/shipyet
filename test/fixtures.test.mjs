import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scratch = mkdtempSync(join(tmpdir(), 'release-check-'))
const root = join(scratch, 'demo repos')
const script = fileURLToPath(new URL('../examples/fixtures.mjs', import.meta.url))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
env.GIT_CONFIG_NOSYSTEM = '1'
env.GIT_CONFIG_GLOBAL = join(scratch, 'no-global-config')

const generate = () => execFileSync(process.execPath, [script, root], {
  env: { ...process.env, GIT_DIR: join(scratch, 'unrelated.git'), GIT_AUTHOR_NAME: 'Inherited' },
  stdio: 'pipe',
})
before(() => { generate() })
after(() => rmSync(scratch, { recursive: true, force: true }))

function git(repo, ...args) {
  return execFileSync('git', args, { cwd: join(root, repo), env, encoding: 'utf8' }).trim()
}

function load(repo, file) {
  return import(pathToFileURL(join(root, repo, file)))
}

test('prepared has staged API additions and an unstaged minor version', async () => {
  assert.equal(git('prepared', 'describe', '--tags', '--exact-match'), 'v1.2.3')
  assert.equal(git('prepared', 'diff', '--cached', '--name-only'), 'index.mjs')
  assert.equal(git('prepared', 'diff', '--name-only'), 'CHANGELOG.md\npackage.json')
  assert.equal(JSON.parse(git('prepared', 'show', 'HEAD:package.json')).version, '1.2.3')
  assert.equal(JSON.parse(readFileSync(join(root, 'prepared/package.json'), 'utf8')).version, '1.3.0')
  assert.doesNotMatch(git('prepared', 'show', 'HEAD:index.mjs'), /initials/)
  const { initials } = await load('prepared', 'index.mjs')
  assert.equal(initials('Ada', 'Lovelace'), 'AL')
})

test('reverted adds and removes a feature with no net change', () => {
  assert.equal(git('reverted', 'rev-list', '--count', 'v1.2.3..HEAD'), '2')
  assert.match(git('reverted', 'show', 'HEAD^:index.mjs'), /initials/)
  assert.equal(git('reverted', 'diff', 'v1.2.3'), '')
  assert.equal(git('reverted', 'status', '--porcelain'), '')
})

test('packages exposes a new API and fixes a separate conversion bug', async () => {
  assert.equal(git('packages', 'diff', '--name-only', '@demo/names@1.2.3', '--', 'names'), 'names/index.mjs')
  assert.equal(git('packages', 'diff', '--name-only', '@demo/time@2.0.1', '--', 'time'), 'time/index.mjs')
  assert.doesNotMatch(git('packages', 'show', '@demo/names@1.2.3:names/index.mjs'), /initials/)
  assert.match(git('packages', 'show', '@demo/time@2.0.1:time/index.mjs'), /minutes \* 100/)
  const names = await load('packages', 'names/index.mjs')
  const time = await load('packages', 'time/index.mjs')
  assert.equal(names.initials('Ada', 'Lovelace'), 'AL')
  assert.equal(time.minutesToSeconds(2), 120)
})

test('generator ignores inherited Git identity and refuses to reuse a directory', () => {
  assert.equal(git('prepared', 'log', '-1', '--format=%an <%ae>'), 'Demo Maintainer <demo@example.org>')
  assert.throws(generate, /EEXIST/)
})
