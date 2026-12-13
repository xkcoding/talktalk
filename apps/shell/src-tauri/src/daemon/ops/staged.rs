use super::{Action, LaunchctlPort, Result, Updated, restart};
use crate::daemon::version::{Build, bundled};
use semver::Version;
use std::{fs, os::unix::fs::MetadataExt, path::Path, process::Command};

fn signature(path: &Path, requirement: Option<&str>) -> Result<()> {
    let mut cmd = Command::new("/usr/bin/codesign");
    cmd.env_clear()
        .args(["--verify", "--strict", "--all-architectures"]);
    if let Some(rule) = requirement {
        cmd.arg("-R").arg(rule);
    }
    if !cmd.arg(path).output()?.status.success() {
        return Err("invalid_signature".into());
    }
    Ok(())
}

pub(super) fn signed_builds(program: &Path, next: &Path) -> Result<(Build, Build)> {
    signature(program, None)?;
    let identity = Command::new("/usr/bin/codesign")
        .env_clear()
        .args(["-d", "-r-"])
        .arg(program)
        .output()?;
    let requirements = String::from_utf8(identity.stdout).map_err(|_| "invalid_signature")?;
    // Ad-hoc development signatures have only a per-build hash (ADR 0001).
    // For identity-signed builds also enforce the installed designated requirement.
    let rule = requirements
        .lines()
        .find_map(|s| s.trim_start_matches("# ").strip_prefix("designated => "))
        .filter(|s| !s.starts_with("cdhash "));
    if !identity.status.success()
        || (rule.is_none() && !requirements.contains("# designated => cdhash "))
    {
        return Err("invalid_signature".into());
    }
    signature(next, rule)?;
    Ok((bundled(program)?, bundled(next)?))
}

fn newer(old: &Build, new: &Build) -> Result<()> {
    let parse = |s: &str| Version::parse(s).map_err(|_| "invalid_version");
    if old.protocol_major != new.protocol_major {
        return Err("protocol_mismatch".into());
    }
    if !parse(&new.core_version)?
        .cmp_precedence(&parse(&old.core_version)?)
        .is_gt()
    {
        return Err("not_newer".into());
    }
    Ok(())
}

pub(super) fn verify(program: &Path, next: &Path) -> Result<()> {
    let (old, new) = signed_builds(program, next)?;
    newer(&old, &new)
}

pub(super) fn promote(
    port: &mut impl LaunchctlPort,
    running: bool,
    verify: fn(&Path, &Path) -> Result<()>,
) -> Result<Updated> {
    let program = port.job().program.clone();
    let next = program.with_extension("next");
    let backup = program.with_extension("rollback");
    let swap = program.with_extension("swap");
    let old = program.symlink_metadata()?;
    let staged = next.symlink_metadata()?;
    if !old.is_file()
        || !staged.is_file()
        || staged.nlink() != 1
        || staged.uid() != old.uid()
        || staged.mode() & 0o111 == 0
        || staged.mode() & 0o022 != 0
    {
        return Err("invalid_binary".into());
    }
    verify(&program, &next)?;
    // Non-clobbering links keep both original names recoverable through
    // the restart. A leftover backup requires inspection, never overwrite it.
    fs::hard_link(&program, &backup)?;
    if let Err(error) = fs::hard_link(&next, &swap) {
        fs::remove_file(&backup)?;
        return Err(error.into());
    }
    if !swap
        .symlink_metadata()
        .is_ok_and(|m| m.ino() == staged.ino() && m.dev() == staged.dev())
        || fs::rename(&swap, &program).is_err()
    {
        fs::remove_file(swap)?;
        fs::remove_file(backup)?;
        return Err("swap_failed".into());
    }
    let result = restart(port, running).and_then(|result| {
        // A successful kickstart dispatch does not prove the job came up.
        // Keep the old file until launchd reports a live bundled program.
        for _ in 0..150 {
            if let Some(s) = port.print()?
                && s.running
                && s.pid.is_some()
                && s.program_path.as_ref() == Some(&program)
            {
                return Ok(result);
            }
            port.wait_tick();
        }
        Err("restart_failed".into())
    });
    match result {
        Ok(result) => {
            fs::remove_file(backup)?;
            if next
                .symlink_metadata()
                .is_ok_and(|m| m.ino() == staged.ino() && m.dev() == staged.dev())
            {
                fs::remove_file(next)?;
            }
            Ok(result)
        }
        Err(error) => {
            fs::rename(backup, &program).map_err(|_| "rollback_failed")?;
            // A failed graceful signal can leave the old instance serving.
            // Only restart it if we observed that it actually stopped.
            if running && port.print()?.is_some_and(|p| !p.running && p.pid.is_none()) {
                port.act(Action::Kickstart)
                    .map_err(|_| "rollback_restart_failed")?;
            }
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn staged_signature_rejects_unsigned_candidate_with_signed_source() -> Result<()> {
        let current = std::env::current_exe()?;
        signature(&current, None)?;
        let unsigned = std::env::temp_dir().join(format!("unsigned-{}", std::process::id()));
        fs::write(&unsigned, b"not signed")?;
        let error = signed_builds(&current, &unsigned).expect_err("must reject before execution");
        fs::remove_file(unsigned)?;
        assert_eq!(error.code, "invalid_signature");
        Ok(())
    }

    #[test]
    fn staged_version_must_advance_without_changing_protocol() -> Result<()> {
        let build = |s: &str, major| Build {
            core_version: s.into(),
            protocol_major: major,
        };
        let old = build("1.1.0", 1);
        for invalid in ["1.1.0", "1.1.0+different", "0.9.0", "bad"] {
            assert!(newer(&old, &build(invalid, 1)).is_err());
        }
        assert_eq!(
            newer(&old, &build("1.2.0", 2)),
            Err("protocol_mismatch".into())
        );
        newer(&old, &build("1.2.0", 1))
    }
}
