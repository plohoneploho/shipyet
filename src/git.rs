mod changes;

use crate::failure;
use crate::manifest::{self, Change, Manifest, SOURCES, State};
use anyhow::{Context, Result, ensure};
use changes::{Changes, Counts};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdout, Command, Stdio};

fn command() -> Command {
    let mut git = Command::new("git");
    git.args([
        "--no-optional-locks",
        "-c",
        "log.showSignature=false",
        "-c",
        "color.ui=false",
    ])
    .env("GIT_NO_LAZY_FETCH", "1")
    .env("GIT_TERMINAL_PROMPT", "0");
    git
}

fn git(args: &[&str]) -> Result<String> {
    let output = command()
        .args(args)
        .output()
        .map_err(|e| failure("git_unavailable", format!("could not run Git: {e}")))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        let code = if args[0] == "rev-parse" {
            "repository_unavailable"
        } else {
            "git_failed"
        };
        return Err(failure(code, format!("git {}: {}", args[0], detail.trim())));
    }
    String::from_utf8(output.stdout).context("Git output contains non-UTF-8 paths or tags")
}

#[derive(Serialize)]
pub struct Review {
    pub path: String,
    pub head: Option<String>,
    pub index: Option<String>,
    pub working: Option<String>,
    pub state: State,
    pub boundary: Option<Boundary>,
    pub file_count: Option<usize>,
    #[serde(flatten)]
    listing: Option<Listing>,
}

#[derive(Serialize)]
struct Listing {
    files: Option<Vec<String>>,
}

impl Review {
    pub fn files(&self) -> Option<&[String]> {
        self.listing.as_ref()?.files.as_deref()
    }
}

#[derive(Serialize)]
pub struct SharedCandidates {
    pub commit: String,
    pub file_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct Report {
    pub head: String,
    pub shallow: bool,
    pub truncated: bool,
    pub manifests: Vec<Review>,
    pub shared_candidates: Vec<SharedCandidates>,
    pub warnings: Vec<String>,
    change_counts: Counts,
    #[serde(skip_serializing_if = "Option::is_none")]
    changes: Option<Changes>,
}

impl Report {
    pub fn counts(&self) -> [usize; 4] {
        let c = &self.change_counts;
        [c.staged, c.unstaged, c.untracked, c.conflicted]
    }
}

pub fn inspect(all: bool, summary: bool) -> Result<Report> {
    let (repo, history) = Checkout::open(all)?;
    let mut blobs = Blobs::open()?;
    let mut manifests = vec![];
    let mut warnings = vec![];
    for path in repo.paths {
        match review(&path, &repo.head, &history, &mut blobs, summary) {
            Ok(review) => manifests.push(review),
            Err(err) if all => warnings.push(format!("{path}: {err:#}")),
            Err(err) => return Err(failure("invalid_manifest", format!("{err:#}"))),
        }
    }
    if manifests.is_empty() {
        return Err(failure(
            "invalid_manifest",
            format!("no readable version sources: {}", warnings.join(", ")),
        ));
    }
    let shared_candidates = collect_files(&mut manifests, &repo.changes, summary)?;
    Ok(Report {
        head: repo.head,
        shallow: repo.shallow,
        truncated: history.truncated,
        manifests,
        shared_candidates,
        warnings,
        change_counts: repo.changes.counts(),
        changes: (!summary).then_some(repo.changes),
    })
}

fn review(
    path: &str,
    head_id: &str,
    history: &History,
    blobs: &mut Blobs,
    summary: bool,
) -> Result<Review> {
    let working = manifest::working_version(path).with_context(|| format!("reading {path}"))?;
    let head = blobs.read(path, &format!("{}:{path}", head_id))?;
    let index = blobs.read(path, &format!(":{path}"))?.into_version();
    let boundary = history.boundary(path, &head, blobs)?;
    let head = head.into_version();
    let state = manifest::state(head.as_deref(), index.as_deref(), working.as_deref());

    Ok(Review {
        path: path.to_owned(),
        head,
        index,
        working,
        state,
        boundary,
        file_count: None,
        listing: (!summary).then_some(Listing { files: None }),
    })
}

struct Checkout {
    head: String,
    shallow: bool,
    paths: BTreeSet<String>,
    changes: Changes,
}

impl Checkout {
    fn open(all: bool) -> Result<(Self, History)> {
        let info = git(&[
            "rev-parse",
            "--show-prefix",
            "--is-shallow-repository",
            "--verify",
            "HEAD",
        ])
        .context("run from a Git working tree with at least one commit")?;
        let mut lines = info.lines();
        if lines.next() != Some("") {
            return Err(failure(
                "not_at_root",
                "run from the root of the Git working tree",
            ));
        }
        let shallow = lines.next().context("missing shallow status")? == "true";
        let head = lines.next().context("missing HEAD")?.to_owned();

        let (paths, changes, log) = std::thread::scope(|scope| -> Result<_> {
            let refs = scope.spawn(|| History::tags(&head));
            let status = scope.spawn(Changes::read);
            let tracked = git(&["ls-files", "-z", "--cached", &format!("--with-tree={head}")])?;
            let changes = status.join().expect("Git status thread failed")?;
            let paths = Self::list(all, &tracked, &changes)?;
            Ok((paths, changes, refs.join().expect("Git log thread failed")?))
        })?;
        let repo = Self {
            head,
            shallow,
            paths,
            changes,
        };
        let history = History::read(&repo, log)?;
        Ok((repo, history))
    }

    fn list(all: bool, tracked: &str, changes: &Changes) -> Result<BTreeSet<String>> {
        let mut paths = BTreeSet::new();
        for path in changes.with_untracked(tracked) {
            if (all || !path.contains('/')) && SOURCES.contains(&path.rsplit('/').next().unwrap()) {
                if changes.is_conflicted(path) {
                    return Err(failure(
                        "version_conflict",
                        format!("unresolved conflict in {path}"),
                    ));
                }
                ensure!(
                    !path.contains(['\n', '\r']),
                    "unsupported newline in manifest path"
                );
                paths.insert(path.to_owned());
            }
        }
        if paths.is_empty() {
            return Err(failure(
                "no_manifest",
                "no supported version source found (try --all for nested packages)",
            ));
        }
        Ok(paths)
    }
}

fn directory(path: &str) -> &str {
    &path[..path.rfind('/').map_or(0, |i| i + 1)]
}

// Keep directory counts local. A shared module can affect several packages,
// so expose paths outside known nested packages once per distinct baseline.
fn collect_files(
    manifests: &mut [Review],
    changes: &Changes,
    summary: bool,
) -> Result<Vec<SharedCandidates>> {
    let mut groups = BTreeMap::<String, Vec<&mut Review>>::new();
    let mut packages = BTreeSet::new();
    for review in manifests {
        if let Some(b) = &review.boundary {
            if review.path.contains('/') {
                packages.insert(directory(&review.path).to_owned());
            }
            groups.entry(b.commit.clone()).or_default().push(review);
        }
    }
    let mut shared = vec![];
    for (commit, reviews) in groups {
        let diff = git(&[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--name-only",
            "-z",
            &commit,
            "--",
        ])?;
        let files: BTreeSet<_> = changes.with_untracked(&diff).collect();
        if reviews.iter().any(|m| m.path.contains('/')) {
            let mut candidates = SharedCandidates {
                commit,
                file_count: 0,
                files: (!summary).then(Vec::new),
            };
            for &path in &files {
                if path
                    .match_indices('/')
                    .any(|(i, _)| packages.contains(&path[..=i]))
                {
                    continue;
                }
                candidates.file_count += 1;
                if let Some(list) = &mut candidates.files {
                    list.push(path.to_owned());
                }
            }
            if candidates.file_count > 0 {
                shared.push(candidates);
            }
        }
        for m in reviews {
            let prefix = directory(&m.path);
            let matching = files.range(prefix..).take_while(|p| p.starts_with(prefix));
            m.file_count = Some(if let Some(listing) = &mut m.listing {
                let paths: Vec<_> = matching.map(|&s| s.to_owned()).collect();
                let count = paths.len();
                listing.files = Some(paths);
                count
            } else {
                matching.count()
            });
        }
    }
    Ok(shared)
}

// One process reads all snapshots by object id. No checkout or diff patch parsing.
struct Blobs {
    child: Child,
    out: BufReader<ChildStdout>,
}

impl Blobs {
    fn open() -> Result<Self> {
        let mut child = command()
            .args(["cat-file", "--batch"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let out = BufReader::new(child.stdout.take().unwrap());
        Ok(Self { child, out })
    }

    fn read(&mut self, path: &str, rev: &str) -> Result<Manifest> {
        writeln!(self.child.stdin.as_mut().unwrap(), "{rev}")?;
        let mut header = String::new();
        self.out.read_line(&mut header)?;
        if header.ends_with(" missing\n") && rev.contains(':') {
            return Ok(Manifest::default());
        }
        let mut fields = header.split_whitespace();
        fields.next();
        let is_blob = fields.next() == Some("blob");
        let len: usize = fields.next().context("missing blob size")?.parse()?;
        if !is_blob || len > 8 * 1024 * 1024 {
            std::io::copy(
                &mut self.out.by_ref().take(len as u64 + 1),
                &mut std::io::sink(),
            )?;
            ensure!(is_blob, "expected a blob for {rev}");
            anyhow::bail!("manifest exceeds 8 MiB: {path}");
        }
        let mut data = vec![0; len + 1];
        self.out.read_exact(&mut data)?;
        // Intent-to-add has an empty blob in the index.
        if len == 0 && rev.starts_with(':') {
            return Ok(Manifest::default());
        }
        Manifest::parse(path, &data[..len]).with_context(|| format!("reading {path} at {rev}"))
    }
}

impl Drop for Blobs {
    fn drop(&mut self) {
        self.child.stdin.take();
        // A malformed or oversized response can leave the child blocked writing.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Serialize)]
pub struct Boundary {
    pub commit: String,
    pub kind: &'static str,
    pub tag: Option<String>,
}

struct Event {
    commit: String,
    tags: Vec<String>,
    before: HashMap<String, String>,
}

struct History {
    events: Vec<Event>,
    truncated: bool,
    shallow: bool,
}

impl History {
    fn tags(head: &str) -> Result<String> {
        // Keep tags on commits which did not themselves touch a manifest.
        git(&[
            "log",
            "--first-parent",
            "-2001",
            "--format=%H%x09%D",
            "--decorate=short",
            "--decorate-refs=refs/tags/",
            head,
        ])
    }

    fn read(repo: &Checkout, log: String) -> Result<Self> {
        let mut events: Vec<Event> = log
            .lines()
            .map(|line| {
                let (hash, refs) = line.split_once('\t').unwrap_or((line, ""));
                Event {
                    commit: hash.to_owned(),
                    tags: refs
                        .split(", ")
                        .filter_map(|s| s.strip_prefix("tag: ").map(str::to_owned))
                        .collect(),
                    before: HashMap::new(),
                }
            })
            .collect();
        let truncated = events.len() > 2000;
        let range = if truncated {
            format!("{}..{}", events.pop().unwrap().commit, repo.head)
        } else {
            repo.head.clone()
        };

        // A second pass restricted to version sources gives old blob IDs in one walk.
        let mut args = vec![
            "log",
            "--first-parent",
            "--diff-merges=first-parent",
            "--root",
            "--raw",
            "--no-renames",
            "--no-abbrev",
            "--format=%H",
            "-z",
            &range,
            "--",
        ];
        let specs = SOURCES.map(|s| format!(":(glob)**/{s}"));
        if repo.paths.iter().map(|s| s.len() + 3).sum::<usize>() < 24000 {
            args.insert(0, "--literal-pathspecs");
            args.extend(repo.paths.iter().map(String::as_str));
        } else {
            args.extend(specs.iter().map(String::as_str));
        }
        let raw = git(&args)?;
        let mut records = raw.split_terminator('\0');
        let mut remaining = events.iter_mut();
        let mut current = None;
        while let Some(record) = records.next() {
            let record = record.trim_start_matches('\n');
            if record.starts_with(':') {
                let oid = record
                    .split_whitespace()
                    .nth(2)
                    .context("missing parent blob")?;
                let path = records.next().context("missing changed path")?;
                let event: &mut Event = current.as_deref_mut().context("missing commit")?;
                event.before.insert(path.to_owned(), oid.to_owned());
            } else {
                current = Some(
                    remaining
                        .find(|e| e.commit == record)
                        .context("unexpected Git history order")?,
                );
            }
        }
        Ok(Self {
            events,
            truncated,
            shallow: repo.shallow,
        })
    }

    fn boundary(&self, path: &str, head: &Manifest, blobs: &mut Blobs) -> Result<Option<Boundary>> {
        let Some(matching) = head.tags(path) else {
            return Ok(None);
        };
        let mut rollback = false;
        for (i, event) in self.events.iter().enumerate() {
            if let Some(tag) = event.tags.iter().find(|t| matching.contains(t)) {
                if rollback
                    && !matches!(
                        head.change_from(blobs.read(path, &format!("{}:{path}", event.commit))?),
                        Change::Same
                    )
                {
                    continue;
                }
                return Ok(Some(Boundary {
                    commit: event.commit.clone(),
                    kind: "tag",
                    tag: Some(tag.clone()),
                }));
            }
            if rollback {
                continue;
            }
            let Some(oid) = event.before.get(path) else {
                continue;
            };
            let kind = if oid.bytes().all(|b| b == b'0') {
                if self.shallow && i + 1 == self.events.len() {
                    return Ok(None);
                }
                "introduced"
            } else {
                match head.change_from(blobs.read(path, oid)?) {
                    Change::Same => continue,
                    Change::Introduced => "introduced",
                    Change::Updated => "version-change",
                    // A reverted bump can leave the feature in place. Require a verified tag.
                    Change::Rollback => {
                        rollback = true;
                        continue;
                    }
                }
            };
            return Ok(Some(Boundary {
                commit: event.commit.clone(),
                kind,
                tag: None,
            }));
        }
        Ok(None)
    }
}
