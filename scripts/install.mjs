#!/usr/bin/env node
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { download, executable, sha256, verify, version } from './binary.mjs'
import { planHooks } from './hooks.mjs'

const agents = { codex: '.agents', 'claude-code': '.claude', cursor: '.cursor' }
const skillFiles = ['SKILL.md', 'agents/openai.yaml', 'assets/shipyet.png', 'assets/shipyet.svg']
const receipt = '.shipyet-install.json'

function options() {
  const { values } = parseArgs({ options: {
    agent: { type: 'string', default: 'codex' },
    home: { type: 'string' },
    hooks: { type: 'string' },
    binary: { type: 'string' },
    manual: { type: 'boolean' },
    'skill-only': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    console.log(`ShipYet ${version}
  --agent codex|claude-code|cursor|all  Install a personal skill (default codex)
  --manual                              Require an explicit $shipyet call in Codex
  --hooks remind|review|off             Remind after edits, review at Stop, or remove hooks only
  --skill-only                          Skip CLI installation
  --binary <absolute path>              Use a trusted local CLI instead of GitHub
  --home <absolute path>                Choose another home for installation`)
    return
  }
  if (values.agent !== 'all' && !Object.hasOwn(agents, values.agent)) throw new Error('Unknown agent')
  if (values.hooks !== undefined && !['remind', 'review', 'off'].includes(values.hooks)) {
    throw new Error('Choose --hooks remind, review or off')
  }
  if (values.hooks && (values.manual || values['skill-only'] || (values.hooks === 'off' && values.binary))) {
    throw new Error('Enable hooks with the native CLI or use --hooks off by itself')
  }
  values.useEnv = values.home === undefined
  values.home ??= homedir()
  if (values.manual && values.agent !== 'codex') throw new Error('--manual requires --agent codex')
  if (values.binary !== undefined && values['skill-only']) throw new Error('Choose --binary or --skill-only')
  if (!isAbsolute(values.home) || (values.binary !== undefined && !isAbsolute(values.binary))) {
    throw new Error('Use absolute paths for --home and --binary')
  }
  return values
}

// Check every destination before touching an existing installation. Never take
// filenames from a receipt, which may have been edited outside the installer.
function inspect(home, parts, files) {
  let dir = resolve(home)
  for (const part of parts) {
    dir = join(dir, part)
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) throw new Error(`Not a regular directory: ${dir}`)
  }
  if (!lstatSync(dir, { throwIfNoEntry: false })) return { dir }
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true })
  if (!entries.length) return { dir }
  const allowed = new Set([...files, receipt].map(file => join(dir, file)))
  const folders = new Set(files.map(file => dirname(join(dir, file))))
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name)
    if (entry.isDirectory() ? !folders.has(path) : !entry.isFile() || !allowed.has(path)) {
      throw new Error(`Refusing to overwrite unmanaged content in ${dir}`)
    }
  }
  const record = join(dir, receipt)
  if (!lstatSync(record, { throwIfNoEntry: false })) throw new Error(`Unmanaged installation in ${dir}`)
  const prior = JSON.parse(readFileSync(record, 'utf8'))
  for (const file of files) {
    if (prior.hashes?.[file] !== sha256(readFileSync(join(dir, file)))) {
      throw new Error(`Preserving local edits in ${join(dir, file)}`)
    }
  }
  return { dir, manual: prior.manual === true }
}

function skill(manual) {
  const files = {}
  for (const file of skillFiles) {
    files[file] = readFileSync(new URL(`../skills/shipyet/${file}`, import.meta.url))
  }
  if (manual) files['agents/openai.yaml'] += '\npolicy:\n  allow_implicit_invocation: false\n'
  return files
}

function install({ dir, files, manual, requireHooks }) {
  const hashes = {}
  mkdirSync(dirname(dir), { recursive: true })
  const temp = mkdtempSync(join(dirname(dir), '.shipyet-'))
  try {
    for (const [file, data] of Object.entries(files)) {
      hashes[file] = sha256(data)
      const path = join(temp, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, data, { mode: file === executable ? 0o755 : 0o644 })
      if (file === executable) verify(path, requireHooks)
    }
    writeFileSync(join(temp, receipt), JSON.stringify({ version, manual, hashes }) + '\n')
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      renameSync(temp, dir)
    } else {
      for (const file of [...Object.keys(files), receipt]) {
        mkdirSync(dirname(join(dir, file)), { recursive: true })
        renameSync(join(temp, file), join(dir, file))
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  console.log(`Installed ShipYet ${version} in ${dir}${manual ? ' (manual only)' : ''}`)
}

function applyPlans(args, data) {
  const targets = args.agent === 'all' ? Object.keys(agents) : [args.agent]
  const binary = join(args.home, '.shipyet', 'bin', executable)
  const profiles = {
    codex: (args.useEnv && process.env.CODEX_HOME) || join(args.home, '.codex'),
    'claude-code': (args.useEnv && process.env.CLAUDE_CONFIG_DIR) || join(args.home, '.claude'),
    cursor: join(args.home, '.cursor'),
  }
  const hooks = []
  for (const agent of targets) {
    if (!isAbsolute(profiles[agent])) throw new Error('Expected absolute configuration path for ' + agent)
    if (args.hooks || args.manual) {
      const apply = planHooks(profiles[agent], agent, binary, args.hooks ?? 'off')
      if (apply && args.manual) throw new Error('Remove existing hooks with --hooks off before --manual')
      if (apply) hooks.push(apply)
    }
  }
  if (args.hooks === 'off') {
    hooks.forEach(apply => apply())
    return
  }
  const plans = targets.map(agent => {
    const profile = agent === 'codex' ? join(args.home, agents.codex) : profiles[agent]
    const { dir, manual } = inspect(dirname(profile), [basename(profile), 'skills', 'shipyet'], skillFiles)
    if (args.hooks && manual) throw new Error('Automatic hooks conflict with a manual-only installation')
    const explicit = Boolean(manual || args.manual)
    return { dir, manual: explicit, files: skill(explicit) }
  })
  if (data) {
    const { dir } = inspect(args.home, ['.shipyet', 'bin'], [executable])
    install({ dir, files: { [executable]: data }, requireHooks: Boolean(args.hooks) })
  }
  plans.forEach(install)
  hooks.forEach(apply => apply())
}

async function setup() {
  const args = options()
  if (!args) return
  let data
  if (!args['skill-only'] && args.hooks !== 'off') {
    data = args.binary ? readFileSync(args.binary) : await download()
  }

  // Wait for the download before reading local state. Concurrent installers
  // must not replace a manual-only policy based on an older receipt.
  mkdirSync(args.home, { recursive: true })
  const lock = join(args.home, '.shipyet-install.lock')
  writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    applyPlans(args, data)
  } finally {
    unlinkSync(lock)
  }
  if (args.hooks === 'off') return
  if (args.hooks && ['codex', 'all'].includes(args.agent)) {
    console.log('Review and trust the ShipYet hooks in the Codex CLI with /hooks.')
  }
  const commands = { codex: '$shipyet', all: '$shipyet in Codex or /shipyet in Claude Code and Cursor' }
  console.log('Start a new session and call ' + (commands[args.agent] ?? '/shipyet'))
}

setup().catch(error => {
  console.error(`ShipYet installation failed: ${error.message}`)
  process.exitCode = 1
})
