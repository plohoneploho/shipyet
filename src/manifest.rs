use anyhow::{Result, ensure};
use semver::Version;
use serde::Serialize;
use std::{env, fs, io, path::Path};

pub fn working_version(path: &str) -> Result<Option<String>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    ensure!(
        meta.is_file() && meta.len() <= 8 * 1024 * 1024,
        "expected a regular file up to 8 MiB"
    );
    let file = Path::new(path).canonicalize()?;
    ensure!(
        file.starts_with(env::current_dir()?.canonicalize()?),
        "path outside checkout"
    );
    Ok(Manifest::parse(path, &fs::read(file)?)?.version)
}

pub const SOURCES: [&str; 4] = ["package.json", "Cargo.toml", "pyproject.toml", "VERSION"];

pub enum Change {
    Same,
    Introduced,
    Updated,
    Rollback,
}

#[derive(Default, Debug)]
pub struct Manifest {
    name: Option<String>,
    version: Option<String>,
}

impl Manifest {
    pub fn parse(path: &str, data: &[u8]) -> Result<Self> {
        let text = std::str::from_utf8(data)?.trim_start_matches('\u{feff}');
        let file = Path::new(path).file_name().and_then(|s| s.to_str());
        let (name, version) = match file {
            Some("package.json") => {
                let root: serde_json::Value = serde_json::from_str(text)?;
                let field = |key: &str| root[key].as_str().map(str::to_owned);
                (field("name"), field("version"))
            }
            Some("pyproject.toml" | "Cargo.toml") => {
                // TOML diagnostics can include entire source lines from private manifests.
                let root = text
                    .parse::<toml::Table>()
                    .map_err(|_| anyhow::anyhow!("invalid TOML manifest"))?;
                let package = if file == Some("Cargo.toml") {
                    let workspace = root.get("workspace").and_then(|w| w.get("package"));
                    match root.get("package") {
                        Some(p)
                            if p.get("version")
                                .and_then(|v| v.get("workspace"))
                                .and_then(toml::Value::as_bool)
                                != Some(true) =>
                        {
                            Some(p)
                        }
                        _ => workspace,
                    }
                } else {
                    root.get("project")
                        .or_else(|| root.get("tool")?.get("poetry"))
                };
                let field = |key: &str| package?.get(key)?.as_str().map(str::to_owned);
                (field("name"), field("version"))
            }
            Some("VERSION") => {
                let value = text.trim();
                anyhow::ensure!(
                    !value.is_empty() && !value.contains(char::is_whitespace),
                    "expected one version in VERSION"
                );
                (None, Some(value.to_owned()))
            }
            _ => anyhow::bail!("unsupported source: {path}"),
        };
        Ok(Self {
            name,
            version: version.filter(|s| !s.trim().is_empty()),
        })
    }

    pub fn into_version(self) -> Option<String> {
        self.version
    }

    pub fn change_from(&self, parent: Self) -> Change {
        if parent.version == self.version {
            return Change::Same;
        }
        let Some(old) = parent.version else {
            return Change::Introduced;
        };
        if let (Ok(before), Ok(after)) = (
            Version::parse(&old),
            Version::parse(self.version.as_deref().unwrap_or_default()),
        ) && after.cmp_precedence(&before).is_lt()
        {
            return Change::Rollback;
        }
        Change::Updated
    }

    pub fn tags(&self, path: &str) -> Option<Vec<String>> {
        let version = self.version.as_ref()?;
        let mut tags = vec![];
        if !path.contains('/') {
            tags.push(version.clone());
            tags.push(format!("v{version}"));
        }
        if let Some(name) = &self.name {
            tags.push(format!("{name}@{version}"));
        }
        Some(tags)
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Unknown,
    Unchanged,
    Diverged,
    Prepared,
    Changed,
}

pub fn state(head: Option<&str>, index: Option<&str>, working: Option<&str>) -> State {
    let (Some(h), Some(i), Some(w)) = (head, index, working) else {
        return State::Unknown;
    };
    if i != h && i != w {
        return State::Diverged;
    }
    if h == w {
        return State::Unchanged;
    }
    if let (Ok(old), Ok(new)) = (Version::parse(h), Version::parse(w))
        && new.cmp_precedence(&old).is_gt()
    {
        return State::Prepared;
    }
    State::Changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_three_snapshots_without_guessing_custom_order() {
        let old = Some("1.2.3");
        let new = Some("1.3.0");
        assert_eq!(state(old, old, new), State::Prepared);
        assert_eq!(state(old, new, new), State::Prepared);
        assert_eq!(state(old, new, old), State::Diverged);
        assert_eq!(state(old, old, old), State::Unchanged);
        assert_eq!(state(old, old, Some("1.2.3+build")), State::Changed);
        assert_eq!(state(new, new, old), State::Changed);
        assert_eq!(state(old, old, Some("2026.12")), State::Changed);
        assert_eq!(state(None, new, new), State::Unknown);
    }

    #[test]
    fn reads_static_versions_only() -> Result<()> {
        for (path, data) in [
            ("Cargo.toml", "[workspace.package]\nversion = '3.2.1'"),
            ("pyproject.toml", "[project]\nversion = '3.2.1'"),
            ("dir/pyproject.toml", "[tool.poetry]\nversion = '3.2.1'"),
            ("VERSION", "3.2.1\r\n"),
        ] {
            assert_eq!(
                Manifest::parse(path, data.as_bytes())?.version.as_deref(),
                Some("3.2.1")
            );
        }
        let dynamic = b"[project]\ndynamic = ['version']";
        assert!(
            Manifest::parse("pyproject.toml", dynamic)?
                .version
                .is_none()
        );
        assert!(Manifest::parse("package.json", b"{bad").is_err());
        Ok(())
    }
}
