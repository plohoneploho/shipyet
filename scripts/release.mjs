import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [target, asset] = process.argv.slice(2)
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const { packages } = JSON.parse(run('cargo', 'metadata', '--locked', '--no-deps', '--format-version', '1'))
assert.match(version, /^\d+\.\d+\.\d+$/)
if (process.env.GITHUB_REF !== 'refs/heads/main') {
  assert.equal(process.env.GITHUB_REF, `refs/tags/v${version}`)
}
assert.equal(packages.find(pkg => pkg.name === 'shipyet')?.version, version)

const ext = process.platform === 'win32' ? '.exe' : ''
assert.equal(asset, `shipyet-${process.platform}-${process.arch}${ext}`)
assert.equal(run('rustc', '-vV').match(/^host: (\S+)/m)?.[1], target)
const binary = resolve('target', target, 'release', `shipyet${ext}`)
assert.equal(run(binary, '--version'), `shipyet ${version}`)
assert.equal(JSON.parse(run(binary, '--version', '--json')).hook_version, 1)
const report = JSON.parse(run(binary, '--json', '--summary'))
assert.equal(report.ok, true)
assert.equal(report.schema_version, 1)
assert.equal(report.cli_version, version)
assert.equal(report.summary, true)
assert.equal(report.head, process.env.GITHUB_SHA)
for (const path of ['Cargo.toml', 'package.json']) {
  const manifest = report.manifests.find(entry => entry.path === path)
  assert.equal(manifest?.head, version, `Unexpected version in ${path} at HEAD`)
}
copyFileSync(binary, asset)
