import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { assetName, download, sha256, version } from '../scripts/binary.mjs'

const root = resolve(import.meta.dirname, '..')
const installer = join(root, 'scripts/install.mjs')
const source = join(root, 'skills/shipyet')
const executable = process.platform === 'win32' ? 'shipyet.exe' : 'shipyet'
const target = resolve(root, process.env.CARGO_TARGET_DIR || 'target')
const binary = join(target, 'debug', executable)
const read = path => readFileSync(path, 'utf8')

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'shipyet home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = {
    SystemRoot: process.env.SystemRoot,
    HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home,
    CODEX_HOME: join(home, '.codex'),
    XDG_CONFIG_HOME: join(home, '.config'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    SHIPYET_HOME: join(home, '.shipyet'),
    PATH: home, // No Cargo, package managers or previously installed ShipYet.
  }
  const options = { cwd: home, env, encoding: 'utf8' }
  const skill = agent => join(home, agent, 'skills/shipyet')
  const installed = join(env.SHIPYET_HOME, 'bin', executable)
  function run(...args) {
    const result = spawnSync(process.execPath, [installer, '--home', home, ...args], options)
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    return result
  }
  function install(...args) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
  }
  return { home, skill, installed, options, run, install }
}

test('manual installation copies a runnable CLI and Codex assets without changing other instructions', t => {
  const { home, skill, installed, options, install } = sandbox(t)
  const keep = [join(home, '.codex/AGENTS.md'), join(home, '.agents/skills/other/SKILL.md')]
  for (const file of keep) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'local instructions')
  }
  const yaml = 'agents/openai.yaml'
  const original = read(join(source, yaml))
  const codex = skill('.agents')
  install('--manual', '--binary', binary)
  install('--manual', '--binary', binary)
  install('--skill-only')
  assert.equal(execFileSync(installed, ['--version'], options), execFileSync(binary, ['--version'], options))
  for (const file of ['SKILL.md', 'assets/shipyet.png', 'assets/shipyet.svg']) {
    assert.deepEqual(readFileSync(join(codex, file)), readFileSync(join(source, file)))
  }
  assert.match(read(join(codex, yaml)), /^\s+allow_implicit_invocation:\s*false\s*$/m)
  assert.equal(read(join(source, yaml)), original)
  for (const file of keep) assert.equal(read(file), 'local instructions')
  assert.equal(existsSync(skill('.claude')), false)
  assert.equal(existsSync(skill('.cursor')), false)
})

for (const [agent, folders] of [
  ['claude-code', ['.claude']], ['cursor', ['.cursor']], ['all', ['.agents', '.claude', '.cursor']],
]) {
  test(`skill-only installation targets ${agent} without a Rust toolchain`, t => {
    const { skill, installed, install } = sandbox(t)
    install('--skill-only', '--agent', agent)
    assert.equal(existsSync(installed), false)
    for (const dir of ['.agents', '.claude', '.cursor']) {
      const path = join(skill(dir), 'SKILL.md')
      if (folders.includes(dir)) assert.equal(read(path), read(join(source, 'SKILL.md')))
      else assert.equal(existsSync(path), false)
    }
    if (agent === 'all') {
      assert.equal(read(join(skill('.agents'), 'agents/openai.yaml')), read(join(source, 'agents/openai.yaml')))
    }
  })
}

test('reinstall refuses local edits and unknown skill contents', t => {
  const { skill, install, run } = sandbox(t)
  install('--binary', binary)
  const edited = join(skill('.agents'), 'SKILL.md')
  writeFileSync(edited, 'custom skill')
  assert.notEqual(run('--binary', binary).status, 0)
  assert.equal(read(edited), 'custom skill')
  mkdirSync(skill('.cursor'), { recursive: true })
  const unknown = join(skill('.cursor'), 'notes.txt')
  writeFileSync(unknown, 'unmanaged')
  assert.notEqual(run('--agent', 'cursor', '--binary', binary).status, 0)
  assert.equal(read(unknown), 'unmanaged')
})

test('invalid arguments fail before installing anything', t => {
  const { home, run, skill, installed } = sandbox(t)
  assert.notEqual(run('--binary', binary, '--unknown-option').status, 0)
  assert.notEqual(run('--binary', join(home, 'missing')).status, 0)
  assert.equal(existsSync(installed), false)
  assert.equal(existsSync(skill('.agents')), false)
})

test('only the five native release targets map to download names', () => {
  assert.equal(assetName('win32', 'x64'), 'shipyet-win32-x64.exe')
  for (const os of ['linux', 'darwin']) {
    for (const arch of ['x64', 'arm64']) assert.equal(assetName(os, arch), `shipyet-${os}-${arch}`)
  }
  assert.throws(() => assetName('linux', 'ia32'), /skill-only/)
})

test('download verifies a unique checksum for this version and platform', async t => {
  let asset
  try { asset = assetName(process.platform, process.arch) } catch { return t.skip('No native build') }
  const bytes = Buffer.from('native CLI')
  const line = sha256(bytes) + '  ' + asset
  const root = `https://github.com/plohoneploho/shipyet/releases/download/v${version}/`
  const fetchWith = sums => async url => {
    if (url === root + 'SHA256SUMS') return new Response(sums)
    assert.equal(url, root + asset)
    return new Response(bytes)
  }
  assert.deepEqual(await download(fetchWith(line + '\r\n')), bytes)
  await assert.rejects(download(fetchWith(line + 'x')), /invalid checksum/)
  await assert.rejects(download(fetchWith(line + '\n' + line)), /invalid checksum/)
  await assert.rejects(download(fetchWith('0'.repeat(64) + '  ' + asset)), /Checksum mismatch/)
  await assert.rejects(download(async () => new Response(null, { status: 404 })), /404/)
})

test('a failed CLI check or edited CLI leaves the skills untouched', t => {
  const { home, installed, run, skill, install } = sandbox(t)
  const bad = join(home, executable)
  writeFileSync(bad, 'not a native executable')
  assert.notEqual(run('--binary', bad).status, 0)
  assert.equal(existsSync(installed), false)
  assert.equal(existsSync(skill('.agents')), false)
  install('--binary', binary)
  writeFileSync(installed, 'local build')
  assert.notEqual(run('--binary', binary, '--agent', 'all').status, 0)
  assert.equal(existsSync(skill('.cursor')), false)
  assert.equal(read(installed), 'local build')
})

test('a concurrent installer cannot change the Codex invocation policy', t => {
  const { home, skill, run, install } = sandbox(t)
  install('--skill-only', '--manual')
  const lock = join(home, '.shipyet-install.lock')
  writeFileSync(lock, 'other process')
  assert.notEqual(run('--skill-only').status, 0)
  assert.equal(read(lock), 'other process')
  assert.match(read(join(skill('.agents'), 'agents/openai.yaml')), /allow_implicit_invocation: false/)
})

test('an agent directory linked outside the install path is never followed', t => {
  const { home, run, installed } = sandbox(t)
  const target = join(home, 'elsewhere')
  mkdirSync(target)
  symlinkSync(target, join(home, '.cursor'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.notEqual(run('--agent', 'all', '--binary', binary).status, 0)
  assert.equal(existsSync(installed), false)
  assert.equal(existsSync(join(target, 'skills')), false)
})
