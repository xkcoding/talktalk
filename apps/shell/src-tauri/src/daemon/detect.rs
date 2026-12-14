use super::port::Result;
use serde::Serialize;
use std::{
    fs,
    io::{ErrorKind, Read},
    os::{
        fd::OwnedFd,
        unix::{fs::PermissionsExt, net::UnixStream},
    },
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Serialize, PartialEq)]
pub struct Candidate {
    pub directory: PathBuf,
    pub tools: Vec<&'static str>,
}

fn proposal(stdout: &[u8]) -> Result<Vec<Candidate>> {
    let text = std::str::from_utf8(stdout).map_err(|_| "invalid_path")?;
    let (_, suffix) = text
        .rsplit_once("\0talktalk-path\0")
        .ok_or("invalid_path")?;
    let (dirs, _) = suffix.split_once('\0').ok_or("invalid_path")?;
    let mut result: Vec<Candidate> = vec![];
    for dir in std::env::split_paths(dirs) {
        if !dir.is_absolute()
            || dir.components().any(|c| c == Component::ParentDir)
            || result.iter().any(|c| c.directory == dir)
        {
            continue;
        }
        let Ok(meta) = fs::metadata(&dir) else {
            continue;
        };
        if !meta.is_dir() || meta.permissions().mode() & 2 != 0 {
            continue;
        }
        let tools = ["git", "gh", "codex", "bun", "openspec"]
            .into_iter()
            .filter(|name| {
                fs::metadata(dir.join(name))
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            })
            .collect();
        result.push(Candidate {
            directory: dir,
            tools,
        });
    }
    if result.is_empty() {
        return Err("invalid_path".into());
    }
    Ok(result)
}

// Nonblocking capture avoids waiting forever for EOF from shell startup
// grandchildren. Only the delimited PATH is parsed or returned.
pub fn detect_path(shell: &Path, bound: Duration) -> Result<Vec<Candidate>> {
    if !shell.is_absolute() {
        return Err("invalid_shell".into());
    }
    let (mut read, write) = UnixStream::pair()?;
    read.set_nonblocking(true)?;
    let mut child = Command::new(shell)
        .args(["-l", "-c", r#"printf '\0talktalk-path\0%s\0' "$PATH""#])
        .stdin(Stdio::null())
        .stdout(Stdio::from(OwnedFd::from(write)))
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + bound;
    let mut out = Vec::new();
    let mut buf = [0; 4096];
    let result = loop {
        if Instant::now() >= deadline {
            break Err("detect_timeout".into());
        }
        let status = child.try_wait()?;
        match read.read(&mut buf) {
            Ok(n) if n > 0 => {
                if out.len() + n > 65536 {
                    break Err("invalid_path".into());
                }
                out.extend_from_slice(&buf[..n]);
                continue;
            }
            Err(e) if e.kind() != ErrorKind::WouldBlock => break Err(e.into()),
            _ => {}
        }
        if let Some(status) = status {
            break if status.success() {
                proposal(&out)
            } else {
                Err("detect_failed".into())
            };
        }
        thread::sleep(Duration::from_millis(5));
    };
    let _ = child.kill();
    let _ = child.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proposes_only_safe_directories_and_executables() -> Result<()> {
        let root = std::env::temp_dir().join(format!("detect-{}", std::process::id()));
        fs::create_dir(&root)?;
        let shell = root.join("shell");
        fs::write(root.join("git"), "")?;
        fs::set_permissions(root.join("git"), fs::Permissions::from_mode(0o700))?;
        fs::write(root.join("gh"), "")?;
        let script = |body: &str| -> Result<()> {
            fs::write(&shell, format!("#!/bin/sh\n{body}\n"))?;
            Ok(fs::set_permissions(
                &shell,
                fs::Permissions::from_mode(0o700),
            )?)
        };
        script(
            r#"echo banner
PATH=".:/does-not-exist:/tmp:${0%/*}"
eval "$3""#,
        )?;
        let bound = Duration::from_secs(3);
        assert_eq!(
            detect_path(&shell, bound)?,
            [Candidate {
                directory: root.clone(),
                tools: vec!["git"]
            }]
        );
        script("echo junk")?;
        assert_eq!(detect_path(&shell, bound), Err("invalid_path".into()));
        script("exit 1")?;
        assert_eq!(detect_path(&shell, bound), Err("detect_failed".into()));
        script("exec /bin/sleep 30")?;
        assert_eq!(
            detect_path(&shell, Duration::from_millis(100)),
            Err("detect_timeout".into())
        );
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
