import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

if (process.argv.length !== 3 || !process.argv[2]) {
  console.error('Usage: node examples/fixtures.mjs <new-directory>')
  process.exit(1)
}

const root = resolve(process.argv[2])
mkdirSync(root)

// Ignore inherited repository paths, signing settings, hooks and author identity.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
env.GIT_CONFIG_NOSYSTEM = '1'
env.GIT_CONFIG_GLOBAL = join(root, 'no-global-config')

function repository(name) {
  const cwd = join(root, name)
  mkdirSync(cwd)
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Demo Maintainer',
    '-c', 'user.email=demo@example.org',
    ...args,
  ], { cwd, env })
  git('init', '--template=', '-b', 'main')

  function write(path, content) {
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n'
    writeFileSync(join(cwd, path), text)
  }

  function commit(message) {
    git('add', '.')
    git('commit', '-m', message)
  }

  return { cwd, git, write, commit }
}

const names = { name: '@demo/names', version: '1.2.3', exports: './index.mjs' }
const original = 'export const fullName = (first, last) => first + " " + last\n'
const extended = original + 'export const initials = (first, last) => first[0] + last[0]\n'
const changelog = '## 1.2.3\n\n- Fix spacing between names.\n'

for (const scenario of ['prepared', 'reverted']) {
  const { write, git, commit } = repository(scenario)
  write('package.json', names)
  write('index.mjs', original)
  write('CHANGELOG.md', changelog)
  commit('Release 1.2.3')
  git('tag', 'v1.2.3')
  write('index.mjs', extended)
  if (scenario === 'prepared') {
    git('add', 'index.mjs')
    write('package.json', { ...names, version: '1.3.0' })
    write('CHANGELOG.md', '## 1.3.0\n\n- Add initials(first, last).\n\n' + changelog)
  } else {
    commit('feat: expose initials')
    git('revert', '--no-edit', 'HEAD')
  }
}

const { cwd, write, commit, git } = repository('packages')
mkdirSync(join(cwd, 'names'))
mkdirSync(join(cwd, 'time'))
write('package.json', { private: true, workspaces: ['names', 'time'] })
write('README.md', 'Each package follows SemVer independently. Tag releases as `@demo/<package>@<version>`.\n')
write('names/package.json', names)
write('names/index.mjs', original)
write('time/package.json', { name: '@demo/time', version: '2.0.1', exports: './index.mjs' })
write('time/index.mjs', 'export const minutesToSeconds = minutes => minutes * 100\n')
commit('Release names and time')
git('tag', '@demo/names@1.2.3')
git('tag', '@demo/time@2.0.1')
write('names/index.mjs', extended)
write('time/index.mjs', 'export const minutesToSeconds = minutes => minutes * 60\n')
commit('Update names and time')

// These apps bundle source outside their own directories.
const apps = repository('shared')
apps.write('package.json', { private: true, workspaces: ['admin', 'web'] })
apps.write('README.md', 'Each app ships independently under SemVer. Both bundle shared/. Trim surrounding spaces from display names.\n')
mkdirSync(join(apps.cwd, 'shared'))
apps.write('shared/format.mjs', 'export const format = name => name\n')
for (const name of ['admin', 'web']) {
  mkdirSync(join(apps.cwd, name))
  apps.write(name + '/package.json', { name, version: '1.0.0' })
  apps.write(name + '/index.mjs', 'export { format } from "../shared/format.mjs"\n')
}
apps.commit('Ship both apps')
apps.git('tag', 'admin@1.0.0')
apps.git('tag', 'web@1.0.0')
apps.write('shared/format.mjs', 'export const format = name => name.trim()\n')
apps.commit('Fix display names with surrounding spaces')

console.log(`Created prepared, reverted, packages and shared in ${root}`)
