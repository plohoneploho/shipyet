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

Install the skill from your project with the [Skills CLI](https://github.com/vercel-labs/skills). Choose your agent when prompted. The skill needs Git, and the Rust CLI is optional.

```sh
npx skills add plohoneploho/shipyet
```

Open a fresh session and call **`$shipyet`** in Codex or **`/shipyet`** in Claude Code and Cursor.

> We added a public function. Is the version we prepared enough? Leave the files untouched.

**Keep `1.3.0`.** The new `initials()` export calls for a minor bump from `1.2.3`. The code is staged, but the version and changelog are still in the working tree. Git alone can’t confirm publication.

A review is **read-only**. ShipYet checks each package separately and discounts reverted changes. Ask the agent to update version files or draft release notes when you’re ready. Committing, tagging, pushing, publishing and deploying require separate authorization.

### Manual installation

Copy the entire [shipyet folder](skills/shipyet/) into the directory for your agent. Preserve any local edits first. For a personal installation, use the same path under your home directory.

| Agent | Project path |
| --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `.agents/skills/shipyet/` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/shipyet/` |
| [Cursor](https://cursor.com/docs/skills) | `.cursor/skills/shipyet/` |

For example, Codex should find `~/.agents/skills/shipyet/SKILL.md` for personal use. Keep one copy per agent. Other clients can use the same [Agent Skills](https://agentskills.io/specification) folder.

## Rust CLI

The **`shipyet`** command compares the last commit, staged changes and working files. The agent weighs those facts against project rules, code and tests to recommend a version.

Install from GitHub with stable Rust and Git.

```sh
cargo install --git https://github.com/plohoneploho/shipyet --locked
```

Run it from the root of the repository under review. Tell your agent where the executable is installed to use it during reviews.

```sh
shipyet
shipyet --all
shipyet --all --json
```

Use `--all` for nested packages and `--json` for full file lists. In the [prepared example](#examples), only the working tree has the new version.

```text
HEAD 0137e2ce2e

package.json  [Prepared]
  HEAD 1.2.3   index 1.2.3   working 1.3.0
  v1.2.3 0137e2ce2e   3 changed file(s)
    CHANGELOG.md
    index.mjs
    package.json
```

### Read the report

| JSON state | How to interpret it |
| --- | --- |
| `prepared` | Working SemVer is higher than HEAD. The index agrees with either side. Check whether the bump is sufficient. |
| `unchanged` | All three versions agree. Product changes may still need a release. |
| `diverged` | The staged version differs from both HEAD and the working copy. Reconcile before editing. |
| `changed` | The text changed without a confirmed SemVer increase. Check the project's version scheme. |
| `unknown` | At least one snapshot lacks a readable static version. |

**Version sources.** ShipYet reads `package.json`, `Cargo.toml` (package or local workspace version), `pyproject.toml` (project or legacy Poetry table) and a single value in `VERSION`. Check dynamic versions and inheritance from a different manifest manually.

**Baseline.** The CLI searches the latest 2,000 first-parent commits for version changes and matching tags such as `v1.2.3`, `1.2.3` or `@demo/names@1.2.3`. A newer version bump supersedes an older tag. A SemVer rollback requires a matching earlier tag whose file version agrees. The `introduced` boundary marks the first appearance of the source or version at that path. Check for renames. No boundary proves publication.

**Changed files.** The CLI reads historical blobs in one Git process and groups comparisons by baseline. The `files` list covers net changes within the manifest directory, including non-ignored untracked files. Text output previews eight paths. In JSON, `[]` means no net changes and `null` means no baseline. Review shared code and dependents separately.

**Limits.** Check `shallow`, `truncated` and `warnings`. The CLI expects a commit, UTF-8 paths and regular manifests up to 8 MiB. In `--all` mode it reports unreadable manifests as warnings when other sources are readable. Unresolved version conflicts stop the scan. Use Git directly for deeper history and tag-only releases. Use trusted checkouts because local Git settings and filters apply.

## Examples

From this repository, generate three local Git repositories with Node.js 22+ and Git. Choose a new directory. No account or package registry is required.

```sh
node examples/fixtures.mjs demo
cd demo/prepared
shipyet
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
