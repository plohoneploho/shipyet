import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const tools = {
  codex: 'apply_patch|Edit|Write',
  'claude-code': 'Edit|Write|MultiEdit|NotebookEdit',
  cursor: 'Write|Edit|StrReplace|Delete',
}

function entries(agent, binary, mode) {
  const matcher = '^(' + tools[agent] + ')$'
  const args = ['hook', agent, mode]
  // Claude accepts argv directly. The other desktop clients use PowerShell
  // on Windows and a login shell on Unix. Quote only the trusted binary path.
  const quoted = process.platform === 'win32'
    ? "& '" + binary.replaceAll("'", "''") + "'"
    : "'" + binary.replaceAll("'", "'\\''") + "'"
  const command = [quoted, ...args].join(' ')
  if (agent === 'cursor') {
    return {
      postToolUse: { command, matcher, timeout: 5 },
      stop: { command, loop_limit: 1, timeout: 5 },
    }
  }
  const invocation = agent === 'claude-code' ? { command: binary, args } : { command }
  const hooks = [{ type: 'command', ...invocation, timeout: 5 }]
  return { PostToolUse: { matcher, hooks }, Stop: { hooks } }
}

function readConfig(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path)
  return readFileSync(path, 'utf8')
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Preflight every client before updating the first one. Only exact ShipYet
// entries can be replaced. In particular, keep the rest of Claude's settings.
export function planHooks(dir, agent, binary, mode) {
  const path = join(dir, agent === 'claude-code' ? 'settings.json' : 'hooks.json')
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new Error('Expected a regular directory at ' + dir)
  const before = readConfig(path)
  let config
  try {
    config = before === undefined ? {} : JSON.parse(before.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('Expected valid JSON in ' + path)
  }
  if (!object(config) || ('hooks' in config && !object(config.hooks))) {
    throw new Error('Invalid hook settings in ' + path)
  }
  const original = JSON.stringify(config)
  if (agent === 'cursor') {
    if ('version' in config && config.version !== 1) throw new Error('Unsupported hook version in ' + path)
    if (mode !== 'off') config.version = 1
  }
  const hooks = config.hooks ?? {}
  const remind = entries(agent, binary, 'remind')
  const review = entries(agent, binary, 'review')
  const desired = mode === 'review' ? review : remind
  for (const event of Object.keys(desired)) {
    const list = event in hooks ? hooks[event] : []
    if (!Array.isArray(list)) throw new Error('Invalid ' + event + ' hooks in ' + path)
    const updated = []
    let found = false
    for (const item of list) {
      if (isDeepStrictEqual(item, remind[event]) || isDeepStrictEqual(item, review[event])) {
        if (!found && mode !== 'off') updated.push(desired[event])
        found = true
        continue
      }
      const handlers = Array.isArray(item?.hooks) ? item.hooks : [item]
      if (handlers.some(h => typeof h?.command === 'string' &&
        (h.command.includes(binary) || h.command.endsWith(' hook ' + agent + ' remind') ||
         h.command.endsWith(' hook ' + agent + ' review')))) {
        throw new Error('Preserving customized ShipYet hook in ' + path)
      }
      updated.push(item)
    }
    if (!found && mode !== 'off') updated.push(desired[event])
    if (updated.length) hooks[event] = updated
    else if (found) delete hooks[event]
  }
  if (mode !== 'off') config.hooks = hooks
  if (original === JSON.stringify(config)) return

  return () => {
    mkdirSync(dir, { recursive: true })
    if (!lstatSync(dir).isDirectory()) throw new Error('Settings directory changed during install in ' + dir)
    const temp = mkdtempSync(join(dir, '.shipyet-'))
    try {
      const file = join(temp, 'config.json')
      writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
      if (readConfig(path) !== before) throw new Error('Settings changed during install in ' + path)
      renameSync(file, path)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
    console.log('ShipYet hooks ' + mode + ' in ' + path)
  }
}
