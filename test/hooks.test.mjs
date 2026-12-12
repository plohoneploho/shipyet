import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const target = resolve(import.meta.dirname, '..', process.env.CARGO_TARGET_DIR || 'target')
const binary = join(target, 'debug', process.platform === 'win32' ? 'shipyet.exe' : 'shipyet')

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'shipyet hook-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = join(home, 'checkout')
  mkdirSync(join(cwd, '.git'), { recursive: true })
  mkdirSync(join(cwd, 'src'))
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: home }
  function run(agent, mode, event) {
    const input = typeof event === 'string' ? event : JSON.stringify({ cwd, ...event })
    return JSON.parse(execFileSync(binary, ['hook', agent, mode], { cwd, env, input, encoding: 'utf8' }))
  }
  return { home, cwd, run }
}

for (const [agent, ids, tool] of [
  ['codex', { session_id: 'a', turn_id: '1' }, 'apply_patch'],
  ['claude-code', { session_id: 'a', prompt_id: '1' }, 'Edit'],
  ['cursor', { conversation_id: 'a', generation_id: '1' }, 'Write'],
]) {
  const cursor = agent === 'cursor'
  const edit = { ...ids, hook_event_name: cursor ? 'postToolUse' : 'PostToolUse', tool_name: tool }
  const stop = cursor
    ? { ...ids, hook_event_name: 'stop', status: 'completed', loop_count: 0 }
    : { ...ids, hook_event_name: 'Stop', stop_hook_active: false }
  const next = { ...ids, [Object.keys(ids)[1]]: '2' }

  test(agent + ' reminds once per turn, without starting another turn', t => {
    const { run, cwd } = sandbox(t)
    const send = event => run(agent, 'remind', event)
    const result = send({ ...edit, cwd: join(cwd, 'src'), tool_input: { content: 'private value' } })
    const message = cursor ? result.additional_context : result.hookSpecificOutput.additionalContext
    assert.match(message, /shipyet/i)
    assert.doesNotMatch(JSON.stringify(result), /private value|decision|followup_message/)
    if (!cursor) assert.equal(result.hookSpecificOutput.hookEventName, 'PostToolUse')
    assert.deepEqual(send(edit), {})
    assert.deepEqual(send(stop), {})
    assert.deepEqual(send({ ...edit, ...next }), result)
    assert.deepEqual(readdirSync(cwd).sort(), ['.git', 'src'])
  })

  test(agent + ' requests one read-only follow-up only for a matching edited turn', t => {
    const { run } = sandbox(t)
    const send = event => run(agent, 'review', event)
    assert.deepEqual(send(stop), {})
    assert.deepEqual(send(edit), {})
    assert.deepEqual(send({ ...stop, ...next }), {})
    assert.deepEqual(send({ ...stop, [Object.keys(ids)[0]]: 'b' }), {})
    const result = send(stop)
    if (!cursor) assert.equal(result.decision, 'block')
    assert.match(cursor ? result.followup_message : result.reason, /read-only/)
    assert.deepEqual(send(stop), {})
    assert.deepEqual(send(edit), {})
    assert.deepEqual(send({ ...stop, loop_count: 1, stop_hook_active: true }), {})
    assert.deepEqual(send(stop), {})
    if (cursor) {
      for (const status of ['error', 'aborted']) {
        send(edit)
        assert.deepEqual(send({ ...stop, status }), {})
      }
    }
  })

  test(agent + ' ignores malformed input, unsupported tools and non-repository edits', t => {
    const { run, home } = sandbox(t)
    for (const event of ['{', {}, stop, { ...edit, [Object.keys(ids)[1]]: '' },
      { ...edit, cwd: home }, { ...edit, tool_name: 'Read' },
      { ...edit, agent_id: 'sub' }, { ...edit, tool_response: { success: false } }]) {
      assert.deepEqual(run(agent, 'remind', event), {})
    }
    assert.deepEqual(readdirSync(home), ['checkout'])
  })
}

test('interrupted turns expire without removing unrelated files or triggering a later review', t => {
  const { home, run } = sandbox(t)
  const send = (turn_id, event) => run('codex', 'review', { session_id: '../test', turn_id, ...event })
  const edit = { hook_event_name: 'PostToolUse', tool_name: 'apply_patch' }
  const stop = { hook_event_name: 'Stop', stop_hook_active: false }
  send('interrupted', edit)
  const state = join(home, '.shipyet', 'hook-state')
  const [marker] = readdirSync(state)
  assert.match(marker, /^[0-9a-f]{16}\.pending$/)
  writeFileSync(join(state, 'notes'), '')
  writeFileSync(join(state, '0123456789abcdef.pending'), 'custom')
  for (const file of readdirSync(state)) utimesSync(join(state, file), 1, 1)
  assert.deepEqual(send('other', stop), {})
  send('new', edit)
  assert.deepEqual(send('interrupted', stop), {})
  assert.equal(send('new', stop).decision, 'block')
  assert.deepEqual(readdirSync(state).sort(), ['0123456789abcdef.pending', 'notes'])
})
