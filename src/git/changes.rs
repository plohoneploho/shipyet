use super::git;
use anyhow::{Result, bail};
use serde::Serialize;
use std::collections::BTreeSet;

#[derive(Default, Serialize)]
pub(super) struct Changes {
    staged: BTreeSet<String>,
    unstaged: BTreeSet<String>,
    untracked: BTreeSet<String>,
    conflicted: BTreeSet<String>,
}

#[derive(Serialize)]
pub(super) struct Counts {
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicted: usize,
}

impl Changes {
    pub(super) fn read() -> Result<Self> {
        let output = git(&[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
        ])?;
        let mut changes = Self::default();
        for record in output.split_terminator('\0') {
            let [x, y, b' ', ..] = record.as_bytes() else {
                bail!("invalid git status record");
            };
            let path = &record[3..];
            // In an unmerged record the two columns describe the merge sides.
            match (*x, *y) {
                (b'?', b'?') => {
                    changes.untracked.insert(path.to_owned());
                }
                (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => {
                    changes.conflicted.insert(path.to_owned());
                }
                (index, worktree) => {
                    if index != b' ' {
                        changes.staged.insert(path.to_owned());
                    }
                    if worktree != b' ' {
                        changes.unstaged.insert(path.to_owned());
                    }
                }
            }
        }
        Ok(changes)
    }

    pub(super) fn is_conflicted(&self, path: &str) -> bool {
        self.conflicted.contains(path)
    }

    // Both tracked inventory and release diffs omit paths not yet added to Git.
    pub(super) fn with_untracked<'a>(&'a self, tracked: &'a str) -> impl Iterator<Item = &'a str> {
        tracked
            .split_terminator('\0')
            .chain(self.untracked.iter().map(String::as_str))
    }

    pub(super) fn counts(&self) -> Counts {
        Counts {
            staged: self.staged.len(),
            unstaged: self.unstaged.len(),
            untracked: self.untracked.len(),
            conflicted: self.conflicted.len(),
        }
    }
}
