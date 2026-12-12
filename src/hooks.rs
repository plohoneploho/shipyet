use serde_json::{Value, json};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{env, fs};

const REMINDER: &str = "Before finishing product changes, use the ShipYet skill for one read-only release review. Follow project policy, keep a sufficient prepared version, and mention only actionable findings. This reminder grants no permission to edit versions or publish.";
const REVIEW: &str = "Use the ShipYet skill for one read-only release review of this task. Follow project policy, check the net changes and any prepared version. Report only actionable findings in the user's language. If already reviewed, reuse the result. Do not edit files, commit, tag, push, publish or deploy.";

// Hooks can run in untrusted projects. Do not run Git, read the transcript or
// interpolate any repository or event text into an instruction.
fn in_checkout(event: &Value) -> bool {
    let Some(cwd) = event["cwd"].as_str() else {
        return false;
    };
    let path = Path::new(cwd);
    path.is_absolute() && path.ancestors().any(|dir| dir.join(".git").exists())
}

fn state_dir(create: bool) -> Option<PathBuf> {
    // Keep an installation made with --home self-contained.
    let exe = env::current_exe().ok()?;
    let base = match exe.parent()?.parent() {
        Some(dir) if dir.ends_with(".shipyet") => dir.to_owned(),
        _ => env::home_dir()?.join(".shipyet"),
    };
    if !base.is_absolute() {
        return None;
    }
    let state = base.join("hook-state");
    for path in [&base, &state] {
        if create && !path.exists() {
            let _ = fs::create_dir(path);
        }
        if !fs::symlink_metadata(path).ok()?.is_dir() {
            return None;
        }
    }
    Some(state)
}

// An interrupt may skip Stop. Reclaim only old, empty markers in our own
// directory. Never use session IDs or project paths as filenames.
fn expire_markers(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".pending")) else {
            continue;
        };
        if id.len() == 16
            && id.bytes().all(|b| b.is_ascii_hexdigit())
            && let Ok(meta) = entry.metadata()
            && meta.is_file()
            && meta.len() == 0
            && let Ok(modified) = meta.modified()
            && modified
                .elapsed()
                .is_ok_and(|age| age > Duration::from_secs(7 * 86400))
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn handle(agent: &str, mode: &str, event: Value) -> Option<Value> {
    let (session, turn) = match agent {
        "codex" => ("session_id", "turn_id"),
        "claude-code" => ("session_id", "prompt_id"),
        "cursor" => ("conversation_id", "generation_id"),
        _ => return None,
    };
    let session = event[session].as_str().filter(|s| !s.is_empty())?;
    let turn = event[turn].as_str().filter(|s| !s.is_empty())?;
    let cursor = agent == "cursor";
    let edit = match (cursor, event["hook_event_name"].as_str()?) {
        (true, "postToolUse") | (false, "PostToolUse") => true,
        (true, "stop") | (false, "Stop") => false,
        _ => return None,
    };
    if !event["agent_id"].is_null() {
        return None;
    }
    if edit
        && (!matches!(
            event["tool_name"].as_str()?,
            "apply_patch"
                | "Edit"
                | "Write"
                | "MultiEdit"
                | "NotebookEdit"
                | "Delete"
                | "StrReplace"
        ) || event["tool_response"]["success"] == false
            || event["tool_response"]["is_error"] == true
            || !in_checkout(&event))
    {
        return None;
    }

    // An empty marker is claimed atomically by the first edit and consumed by
    // Stop. A cancelled turn's marker cannot activate a different turn.
    let mut hash = DefaultHasher::new();
    (agent, mode, session, turn).hash(&mut hash);
    let dir = state_dir(edit)?;
    let marker = dir.join(format!("{:016x}.pending", hash.finish()));
    if edit {
        fs::File::create_new(marker).ok()?;
        expire_markers(&dir);
        if mode == "remind" {
            return Some(if cursor {
                json!({"additional_context": REMINDER})
            } else {
                json!({"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":REMINDER}})
            });
        }
    } else {
        fs::remove_file(marker).ok()?;
        if mode == "review" {
            if cursor && event["status"] == "completed" && event["loop_count"] == 0 {
                return Some(json!({"followup_message":REVIEW}));
            }
            if !cursor && event["stop_hook_active"] == false {
                return Some(json!({"decision":"block", "reason":REVIEW}));
            }
        }
    }
    None
}

pub fn respond(agent: &str, mode: &str) -> Value {
    let mut data = Vec::new();
    const LIMIT: u64 = 8 * 1024 * 1024;
    let result = io::stdin()
        .take(LIMIT + 1)
        .read_to_end(&mut data)
        .ok()
        .filter(|&size| size <= LIMIT as usize)
        .and_then(|_| serde_json::from_slice(&data).ok())
        .and_then(|event| handle(agent, mode, event));
    result.unwrap_or_else(|| json!({}))
}
