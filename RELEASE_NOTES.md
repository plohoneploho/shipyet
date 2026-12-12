## ShipYet 0.3.0

Codex, Claude Code and Cursor can now prompt a release review after file edits. Hooks are optional. To install or upgrade with reminders in Codex, run this with Node.js 22+ and Git.

```sh
npx --yes github:plohoneploho/shipyet#v0.3.0 --hooks remind
```

Start a fresh session and use `/hooks` in Codex CLI to review and trust the new entries. Use `--agent claude-code`, `--agent cursor` or `--agent all` to select other clients.

## Choose when to review

- `--hooks remind` asks the agent to check the release before answering, once per edited turn.
- `--hooks review` requests one extra read-only pass at the end of an edited turn. This may use additional tokens.
- `--hooks off` removes ShipYet’s hook entries for the selected clients and keeps the skill and CLI.

Hooks listen for native editing tools. Use the skill explicitly after shell-only changes.

## Monorepos

`shipyet --all --json` now lists `shared_candidates` by baseline. This helps identify shared code that may affect a package even when its own directory has no changes. Check imports and build inputs to confirm which packages need a release.

## Upgrading from 0.2

Omit `--hooks` to keep your current hook settings. Enabling hooks requires the native 0.3.0 CLI and is incompatible with a manual-only Codex installation. JSON reports keep `schema_version: 1` and existing package counts. The new `shared_candidates` field omits paths in summary mode.

[English guide](https://github.com/plohoneploho/shipyet/blob/v0.3.0/README.md) · [Инструкция на русском](https://github.com/plohoneploho/shipyet/blob/v0.3.0/README.ru.md)
