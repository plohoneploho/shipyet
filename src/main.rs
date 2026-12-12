mod git;
mod hooks;
mod manifest;

use anyhow::Result;
use git::{Report, inspect};
use serde::Serialize;
use serde_json::json;
use std::{env, fmt, io, process::ExitCode};

const SCHEMA_VERSION: u8 = 1;
const VERSION: &str = env!("CARGO_PKG_VERSION");

const HELP: &str = "shipyet [--all] [--json] [--summary]
Run in a Git repository root. Inspect local Git data without updating the repository.
  --all       Include nested package.json, Cargo.toml, pyproject.toml and VERSION
  --json      Write versioned results or errors to stdout
  --summary   Omit file paths and keep counts per manifest
  -V          Show version
  -h, --help  Show this help

shipyet hook <codex|claude-code|cursor> <remind|review>
  Read one client event from stdin and return the client's JSON response.";

fn print_report(report: &Report) {
    println!("HEAD {}", &report.head[..10]);
    let [staged, unstaged, untracked, conflicted] = report.counts();
    println!(
        "Staged {staged}   unstaged {unstaged}   untracked {untracked}   conflicted {conflicted}"
    );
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
        if let (Some(b), Some(count)) = (&m.boundary, m.file_count) {
            println!(
                "  {} {}   {} changed file(s)",
                b.tag.as_deref().unwrap_or(b.kind).escape_debug(),
                &b.commit[..10],
                count
            );
            let Some(files) = m.files() else { continue };
            print_files(files);
        } else {
            println!("  No verified boundary. Review project policy and history manually.");
        }
    }
    for shared in &report.shared_candidates {
        println!(
            "\nOutside nested packages since {}   {} file(s) to check for shared impact",
            &shared.commit[..10],
            shared.file_count
        );
        if let Some(files) = &shared.files {
            print_files(files);
        }
    }
}

fn print_files(files: &[String]) {
    for file in files.iter().take(8) {
        println!("    {}", file.escape_debug());
    }
    if files.len() > 8 {
        println!("    ... {} more (use --json)", files.len() - 8);
    }
}

#[derive(Debug)]
struct Failure {
    code: &'static str,
    message: String,
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Failure {}

fn failure(code: &'static str, message: impl Into<String>) -> anyhow::Error {
    Failure {
        code,
        message: message.into(),
    }
    .into()
}

#[derive(Serialize)]
struct Output<T> {
    schema_version: u8,
    cli_version: &'static str,
    ok: bool,
    #[serde(flatten)]
    payload: T,
}

fn emit(ok: bool, payload: impl Serialize) -> Result<()> {
    let output = Output {
        schema_version: SCHEMA_VERSION,
        cli_version: VERSION,
        ok,
        payload,
    };
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &output)?;
    io::Write::write_all(&mut stdout, b"\n")?;
    Ok(())
}

#[derive(Serialize)]
struct Evidence {
    summary: bool,
    #[serde(flatten)]
    report: Report,
}

fn run(args: &[String], as_json: bool) -> Result<()> {
    if let [cmd, agent, mode] = args
        && cmd == "hook"
        && matches!(agent.as_str(), "codex" | "claude-code" | "cursor")
        && matches!(mode.as_str(), "remind" | "review")
    {
        println!("{}", hooks::respond(agent, mode));
        return Ok(());
    }
    let mut all = false;
    let mut summary = false;
    for arg in args {
        match arg.as_str() {
            "--all" => all = true,
            "--summary" => summary = true,
            "--json" => {}
            "--help" | "-h" => {
                if as_json {
                    return emit(true, json!({"help":HELP}));
                }
                println!("{HELP}");
                return Ok(());
            }
            "--version" | "-V" => {
                if as_json {
                    return emit(true, json!({"name":"shipyet", "hook_version":1}));
                }
                println!("shipyet {VERSION}");
                return Ok(());
            }
            _ => {
                return Err(failure(
                    "invalid_arguments",
                    format!("unknown option {arg}"),
                ));
            }
        }
    }
    let report = inspect(all, summary)?;
    if as_json {
        emit(true, Evidence { summary, report })?;
    } else {
        print_report(&report);
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    let as_json = args.iter().any(|a| a == "--json");
    let Err(err) = run(&args, as_json) else {
        return ExitCode::SUCCESS;
    };
    if as_json {
        let code = err
            .downcast_ref::<Failure>()
            .map_or("inspection_failed", |e| e.code);
        if let Err(write_error) = emit(
            false,
            json!({"error":{"code":code,"message":format!("{err:#}")}}),
        ) {
            eprintln!("Cannot write JSON: {write_error}");
        }
    } else {
        eprintln!("Error: {err:#}");
    }
    ExitCode::FAILURE
}
