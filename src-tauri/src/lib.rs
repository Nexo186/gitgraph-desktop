use serde::Serialize;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

fn git(repo: &str, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .map_err(|e| format!("failed to run git: {e} (is git on PATH?)"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("git {} failed", args.join(" "))
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Resolve `path` to a repo toplevel, or error if it is not inside a repo.
#[tauri::command]
fn open_repo(path: String) -> Result<RepoInfo, String> {
    let top = git(path.trim(), &["rev-parse", "--show-toplevel"])?
        .trim()
        .to_string();
    let branch = git(&top, &["branch", "--show-current"])
        .unwrap_or_default()
        .trim()
        .to_string();
    let head = git(&top, &["rev-parse", "--short", "HEAD"])
        .unwrap_or_default()
        .trim()
        .to_string();
    let remotes = git(&top, &["remote"])
        .unwrap_or_default()
        .lines()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(RepoInfo {
        path: top,
        branch: if branch.is_empty() { "(detached)".into() } else { branch },
        head,
        remotes,
    })
}

#[derive(Serialize)]
struct RepoInfo {
    path: String,
    branch: String,
    head: String,
    remotes: Vec<String>,
}

#[derive(Serialize)]
struct Commit {
    hash: String,
    short: String,
    parents: Vec<String>,
    author: String,
    date: String,
    subject: String,
    refs: String,
}

#[tauri::command]
fn commit_graph(repo: String, limit: Option<u32>) -> Result<Vec<Commit>, String> {
    let limit = limit.unwrap_or(200).to_string();
    // Unit-separator delimited so subjects containing spaces/commas survive.
    let fmt = "%H%x1f%P%x1f%an%x1f%ad%x1f%s%x1f%D%x1e";
    let out = git(
        &repo,
        &[
            "log",
            "--all",
            "--topo-order",
            &format!("--date=format:%Y-%m-%d %H:%M"),
            &format!("--pretty=format:{fmt}"),
            &format!("-n{limit}"),
        ],
    )?;
    let mut commits = Vec::new();
    for rec in out.split('\u{1e}') {
        let rec = rec.trim();
        if rec.is_empty() {
            continue;
        }
        let f: Vec<&str> = rec.split('\u{1f}').collect();
        if f.len() < 6 {
            continue;
        }
        commits.push(Commit {
            short: f[0][..f[0].len().min(7)].to_string(),
            hash: f[0].to_string(),
            parents: f[1].split_whitespace().map(|s| s.to_string()).collect(),
            author: f[2].to_string(),
            date: f[3].to_string(),
            subject: f[4].to_string(),
            refs: f[5].to_string(),
        });
    }
    Ok(commits)
}

#[derive(Serialize)]
struct StatusEntry {
    /// Porcelain XY code, e.g. " M", "M ", "??".
    code: String,
    staged: bool,
    unstaged: bool,
    untracked: bool,
    path: String,
    orig_path: Option<String>,
}

#[tauri::command]
fn status(repo: String) -> Result<Vec<StatusEntry>, String> {
    let out = git(&repo, &["status", "--porcelain=v1", "-z"])?;
    let mut tokens = out.split('\0').peekable();
    let mut entries = Vec::new();
    while let Some(tok) = tokens.next() {
        if tok.len() < 3 {
            continue;
        }
        let code = tok[..2].to_string();
        let path = tok[3..].to_string();
        let mut orig_path = None;
        if code.contains('R') || code.contains('C') {
            orig_path = tokens.next().map(|s| s.to_string());
        }
        let untracked = code == "??";
        entries.push(StatusEntry {
            staged: code.as_bytes()[0] != b' ' && !untracked,
            unstaged: code.as_bytes()[1] != b' ',
            untracked,
            code,
            path,
            orig_path,
        });
    }
    Ok(entries)
}

#[tauri::command]
fn diff_file(repo: String, path: String, staged: bool) -> Result<String, String> {
    if staged {
        git(&repo, &["diff", "--cached", "--no-color", "--", &path])
    } else {
        // Untracked files produce no `git diff`; synthesize an all-additions diff.
        let tracked = git(&repo, &["ls-files", "--error-unmatch", "--", &path]).is_ok();
        if tracked {
            git(&repo, &["diff", "--no-color", "--", &path])
        } else {
            let full = Path::new(&repo).join(&path);
            let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
            if bytes.len() > 512 * 1024 {
                return Err("file too large for diff (512 KB limit)".into());
            }
            if bytes.contains(&0) {
                return Ok(format!("Binary file {path} differs\n"));
            }
            let text = String::from_utf8_lossy(&bytes);
            let n = text.lines().count();
            let mut s = format!(
                "diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{n} @@\n"
            );
            for line in text.lines() {
                s.push('+');
                s.push_str(line);
                s.push('\n');
            }
            Ok(s)
        }
    }
}

#[tauri::command]
fn stage_file(repo: String, path: String) -> Result<(), String> {
    git(&repo, &["add", "--", &path])?;
    Ok(())
}

#[tauri::command]
fn unstage_file(repo: String, path: String) -> Result<(), String> {
    git(&repo, &["restore", "--staged", "--", &path])?;
    Ok(())
}

#[tauri::command]
fn commit(repo: String, message: String) -> Result<String, String> {
    git(&repo, &["commit", "-m", message.trim()]).map(|s| s.trim().to_string())
}

/// Apply a single-hunk patch to the index (or reverse it with --reverse).
#[tauri::command]
fn apply_patch(repo: String, patch: String, reverse: bool) -> Result<(), String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(&repo).args(["apply", "--cached", "--whitespace=nowarn"]);
    if reverse {
        cmd.arg("--reverse");
    }
    cmd.arg("-").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(patch.as_bytes())
        .map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            open_repo,
            commit_graph,
            status,
            diff_file,
            stage_file,
            unstage_file,
            commit,
            apply_patch
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitGraph");
}
