mod git;
mod manifest;

use anyhow::{Result, bail};
use git::{Report, inspect};
use std::{env, io};

const HELP: &str = "release-check [--all] [--json]
Run in a Git repository root. Inspect local Git data without updating the repository.
  --all       Include nested package.json, Cargo.toml, pyproject.toml and VERSION
  --json      Print machine-readable evidence
  -V          Show version
  -h, --help  Show this help";

fn print_report(report: &Report) {
    println!("HEAD {}", &report.head[..10]);
    if report.shallow {
        println!("Shallow clone. Earlier history may be unavailable.");
    }
    if report.truncated {
        println!("Search limited to 2,000 first-parent commits.");
    }
    for warning in &report.warnings {
        println!("Skipped {}", warning.escape_debug());
    }
    for m in &report.manifests {
        println!("\n{}  [{:?}]", m.path.escape_debug(), m.state);
        println!(
            "  HEAD {}   index {}   working {}",
            m.head.as_deref().unwrap_or("?").escape_debug(),
            m.index.as_deref().unwrap_or("?").escape_debug(),
            m.working.as_deref().unwrap_or("?").escape_debug()
        );
        if let (Some(b), Some(files)) = (&m.boundary, &m.files) {
            println!(
                "  {} {}   {} changed file(s)",
                b.tag.as_deref().unwrap_or(b.kind).escape_debug(),
                &b.commit[..10],
                files.len()
            );
            for file in files.iter().take(8) {
                println!("    {}", file.escape_debug());
            }
            if files.len() > 8 {
                println!("    ... {} more (use --json)", files.len() - 8);
            }
        } else {
            println!("  No verified boundary. Review project policy and history manually.");
        }
    }
}

fn main() -> Result<()> {
    let mut all = false;
    let mut json = false;
    for arg in env::args().skip(1) {
        match arg.as_str() {
            "--all" => all = true,
            "--json" => json = true,
            "--help" | "-h" => {
                println!("{HELP}");
                return Ok(());
            }
            "--version" | "-V" => {
                println!("release-check {}", env!("CARGO_PKG_VERSION"));
                return Ok(());
            }
            _ => bail!("unknown option {arg}\n{HELP}"),
        }
    }
    let report = inspect(all)?;
    if json {
        serde_json::to_writer_pretty(io::stdout().lock(), &report)?;
        println!();
    } else {
        print_report(&report);
    }
    Ok(())
}
