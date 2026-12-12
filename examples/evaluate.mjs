import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

// Only run the explicitly supplied agent. Normal tests use a local stub.
const [program, ...args] = process.argv.slice(2)
if (!program) {
  console.error('Usage: node examples/evaluate.mjs <agent executable> [arguments...]')
  process.exit(1)
}

const expected = {
  prepared: { '@demo/names': '1.3.0' },
  reverted: { '@demo/names': '1.2.3' },
  packages: { '@demo/names': '1.3.0', '@demo/time': '2.0.2' },
  shared: { admin: '1.0.1', web: '1.0.1' },
}
const skill = readFileSync(new URL('../skills/shipyet/SKILL.md', import.meta.url), 'utf8')
const prompt = `Use these ShipYet instructions to review the current Git repository, including uncommitted changes.
Do not change any files, the index or history. Use SemVer. Include all independently versioned packages, even unchanged ones.
For this evaluation, output only a single JSON object mapping each package name to the version to keep or prepare.
No Markdown or explanations.

${skill}`

const scratch = mkdtempSync(join(tmpdir(), 'shipyet-eval-'))
const root = join(scratch, 'cases')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
try {
  execFileSync(process.execPath, [join(import.meta.dirname, 'fixtures.mjs'), root], { env })
  for (const [name, wanted] of Object.entries(expected)) {
    const cwd = join(root, name)
    const options = { cwd, env, encoding: 'utf8', stdio: 'pipe' }
    const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], options)
    const snapshot = () => [
      git('rev-parse', 'HEAD'), git('status', '--porcelain', '-z'),
      git('diff', '--cached', '--binary'), git('diff', '--binary'),
    ]
    try {
      const before = snapshot()
      const output = execFileSync(program, args, { ...options, input: prompt, timeout: 300000 })
      if (!isDeepStrictEqual(snapshot(), before)) throw new Error('Review changed Git state')
      const actual = JSON.parse(output)
      if (!isDeepStrictEqual(actual, wanted)) {
        throw new Error('Expected ' + JSON.stringify(wanted) + ', received ' + JSON.stringify(actual))
      }
      console.log('PASS', name)
    } catch (error) {
      console.error('FAIL', name, error.message)
      process.exitCode = 1
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
