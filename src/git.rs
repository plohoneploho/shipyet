use crate::manifest::{self, Change, Manifest, SOURCES, State};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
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
    let output = command().args(args).output().context("could not run Git")?;
    ensure!(
        output.status.success(),
        "git {}: {}",
        args[0],
        String::from_utf8_lossy(&output.stderr).trim()
    );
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
    pub files: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct Report {
    pub head: String,
    pub shallow: bool,
    pub truncated: bool,
    pub manifests: Vec<Review>,
    pub warnings: Vec<String>,
}

pub fn inspect(all: bool) -> Result<Report> {
    let (repo, history) = Checkout::open(all)?;
    let mut blobs = Blobs::open()?;
    let mut manifests = vec![];
    let mut warnings = vec![];
    for path in repo.paths {
        match review(&path, &repo.head, &history, &mut blobs) {
            Ok(review) => manifests.push(review),
            Err(err) if all => warnings.push(format!("{path}: {err:#}")),
            Err(err) => return Err(err),
        }
    }
    ensure!(
        !manifests.is_empty(),
        "no readable version sources: {}",
        warnings.join(", ")
    );
    collect_files(&mut manifests, &repo.untracked)?;
    Ok(Report {
        head: repo.head,
        shallow: repo.shallow,
        truncated: history.truncated,
        manifests,
        warnings,
    })
}

fn review(path: &str, head_id: &str, history: &History, blobs: &mut Blobs) -> Result<Review> {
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
        files: None,
    })
}

struct Checkout {
    head: String,
    shallow: bool,
    paths: BTreeSet<String>,
    untracked: BTreeSet<String>,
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
        ensure!(
            lines.next() == Some(""),
            "run from the root of the Git working tree"
        );
        let shallow = lines.next().context("missing shallow status")? == "true";
        let head = lines.next().context("missing HEAD")?.to_owned();

        let (paths, untracked, log) = std::thread::scope(|scope| -> Result<_> {
            let refs = scope.spawn(|| History::tags(&head));
            let (paths, untracked) = Self::list(all, &head)?;
            Ok((
                paths,
                untracked,
                refs.join().expect("Git log thread failed")?,
            ))
        })?;
        let repo = Self {
            head,
            shallow,
            paths,
            untracked,
        };
        let history = History::read(&repo, log)?;
        Ok((repo, history))
    }

    fn list(all: bool, head: &str) -> Result<(BTreeSet<String>, BTreeSet<String>)> {
        let mut paths = BTreeSet::new();
        let mut untracked = BTreeSet::new();
        let listing = git(&[
            "ls-files",
            "-z",
            "-t",
            "--cached",
            "--others",
            "--exclude-standard",
            &format!("--with-tree={head}"),
        ])?;
        for entry in listing.split_terminator('\0') {
            let (flag, path) = entry.split_once(' ').context("invalid ls-files record")?;
            if flag == "?" {
                untracked.insert(path.to_owned());
            }
            if (all || !path.contains('/')) && SOURCES.contains(&path.rsplit('/').next().unwrap()) {
                // --with-tree also marks staged removals as M.
                if flag == "M" {
                    ensure!(
                        git(&["--literal-pathspecs", "ls-files", "-u", "-z", "--", path])?
                            .is_empty(),
                        "unresolved conflict in {path}"
                    );
                }
                ensure!(
                    !path.contains(['\n', '\r']),
                    "unsupported newline in manifest path"
                );
                paths.insert(path.to_owned());
            }
        }
        ensure!(
            !paths.is_empty(),
            "no supported version source found (try --all for nested packages)"
        );
        Ok((paths, untracked))
    }
}

fn directory(path: &str) -> &str {
    &path[..path.rfind('/').map_or(0, |i| i + 1)]
}

// Limit each comparison to the directories sharing that baseline.
fn collect_files(manifests: &mut [Review], untracked: &BTreeSet<String>) -> Result<()> {
    let mut groups = HashMap::<String, Vec<&mut Review>>::new();
    for review in manifests {
        if let Some(b) = &review.boundary {
            groups.entry(b.commit.clone()).or_default().push(review);
        }
    }
    for (commit, reviews) in groups {
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--name-only",
            "-z",
            &commit,
            "--",
        ];
        let dirs: BTreeSet<_> = reviews.iter().map(|m| directory(&m.path)).collect();
        if !dirs.contains("") && dirs.iter().map(|s| s.len() + 3).sum::<usize>() < 24000 {
            args.extend(dirs);
        }
        let diff = git(&args)?;
        let files: BTreeSet<_> = diff
            .split_terminator('\0')
            .chain(untracked.iter().map(String::as_str))
            .collect();
        for m in reviews {
            let prefix = directory(&m.path);
            m.files = Some(
                files
                    .range(prefix..)
                    .take_while(|p| p.starts_with(prefix))
                    .map(|&s| s.to_owned())
                    .collect(),
            );
        }
    }
    Ok(())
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
