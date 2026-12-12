## Install ShipYet for Codex

With Node.js 22+ and Git, run this once and start a fresh session.

```sh
npx --yes github:plohoneploho/shipyet#v0.2.0
```

Append `--manual` to use the skill only when you call `$shipyet` in Codex. Use `--agent claude-code`, `--agent cursor` or `--skill-only` for other setups.

## What's new

- Install the skill and a native CLI together without a Rust toolchain. The installer checks the downloaded file against `SHA256SUMS` and verifies the CLI version.
- See staged, unstaged, untracked and conflicted paths separately. A staged change stays visible even when an unstaged edit cancels it out.
- Start with `--json --summary` for per-package counts. Request full path lists only when needed.

## Upgrading from 0.1

JSON consumers should check `schema_version` (currently 1) and `ok`. Parse stdout on nonzero exits to read `error.code` and `error.message`. Full reports keep `manifests[].files`. Summary reports omit the path lists.

Keep one skill copy per client. Back up any custom skill files before switching installers. The installer preserves local edits and leaves PATH unchanged.

[English guide](https://github.com/plohoneploho/shipyet/blob/v0.2.0/README.md) · [Инструкция на русском](https://github.com/plohoneploho/shipyet/blob/v0.2.0/README.ru.md)
