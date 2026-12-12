import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

const project = resolve(import.meta.dirname, '..')
const target = resolve(project, process.env.CARGO_TARGET_DIR || 'target')
const binary = join(target, 'debug', process.platform === 'win32' ? 'shipyet.exe' : 'shipyet')
const scratch = mkdtempSync(join(tmpdir(), 'shipyet-cli-'))
const root = join(scratch, 'demo repos')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
env.GIT_CEILING_DIRECTORIES = scratch
env.GIT_CONFIG_NOSYSTEM = '1'
env.GIT_CONFIG_GLOBAL = join(scratch, 'no-global-config')

before(() => {
  execFileSync(process.execPath, [join(project, 'examples/fixtures.mjs'), root], { env })
})
after(() => rmSync(scratch, { recursive: true, force: true }))

function git(repo, ...args) {
  return execFileSync('git', [
    '-c', 'user.name=Demo Maintainer',
    '-c', 'user.email=demo@example.org',
    ...args,
  ], { cwd: join(root, repo), env, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function report(repo, ...flags) {
  const output = execFileSync(binary, ['--json', ...flags], { cwd: join(root, repo), env, encoding: 'utf8', stdio: 'pipe' })
  return JSON.parse(output)
}

function inspect(repo, ...flags) {
  const head = git(repo, 'rev-parse', 'HEAD')
  const status = git(repo, 'status', '--porcelain')
  const result = report(repo, ...flags)
  assert.equal(result.head, head)
  assert.equal(result.shallow, false)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head)
  assert.equal(git(repo, 'status', '--porcelain'), status)
  return result.manifests
}

test('the installed command identifies itself as shipyet outside a Git checkout', () => {
  const run = flag => execFileSync(binary, [flag], { cwd: scratch, env, encoding: 'utf8' })
  assert.match(run('--version').trim(), /^shipyet \d+\.\d+\.\d+/)
  assert.ok(run('--help').startsWith('shipyet [--all] [--json]'))
})

test('CLI distinguishes the prepared version from the staged API change', () => {
  const [pkg] = inspect('prepared')
  assert.equal(pkg.path, 'package.json')
  assert.deepEqual([pkg.head, pkg.index, pkg.working], ['1.2.3', '1.2.3', '1.3.0'])
  assert.equal(pkg.state, 'prepared')
  assert.equal(pkg.boundary.kind, 'tag')
  assert.equal(pkg.boundary.tag, 'v1.2.3')
  assert.equal(pkg.boundary.commit, git('prepared', 'rev-parse', 'v1.2.3'))
  assert.deepEqual(pkg.files.sort(), ['CHANGELOG.md', 'index.mjs', 'package.json'])
})

test('CLI reports no net changes after the feature was reverted', () => {
  const [pkg] = inspect('reverted')
  assert.equal(pkg.state, 'unchanged')
  assert.equal(pkg.boundary.commit, git('reverted', 'rev-parse', 'v1.2.3'))
  assert.deepEqual(pkg.files, [])
})

test('CLI resolves each package against its own tag', () => {
  const manifests = inspect('packages', '--all')
  for (const [name, version] of [['names', '1.2.3'], ['time', '2.0.1']]) {
    const pkg = manifests.find(entry => entry.path === `${name}/package.json`)
    assert.ok(pkg, `missing manifest for ${name}`)
    assert.equal(pkg.head, version)
    assert.equal(pkg.boundary.kind, 'tag')
    assert.equal(pkg.boundary.tag, `@demo/${name}@${version}`)
    assert.deepEqual(pkg.files, [`${name}/index.mjs`])
  }
})

test('a shared change outside two clean app directories is reported once per baseline', () => {
  const full = report('shared', '--all')
  assert.deepEqual(full.manifests.filter(m => m.boundary).map(m => m.file_count), [0, 0])
  const commit = git('shared', 'rev-parse', 'web@1.0.0')
  assert.deepEqual(full.shared_candidates, [{ commit, file_count: 1, files: ['shared/format.mjs'] }])
  const compact = report('shared', '--all', '--summary')
  assert.deepEqual(compact.shared_candidates, [{ commit, file_count: 1 }])
  assert.deepEqual(report('packages', '--all').shared_candidates, [])
})

test('shared paths compare against each distinct baseline and include untracked files', () => {
  const cwd = join(root, 'outside')
  mkdirSync(cwd)
  git('outside', 'init', '--template=', '-b', 'main')
  function add(name) {
    mkdirSync(join(cwd, name))
    writeFileSync(join(cwd, name, 'VERSION'), '1.2.3\n')
    git('outside', 'add', '.')
    git('outside', 'commit', '-m', 'Add ' + name)
    return git('outside', 'rev-parse', 'HEAD')
  }
  const first = add('one')
  writeFileSync(join(cwd, 'base.js'), 'export const base = 1')
  const second = add('two')
  writeFileSync(join(cwd, 'common.js'), 'export const common = 2')
  writeFileSync(join(cwd, 'one', 'local.js'), 'export const local = 3')
  const { shared_candidates } = report('outside', '--all')
  assert.equal(shared_candidates.length, 2)
  assert.deepEqual(shared_candidates.find(c => c.commit === first).files, ['base.js', 'common.js'])
  assert.deepEqual(shared_candidates.find(c => c.commit === second).files, ['common.js'])
})

test('CLI prefers a newer version change over an old tag or a dependency edit', () => {
  const cwd = join(root, 'history')
  mkdirSync(cwd)
  git('history', 'init', '--template=', '-b', 'main')
  function commit(version, dependencies = {}) {
    const pkg = { name: '@demo/history', version, dependencies }
    writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg) + '\n')
    git('history', 'add', 'package.json')
    git('history', 'commit', '-m', 'Update package')
  }
  commit('1.0.0')
  git('history', 'tag', 'v1.0.0')
  commit('1.1.0')
  const boundary = git('history', 'rev-parse', 'HEAD')
  commit('1.1.0', { '@demo/time': '^2.0.2' })
  writeFileSync(join(cwd, 'new file.mjs'), 'export const id = 42\n')

  const [pkg] = inspect('history')
  assert.equal(pkg.boundary.kind, 'version-change')
  assert.equal(pkg.boundary.commit, boundary)
  assert.equal(pkg.boundary.tag, null)
  assert.deepEqual(pkg.files.sort(), ['new file.mjs', 'package.json'])
})

function versionRepo(name) {
  const cwd = join(root, name)
  mkdirSync(cwd)
  git(name, 'init', '--template=', '-b', 'main')
  const write = version => writeFileSync(join(cwd, 'VERSION'), version + '\n')
  write('1.0.0')
  git(name, 'add', 'VERSION')
  git(name, 'commit', '-m', 'Initial version')
  return write
}

test('flags competing staged and working versions', () => {
  const write = versionRepo('partial')
  write('1.0.1')
  git('partial', 'add', 'VERSION')
  write('1.1.0')
  const [pkg] = inspect('partial')
  assert.equal(pkg.state, 'diverged')
  assert.deepEqual([pkg.head, pkg.index, pkg.working], ['1.0.0', '1.0.1', '1.1.0'])
})

test('shallow history does not turn a cut-off commit into a release', () => {
  versionRepo('upstream')
  git('upstream', 'commit', '--allow-empty', '-m', 'Unrelated change')
  git('upstream', 'clone', '-q', '--no-local', '--depth=1', '--template=', '.', join(root, 'shallow'))
  const result = report('shallow')
  assert.equal(result.shallow, true)
  assert.equal(result.manifests[0].boundary, null)
  assert.equal(result.manifests[0].files, null)
})

test('keeps annotated tags on commits that did not touch the manifest', () => {
  versionRepo('tagged')
  git('tagged', 'commit', '--allow-empty', '-m', 'Freeze release')
  git('tagged', 'tag', '-a', 'v1.0.0', '-m', 'Shipped')
  const [pkg] = inspect('tagged')
  assert.equal(pkg.boundary.tag, 'v1.0.0')
  assert.equal(pkg.boundary.commit, git('tagged', 'rev-parse', 'HEAD'))
})

test('recognizes a version bump brought in by a merge', () => {
  const write = versionRepo('merged')
  git('merged', 'checkout', '-q', '-b', 'feature')
  write('1.1.0')
  git('merged', 'commit', '-am', 'Update version')
  git('merged', 'checkout', '-q', 'main')
  git('merged', 'merge', '--no-ff', 'feature', '-m', 'Integrate')
  const [pkg] = inspect('merged')
  assert.equal(pkg.boundary.kind, 'version-change')
  assert.equal(pkg.boundary.commit, git('merged', 'rev-parse', 'HEAD'))
})

test('retains the HEAD version when the manifest is staged for removal', () => {
  versionRepo('deleted')
  git('deleted', 'rm', 'VERSION')
  const [pkg] = inspect('deleted')
  assert.equal(pkg.head, '1.0.0')
  assert.equal(pkg.index, null)
  assert.equal(pkg.working, null)
  assert.equal(pkg.state, 'unknown')
  assert.deepEqual(pkg.files, ['VERSION'])
})

test('a malformed nested fixture remains visible without hiding valid sources', () => {
  versionRepo('mixed')
  git('mixed', 'config', 'log.showRoot', 'false')
  mkdirSync(join(root, 'mixed', 'bad'))
  writeFileSync(join(root, 'mixed', 'bad/package.json'), '{')
  const result = report('mixed', '--all')
  assert.equal(result.manifests[0].boundary.kind, 'introduced')
  assert.match(result.warnings[0], /bad\/package.json/)
})

test('a malformed TOML warning omits manifest contents', () => {
  versionRepo('invalid-toml')
  writeFileSync(join(root, 'invalid-toml', 'Cargo.toml'), 'private = "do not echo this')
  const result = report('invalid-toml', '--all', '--summary')
  assert.match(result.warnings[0], /Cargo\.toml.*invalid TOML/)
  assert.doesNotMatch(JSON.stringify(result), /do not echo this/)
})

test('stops on an unresolved version conflict', () => {
  const write = versionRepo('conflict')
  git('conflict', 'checkout', '-q', '-b', 'feature')
  write('1.1.0')
  git('conflict', 'commit', '-am', 'Minor')
  git('conflict', 'checkout', '-q', 'main')
  write('1.0.1')
  git('conflict', 'commit', '-am', 'Patch')
  assert.throws(() => git('conflict', 'merge', 'feature', '-m', 'Merge'))
  checkError(join(root, 'conflict'), 'version_conflict', '--json')
})

test('reverting only a bump does not hide an unreleased feature', () => {
  const write = versionRepo('rollback')
  git('rollback', 'tag', 'v1.0.0')
  writeFileSync(join(root, 'rollback', 'feature.mjs'), 'export const feature = true\n')
  git('rollback', 'add', 'feature.mjs')
  git('rollback', 'commit', '-m', 'Add feature')
  write('1.1.0')
  git('rollback', 'commit', '-am', 'Prepare release')
  git('rollback', 'tag', '1.0.0') // Wrong tag on a commit whose VERSION is 1.1.0.
  git('rollback', 'revert', '--no-edit', 'HEAD')
  const [pkg] = inspect('rollback')
  assert.equal(pkg.boundary.tag, 'v1.0.0')
  assert.deepEqual(pkg.files, ['feature.mjs'])
  git('rollback', 'tag', '-d', 'v1.0.0')
  assert.equal(inspect('rollback')[0].boundary, null)
})

test('intent-to-add keeps the working version without claiming a release', () => {
  versionRepo('intent')
  writeFileSync(join(root, 'intent', 'package.json'), '{"version":"1.0.0"}\n')
  git('intent', 'add', '-N', 'package.json')
  const pkg = inspect('intent').find(m => m.path === 'package.json')
  assert.equal(pkg.state, 'unknown')
  assert.equal(pkg.index, null)
  assert.equal(pkg.working, '1.0.0')
})

test('a tree in place of a historical manifest does not corrupt later batch reads', () => {
  versionRepo('tree')
  const cwd = join(root, 'tree')
  mkdirSync(join(cwd, 'a/package.json'), { recursive: true })
  writeFileSync(join(cwd, 'a/package.json/README'), 'Placeholder\n')
  mkdirSync(join(cwd, 'z'))
  writeFileSync(join(cwd, 'z/package.json'), '{"version":"2.3.4"}\n')
  git('tree', 'add', '.')
  git('tree', 'commit', '-m', 'Include two directories')
  git('tree', 'rm', '-r', 'a/package.json')
  mkdirSync(join(cwd, 'a'), { recursive: true })
  writeFileSync(join(cwd, 'a/package.json'), '{"version":"1.0.0"}\n')
  const result = report('tree', '--all')
  assert.match(result.warnings[0], /a\/package.json/)
  assert.equal(result.manifests.find(m => m.path === 'z/package.json').head, '2.3.4')
})

function checkError(cwd, code, ...args) {
  assert.throws(() => execFileSync(binary, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }), err => {
    assert.equal(err.status, 1)
    const result = JSON.parse(err.stdout)
    assert.equal(result.ok, false)
    assert.equal(result.schema_version, 1)
    assert.equal(result.error.code, code)
    assert.ok(result.error.message)
    assert.equal(err.stderr, '')
    return true
  })
}

test('structured errors work before and after argument parsing', () => {
  checkError(scratch, 'invalid_arguments', '--other', '--json')
  checkError(scratch, 'repository_unavailable', '--summary', '--json')
  checkError(join(root, 'packages/names'), 'not_at_root', '--json')
  const cwd = join(root, 'broken')
  mkdirSync(cwd)
  git('broken', 'init', '--template=', '-b', 'main')
  git('broken', 'commit', '--allow-empty', '-m', 'Initial commit')
  checkError(cwd, 'no_manifest', '--json')
  writeFileSync(join(cwd, 'package.json'), '{')
  checkError(cwd, 'invalid_manifest', '--json')
  checkError(cwd, 'invalid_manifest', '--all', '--json')
})

test('summary preserves all review evidence except the path arrays', () => {
  const full = report('packages', '--all')
  const compact = report('packages', '--summary', '--all')
  assert.equal(full.schema_version, 1)
  assert.equal(full.ok, true)
  assert.equal(full.summary, false)
  assert.equal(compact.summary, true)
  assert.equal(compact.cli_version, execFileSync(binary, ['--version'], { env, encoding: 'utf8' }).trim().split(' ')[1])
  delete full.changes
  for (const manifest of full.manifests) {
    assert.equal(manifest.file_count, manifest.files?.length ?? null)
    delete manifest.files
  }
  assert.deepEqual(compact, { ...full, summary: true })
})
