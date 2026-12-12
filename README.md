# ShipYet

[По-русски](README.ru.md) · [Skill](skills/shipyet/SKILL.md) · [MIT](LICENSE)

**Are we ready to ship yet?**

Fast, Git-aware release analysis for developers and AI agents. Built in Rust.

The ShipYet skill helps your agent decide whether to bump a version, keep a prepared release, or skip a release entirely. It reviews each package against its own history and explains the impact on users. The optional CLI collects the Git evidence locally.

## What a review looks like

> **Keep the prepared 1.3.0.** The new public `initials()` function fits a minor release from `v1.2.3`. The code is staged. The version and changelog are still unstaged. Publication has not been verified.

The skill can also prepare version files and release notes when asked. A review alone makes no edits. It grants no permission to commit, push, tag, publish or deploy.

## Install the skill

From your project, install the skill with the [Skills CLI](https://github.com/vercel-labs/skills) and choose your agent.

```sh
npx skills add plohoneploho/shipyet --skill shipyet
```

For manual installation, copy the **entire** [skills/shipyet](skills/shipyet/) directory to one destination below. The destination should contain `SKILL.md` directly. Keep any existing local edits before replacing a previous installation. Start a fresh session in your project.

| Agent | Project directory | Personal directory | Invoke |
| --- | --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `.agents/skills/shipyet` | `~/.agents/skills/shipyet` | `$shipyet` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/shipyet` | `~/.claude/skills/shipyet` | `/shipyet` |
| [Cursor](https://cursor.com/docs/skills) | `.cursor/skills/shipyet` | `~/.cursor/skills/shipyet` | `/shipyet` |

For other clients, follow their [Agent Skills](https://agentskills.io/specification) discovery rules. Avoid duplicate installations in directories the same client scans.

Try “Review the changes since the last version. Which packages need a release? Leave files untouched.” Git is enough for the skill. No server, npm package or Rust build is required.

## Use the optional Rust CLI

With stable Rust and Git installed, you can install the command directly from this repository.

```sh
cargo install --git https://github.com/plohoneploho/shipyet --locked
```

To build from a local checkout, run this in the source directory.

```sh
cargo build --release --locked
```

Run `target/release/shipyet` (`.exe` on Windows) by its absolute path **from the root of the repository under review**. Tell your agent which executable you installed if you want it to use the shortcut.

```sh
shipyet              # root manifests
shipyet --all        # also scan nested packages
shipyet --all --json # complete paths and machine-readable evidence
```

```text
Git history + index + working files → Rust CLI → version evidence ┐
Project policy + implementation + tests ───────────────────────────┴→ agent recommendation
```

The CLI runs local Git commands. It compares HEAD, the index and the working tree, including non-ignored untracked files. It reads historical blobs in one Git process and groups file comparisons by baseline. It never writes version files, runs a project build or publishes anything. Use it in trusted checkouts, as normal Git configuration and filters still apply.

| State | Meaning |
| --- | --- |
| `unchanged` | All three version strings agree. Product changes may still need a release. |
| `prepared` | Working SemVer is higher than HEAD. The index agrees with either side. |
| `diverged` | The staged version differs from both HEAD and the working copy. Reconcile before editing. |
| `changed` | Version text changed without a confirmed SemVer increase. |
| `unknown` | At least one snapshot lacks a readable static version. |

### Reading the evidence

- Sources are `package.json`, `Cargo.toml` (package or local workspace version), `pyproject.toml` (project or legacy Poetry table) and a single value in `VERSION`. Dynamic versions and inheritance from a different manifest need manual review.
- Searches the latest 2,000 first-parent commits. It recognizes root tags such as `v1.2.3` or `1.2.3` and package tags like `@demo/names@1.2.3`. A newer change of the version field takes precedence over an older tag. A SemVer rollback requires a matching earlier tag whose file version agrees.
- `introduced` marks the first appearance of the source or version at that path. Check for moves and renames. No boundary proves publication. Check `shallow`, `truncated` and `warnings` before drawing conclusions.
- `files` shows net changes within the manifest directory, including its subdirectories. Review shared code and dependents separately. An empty list means no net file changes. A null value means no baseline was established. Text output previews eight paths per manifest.
- The CLI expects a checkout with at least one commit, UTF-8 paths and regular manifests up to 8 MiB. In `--all` mode unreadable manifests appear in warnings if other sources are readable. Unresolved version conflicts stop the scan. Use Git directly for other schemes, tag-only releases or deeper history.

## Reproduce the examples

Choose a new directory and run the generator from this repository with Node.js 22+ and Git.

```sh
node examples/fixtures.mjs demo
```

Review each generated repository independently. These fixtures use local Git only. They need no account or registry.

| Repository | Expected decision |
| --- | --- |
| `demo/prepared` | Keep `1.3.0`. The new export is staged, the version and notes are unstaged. |
| `demo/reverted` | Keep `1.2.3`. A feature was added and then completely reverted. |
| `demo/packages` | Recommend `1.3.0` for names and `2.0.2` for time. One adds an API, the other fixes a conversion. |

Run the automated checks from this source directory.

```sh
cargo fmt --check
cargo test --locked
cargo build --locked
node --test
```

The tests verify Git state and CLI output. Evaluate agent recommendations separately against the examples above.
