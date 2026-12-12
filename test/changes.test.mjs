import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const target = resolve(import.meta.dirname, '..', process.env.CARGO_TARGET_DIR || 'target')
const binary = join(target, 'debug', process.platform === 'win32' ? 'shipyet.exe' : 'shipyet')

function repository(t, files = []) {
  const cwd = mkdtempSync(join(tmpdir(), 'shipyet-changes-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = join(cwd, '.git', 'no-global-config')
  env.GIT_CEILING_DIRECTORIES = dirname(cwd)
  const options = { cwd, env, encoding: 'utf8', stdio: 'pipe' }
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Demo Maintainer',
    '-c', 'user.email=demo@example.org',
    ...args,
  ], options)
  const report = (...flags) => JSON.parse(execFileSync(binary, ['--json', ...flags], options))
  function write(file, value) {
    const path = join(cwd, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, value + '\n')
  }
  git('init', '--template=', '-b', 'main')
  write('VERSION', '1.0.0')
  for (const file of files) write(file, 'original')
  git('add', '.')
  git('commit', '-m', 'Initial release')
  return { git, write, report }
}

test('index and worktree changes can overlap or cancel out of the release diff', t => {
  const { git, write, report } = repository(t, ['cancel.txt', 'mixed.txt', 'local.txt'])
  write('cancel.txt', 'temporary')
  write('mixed.txt', 'staged')
  git('add', 'cancel.txt', 'mixed.txt')
  write('cancel.txt', 'original')
  write('mixed.txt', 'final')
  write('local.txt', 'unstaged')
  write('notes/release notes.txt', 'draft')

  const full = report()
  assert.deepEqual(full.changes, {
    staged: ['cancel.txt', 'mixed.txt'],
    unstaged: ['cancel.txt', 'local.txt', 'mixed.txt'],
    untracked: ['notes/release notes.txt'],
    conflicted: [],
  })
  assert.deepEqual(full.change_counts, { staged: 2, unstaged: 3, untracked: 1, conflicted: 0 })
  assert.deepEqual(full.manifests[0].files, ['local.txt', 'mixed.txt', 'notes/release notes.txt'])

  const summary = report('--summary')
  assert.equal('changes' in summary, false)
  assert.deepEqual(summary.change_counts, full.change_counts)
  assert.equal('files' in summary.manifests[0], false)
  assert.equal(summary.manifests[0].file_count, 3)
})

test('summary distinguishes no changes from a missing baseline', t => {
  const { write, report } = repository(t)
  assert.equal(report('--summary').manifests[0].file_count, 0)
  write('package.json', '{"version":"1.0.0"}')
  const pkg = report('--summary').manifests.find(m => m.path === 'package.json')
  assert.equal(pkg.file_count, null)
  assert.equal('files' in pkg, false)
})

test('a staged rename lists both paths even with rename detection enabled', t => {
  const { git, report } = repository(t, ['old name.txt'])
  git('config', 'status.renames', 'true')
  git('mv', 'old name.txt', 'new name.txt')
  const full = report()
  assert.deepEqual(full.changes.staged, ['new name.txt', 'old name.txt'])
  assert.deepEqual(full.change_counts, { staged: 2, unstaged: 0, untracked: 0, conflicted: 0 })
  assert.deepEqual(full.manifests[0].files, full.changes.staged)
})

test('conflicts in modified and independently added files have a separate category', t => {
  const { git, write, report } = repository(t, ['modified.txt'])
  function edit(side) {
    write('modified.txt', side)
    write('added.txt', side)
    git('add', '.')
    git('commit', '-m', side)
  }
  git('checkout', '-b', 'feature')
  edit('feature')
  git('checkout', 'main')
  edit('main')
  assert.throws(() => git('merge', 'feature', '-m', 'Merge'))
  const full = report()
  assert.deepEqual(full.changes, {
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: ['added.txt', 'modified.txt'],
  })
  assert.deepEqual(full.change_counts, { staged: 0, unstaged: 0, untracked: 0, conflicted: 2 })
})
