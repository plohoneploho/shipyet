<h1 align="center">
  <img src="docs/shipyet.webp" width="100%" alt="ShipYet">
</h1>

<p align="center">
  <strong>Are we ready to ship yet?</strong><br>
  Review what changed in Git and decide which version to ship.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#rust-cli">Rust CLI</a> ·
  <a href="#examples">Examples</a> ·
  <a href="README.ru.md">По-русски</a> ·
  <a href="LICENSE">MIT</a>
</p>

## Quick start

With Node.js 22+ and Git, install the Codex skill and native CLI in your home directory.

```sh
npx --yes github:plohoneploho/shipyet#v0.2.0
```

The installer selects a [release binary](https://github.com/plohoneploho/shipyet/releases/tag/v0.2.0), verifies its SHA-256 checksum and checks the CLI version. It leaves PATH and project instructions alone. Prebuilt targets include Windows x64, macOS x64 and ARM64, and Linux x64 and ARM64 (glibc).

| Append to the command | What it does |
| --- | --- |
| `--manual` | Require an explicit **`$shipyet`** call in Codex. Reinstalling keeps this setting. |
| `--agent claude-code`, `--agent cursor` or `--agent all` | Choose another client or install for all three. |
| `--skill-only` | Skip the download and use Git directly if no trusted CLI is installed. |
| `--binary /absolute/path/to/shipyet` | Use a trusted local build of this version. The installer will execute it to check its version. |

Open a fresh session and call **`$shipyet`** in Codex or **`/shipyet`** in Claude Code and Cursor.

> $shipyet We added a public function. Is the version we prepared enough? Leave the files untouched.

**Keep `1.3.0`.** The new `initials()` export calls for a minor bump from `1.2.3`. The code is staged, but the version and changelog are still in the working tree. Git alone can’t confirm publication.

A review is **read-only**. ShipYet checks each package separately and discounts reverted changes. Ask the agent to update version files or draft release notes when you’re ready. Committing, tagging, pushing, publishing and deploying require separate authorization.

### Skill only

For a project install, run `npx skills add plohoneploho/shipyet` with the [Skills CLI](https://github.com/vercel-labs/skills) or copy the entire [shipyet folder](skills/shipyet/) into the directory for your agent. Preserve any local edits first. For a personal installation, use the same path under your home directory.

| Agent | Project path |
| --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `.agents/skills/shipyet/` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/shipyet/` |
| [Cursor](https://cursor.com/docs/skills) | `.cursor/skills/shipyet/` |

For example, Codex should find `~/.agents/skills/shipyet/SKILL.md` for personal use. Keep one copy per agent. Other clients can use the same [Agent Skills](https://agentskills.io/specification) folder.

## Rust CLI

The **`shipyet`** command compares the last commit, staged changes and working files. The agent weighs those facts against project rules, code and tests to recommend a version.

The skill checks the personal CLI location automatically. To run it yourself, start in the Git root.

```sh
"$HOME/.shipyet/bin/shipyet" --all --json --summary
```

```powershell
& "$HOME\.shipyet\bin\shipyet.exe" --all --json --summary
```

For a standalone `shipyet` command, add the directory to your PATH or build from source with stable Rust.

```sh
cargo install --git https://github.com/plohoneploho/shipyet --tag v0.2.0 --locked
```

Use `--all` for nested packages and `--json` for full file lists. In the [prepared example](#examples), only the working tree has the new version.

```text
HEAD 0137e2ce2e
Staged 1   unstaged 2   untracked 0   conflicted 0

package.json  [Prepared]
  HEAD 1.2.3   index 1.2.3   working 1.3.0
  v1.2.3 0137e2ce2e   3 changed file(s)
    CHANGELOG.md
    index.mjs
    package.json
```

### Read the report

Start with `--json --summary`. It returns one compact object with `schema_version: 1`, `cli_version`, `ok`, Git history flags and a row per manifest. Use `--version --json` to check compatibility without opening a repository.

- **Working state** — `change_counts` counts paths across the checkout in `staged`, `unstaged`, `untracked` and `conflicted`. A path can appear in both staged and unstaged. Renames count as a deletion and an addition.
- **Release scope** — `manifests[].file_count` counts net changes since the baseline. An unstaged edit can cancel a staged edit, leaving this count at zero. A missing baseline gives `null`.
- **Details** — drop `--summary` to include `changes` with four path lists and `manifests[].files`. Check shared code and dependents separately.
- **Errors** — with `--json`, parse stdout even on a nonzero exit. Expect `ok: false` and `error.code` plus `error.message`. Retry `no_manifest` with `--all`. Resolve `version_conflict` before editing. Inspect `warnings` even on success.

| JSON state | How to interpret it |
| --- | --- |
| `prepared` | Working SemVer is higher than HEAD. The index agrees with either side. Check whether the bump is sufficient. |
| `unchanged` | All three versions agree. Product changes may still need a release. |
| `diverged` | The staged version differs from both HEAD and the working copy. Reconcile before editing. |
| `changed` | The text changed without a confirmed SemVer increase. Check the project's version scheme. |
| `unknown` | At least one snapshot lacks a readable static version. |

**Version sources.** ShipYet reads `package.json`, `Cargo.toml` (package or local workspace version), `pyproject.toml` (project or legacy Poetry table) and a single value in `VERSION`. Check dynamic versions and inheritance from a different manifest manually.

**Baseline.** The CLI searches the latest 2,000 first-parent commits for version changes and matching tags such as `v1.2.3`, `1.2.3` or `@demo/names@1.2.3`. A newer version bump supersedes an older tag. A SemVer rollback requires a matching earlier tag whose file version agrees. The `introduced` boundary marks the first appearance of the source or version at that path. Check for renames. No boundary proves publication.

**Limits.** Check `shallow`, `truncated` and `warnings`. The CLI expects a commit, UTF-8 paths and regular manifests up to 8 MiB. In `--all` mode it reports unreadable manifests as warnings when other sources are readable. Unresolved version conflicts stop the scan. Use Git directly for deeper history and tag-only releases. Use trusted checkouts because local Git settings and filters apply.

## Examples

From this repository, generate three local Git repositories with Node.js 22+ and Git. Choose a new directory. No account or package registry is required.

```sh
node examples/fixtures.mjs demo
cd demo/prepared
"$HOME/.shipyet/bin/shipyet"
```

| Repository | Expected decision |
| --- | --- |
| `demo/prepared` | Keep **1.3.0**. The new export is staged and the version is already prepared. |
| `demo/reverted` | Stay on **1.2.3**. The feature was fully reverted. |
| `demo/packages` | Recommend **1.3.0** for names and **2.0.2** for time. One adds an API, the other fixes a conversion. |

## Development

From the source root, build a local binary in `target/release/` and run the checks.

```sh
cargo build --release --locked
cargo fmt --check
cargo test --locked
cargo build --locked
node --test
```

Run the local `shipyet` binary (`shipyet.exe` on Windows) by its absolute path from the repository under review. Tests verify Git state and CLI output. Evaluate agent recommendations separately against the examples above.
