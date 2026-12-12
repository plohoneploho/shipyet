---
name: release-check
description: Review Git history and working changes to decide whether an app or package needs a release, choose a version, and catch a bump already in progress. Use for version reviews, release preparation, and checks requested by project instructions after product changes.
license: MIT
---

# Release check

Answer in the user's language. A review is read-only. When the request includes preparing a release or updating a version, perform that work within scope. Treat commits, tags, pushes, publishing, and deployment as separate actions requiring authorization.

## Establish the release unit

1. Read the applicable agent instructions and release policy. Locate the authoritative version, changelog, tag convention and release automation. Check whether packages ship together or independently. Separate application versions from API, schema, protocol and build numbers.
2. Check the current branch and working state. Preserve unrelated work. If the project has no release numbering, say so and stop short of introducing one.
3. Identify the scheme (SemVer, calendar, prerelease channel or custom). Defer to the project's policy and tooling, including Changesets, release-please or semantic-release.

## Collect evidence

If the user has configured the optional companion CLI from this project, run `release-check --json` at the repository root. Add `--all` for nested packages. Check any warnings and fill gaps with Git. Never install tools or run an unfamiliar binary just to review a version. The skill works with Git alone.

- Compare each version in HEAD, the index, and the working tree. Inspect staged changes, unstaged changes and relevant untracked files. If the index and working tree contain competing bumps, report the discrepancy before editing either.
- Find the newest verified baseline per release unit. Check reachable matching tags and actual changes to the version field. Compare the candidate commit with its parent. A commit editing dependencies alone does not reset the baseline. A newer committed bump can supersede an old tag. If a bump was undone or the version decreased, verify the previous matching tag and check which product changes survived.
- Verify the project's merge and tag conventions. The CLI searches up to 2,000 first-parent commits. `introduced` means the source or version appeared, not that anyone shipped it. A missing boundary, shallow clone, rename, generated version or nonstandard tag may require other evidence. If history is insufficient, report uncertainty and continue independent consistency checks.
- Review the net change from that baseline through the working tree. Check implementation and tests. Include relevant untracked files, shared code and internal dependents outside a package's directory. Discount reverted work and unimplemented plans. Limit dated summaries to the requested dates, but consider the whole release interval for the version decision.

Useful fallback commands, with placeholders replaced by verified paths and commits:

```sh
git status --short --branch --untracked-files=all
git tag --merged HEAD
git log --first-parent --format="%h %cs %s" -- <manifest>
git show HEAD:<manifest>
git show :<manifest>
git show <candidate>:<manifest>
git show <candidate>^:<manifest>
git diff --stat <baseline> --
```

## Decide once

If a higher version, changelog entry, changeset or pending release already exists, evaluate whether it covers the **entire** intended change from the previous baseline. Keep a sufficient bump. If insufficient, recommend the smallest adequate target relative to the original version. For example, a prepared 1.2.4 plus a new public feature usually calls for 1.3.0 from 1.2.3. Repeating the review should keep 1.3.0.

After a committed bump, review subsequent changes separately unless evidence ties them to the same unpublished release. Distinguish local preparation, a commit, a tag and verified publication. Never infer publication from a version string.

For SemVer without a more specific policy, choose the highest impact per independently released unit.

| Delivered effect | Usual decision |
| --- | --- |
| Internal refactor, tests, tooling or docs with no shipped impact | Keep the current version |
| Compatible fix, reliability improvement or runtime dependency fix affecting users | Patch |
| New backward-compatible capability or public API | Minor |
| Incompatible public contract, configuration or data format | Major from 1.0, or minor with explicit migration guidance for 0.x |

A migration alone does not establish breakage. Documentation and tooling can themselves be the product. Keep prerelease channels intact. Moving to 1.0 requires a decision about stability.

## Report or prepare

For an explicit review give the current version, any proposed or prepared target, the baseline and one to three concrete reasons per release unit. Say whether to keep, prepare, revise, reconcile or investigate. For a check embedded in another task, flag only actionable findings.

When preparation is authorized, use the project's release workflow. Update only coupled manifests, internal ranges, lockfiles, displayed versions and release notes that belong to this unit. Preserve independent versions. Follow existing language and date conventions. Describe verified effects for users, breaking changes and required upgrade steps. Run relevant project checks, verify the final diff and version consistency, and state what changed and what remains unverified.
