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

fn existing(path: &Path) -> Result<Option<fs::Metadata>> {
    match path.symlink_metadata() {
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn same(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    a.dev() == b.dev() && a.ino() == b.ino()
}

fn executable(meta: &fs::Metadata, uid: u32) -> bool {
    meta.is_file() && meta.uid() == uid && meta.mode() & 0o111 != 0 && meta.mode() & 0o022 == 0
}

// A separately staged release can supersede an interrupted transition.
// Keep unidentified older bytes under a non-clobbering name for inspection.
fn preserve(backup: &Path, previous: &fs::Metadata) -> Result<()> {
    for n in 0.. {
        let saved = backup.with_added_extension(if n == 0 {
            String::from("saved")
        } else {
            format!("saved.{n}")
        });
        match fs::hard_link(backup, &saved) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if existing(&saved)?.is_some_and(|m| same(&m, previous)) {
                    return Ok(());
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err("rollback_failed".into())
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
    if !old.is_file() || !executable(&staged, old.uid()) {
        return Err("invalid_binary".into());
    }
    let rollback = existing(&backup)?;
    if same(&old, &staged) {
        // A crash after rename leaves .next linked to the live path.
        // Revalidate the original transition before resuming the restart.
        let previous = rollback.as_ref().ok_or("invalid_binary")?;
        if staged.nlink() != 2
            || previous.nlink() != 1
            || !executable(previous, old.uid())
            || existing(&swap)?.is_some()
        {
            return Err("invalid_binary".into());
        }
        verify(&backup, &next)?;
    } else {
        if let Some(temp) = existing(&swap)? {
            if !same(&temp, &staged) || staged.nlink() != 2 {
                return Err("unsafe_swap".into());
            }
            fs::remove_file(&swap)?;
        } else if staged.nlink() != 1 {
            return Err("invalid_binary".into());
        }
        verify(&program, &next)?;
        if let Some(previous) = rollback {
            if !previous.is_file() || previous.uid() != old.uid() {
                return Err("unsafe_rollback".into());
            }
            if !same(&previous, &old) {
                preserve(&backup, &previous)?;
            }
            fs::remove_file(&backup)?;
        }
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
            if next
                .symlink_metadata()
                .is_ok_and(|m| m.ino() == staged.ino() && m.dev() == staged.dev())
            {
                fs::remove_file(next)?;
            }
            fs::remove_file(backup)?;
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

#[cfg(test)]
mod interrupted {
    use super::*;
    use crate::daemon::{install::install_or_repair, port::fake::Fake};
    use std::os::unix::fs::{PermissionsExt, symlink};

    fn fixture(tag: &str) -> Result<(Fake, std::path::PathBuf)> {
        let root = std::env::temp_dir().join(format!("interrupted-{tag}-{}", std::process::id()));
        fs::create_dir(&root)?;
        let mut p = Fake::new();
        p.job.program = root.join("talktalk-core");
        for (name, data) in [("talktalk-core", "old"), ("talktalk-core.next", "new")] {
            fs::write(root.join(name), data)?;
            fs::set_permissions(root.join(name), fs::Permissions::from_mode(0o700))?;
        }
        install_or_repair(&mut p)?;
        Ok((p, root))
    }

    fn check(old: &Path, new: &Path) -> Result<()> {
        assert_eq!(fs::read(old)?, b"old");
        assert_eq!(fs::read(new)?, b"new");
        Ok(())
    }

    #[test]
    fn interrupted_before_swap_can_retry() -> Result<()> {
        for tag in ["rollback", "swap"] {
            let (mut p, root) = fixture(tag)?;
            fs::hard_link(&p.job.program, root.join("talktalk-core.rollback"))?;
            if tag == "swap" {
                fs::hard_link(
                    root.join("talktalk-core.next"),
                    root.join("talktalk-core.swap"),
                )?;
            }
            promote(&mut p, true, check)?;
            assert_eq!(fs::read(&p.job.program)?, b"new");
            assert_eq!(fs::read_dir(&root)?.count(), 1);
            fs::remove_dir_all(root)?;
        }
        Ok(())
    }

    #[test]
    fn interrupted_after_swap_still_has_a_working_rollback() -> Result<()> {
        let (mut p, root) = fixture("promoted")?;
        fs::rename(&p.job.program, root.join("talktalk-core.rollback"))?;
        fs::hard_link(root.join("talktalk-core.next"), &p.job.program)?;
        p.fail_restart_once = true;
        assert_eq!(
            promote(&mut p, true, check).expect_err("restart").code,
            "launchctl_failed"
        );
        check(&p.job.program, &root.join("talktalk-core.next"))?;
        promote(&mut p, true, check)?;
        assert_eq!(fs::read(&p.job.program)?, b"new");
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn interrupted_unknown_backup_is_preserved_and_symlinks_refused() -> Result<()> {
        let (mut p, root) = fixture("unknown")?;
        let backup = root.join("talktalk-core.rollback");
        symlink(&p.job.program, &backup)?;
        assert!(promote(&mut p, true, check).is_err());
        assert!(backup.is_symlink());
        fs::remove_file(&backup)?;
        fs::write(&backup, b"previous")?;
        promote(&mut p, true, check)?;
        assert!(!backup.exists());
        assert_eq!(
            fs::read(root.join("talktalk-core.rollback.saved"))?,
            b"previous"
        );
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
