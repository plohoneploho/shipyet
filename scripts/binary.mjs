import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
export const executable = process.platform === 'win32' ? 'shipyet.exe' : 'shipyet'
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function assetName(platform, arch) {
  const name = `${platform}-${arch}`
  if (!['win32-x64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64'].includes(name)) {
    throw new Error(`No prebuilt CLI for ${name}. Use --skill-only or --binary with a trusted build.`)
  }
  return `shipyet-${name}${platform === 'win32' ? '.exe' : ''}`
}

export async function download(request = fetch) {
  const asset = assetName(process.platform, process.arch)
  const base = `https://github.com/plohoneploho/shipyet/releases/download/v${version}`
  async function get(name) {
    const response = await request(`${base}/${name}`, { signal: AbortSignal.timeout(60000) })
    if (!response.ok) throw new Error(`Cannot download ${name} (HTTP ${response.status})`)
    return response
  }
  const sums = await (await get('SHA256SUMS')).text()
  const matches = sums.split(/\r?\n/).filter(line => line.endsWith('  ' + asset))
  if (matches.length !== 1 || !/^[0-9a-f]{64}  \S+$/.test(matches[0])) {
    throw new Error(`Missing or invalid checksum for ${asset}`)
  }
  const data = Buffer.from(await (await get(asset)).arrayBuffer())
  if (sha256(data) !== matches[0].slice(0, 64)) throw new Error(`Checksum mismatch for ${asset}`)
  return data
}

export function verify(path, requireHooks = false) {
  const info = JSON.parse(execFileSync(path, ['--version', '--json'], { timeout: 10000 }))
  if (!info.ok || info.name !== 'shipyet' || info.schema_version !== 1 || info.cli_version !== version) {
    throw new Error(`Expected the ShipYet ${version} CLI with JSON schema 1`)
  }
  if (requireHooks && info.hook_version !== 1) {
    throw new Error('This ShipYet binary does not support hooks. Use --binary with a compatible build.')
  }
}
