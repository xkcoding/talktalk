use super::port::{Action, Error, LaunchctlPort, Result};

pub(crate) fn owned(port: &impl LaunchctlPort) -> Result<()> {
    if !matches!(
        port.job().label.as_str(),
        "dev.talktalk.shell.core" | "dev.talktalk.shell.dev.core"
    ) {
        return Err("label_not_owned".into());
    }
    Ok(())
}

pub(crate) fn bootout(port: &mut impl LaunchctlPort) -> Result<()> {
    port.act(Action::Bootout)?;
    for _ in 0..150 {
        if port.print()?.is_none() {
            return Ok(());
        }
        port.wait_tick();
    }
    match port.print()? {
        None => Ok(()),
        excerpt => Err(Error {
            code: "bootout_timeout",
            excerpt,
        }),
    }
}

/// The byte mismatch remains retryable if bootout fails. A cleanly stopped,
/// loaded service is left alone until the owner explicitly starts it.
pub fn install_or_repair(port: &mut impl LaunchctlPort) -> Result<()> {
    owned(port)?;
    let _guard = port.install_guard()?;
    port.prepare_logs()?;
    let bytes = port.job().render()?;
    let changed = port.installed()?.as_ref() != Some(&bytes);
    let loaded = port.print()?;
    let stale = loaded
        .as_ref()
        .is_some_and(|s| s.program_path.as_ref() != Some(&port.job().program));
    if loaded.is_some() && (changed || stale) {
        bootout(port)?;
    }
    if changed {
        port.replace(&bytes)?;
    }
    if changed || stale || loaded.is_none() {
        port.act(Action::Bootstrap)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::port::{Launchctl, fake::Fake};
    use std::fs;
    use std::os::unix::fs::MetadataExt;

    #[test]
    fn inv_daemon_001_fresh_loaded_and_unloaded() -> Result<()> {
        let mut p = Fake::new();
        install_or_repair(&mut p)?;
        assert_eq!(p.writes, 1);
        assert!(p.state.as_ref().is_some_and(|s| s.running));
        for _ in 0..20 {
            install_or_repair(&mut p)?;
        }
        assert_eq!(p.actions, [Action::Bootstrap]);
        p.state = None;
        install_or_repair(&mut p)?;
        assert_eq!(p.actions, [Action::Bootstrap, Action::Bootstrap]);
        assert_eq!(p.writes, 1);
        Ok(())
    }
    #[test]
    fn inv_daemon_001_move_and_bootout_timeout() -> Result<()> {
        let mut p = Fake::new();
        install_or_repair(&mut p)?;
        p.job.program = "/Elsewhere.app/Contents/MacOS/talktalk-core".into();
        p.stuck = true;
        let error = install_or_repair(&mut p).expect_err("timeout");
        assert_eq!(error.code, "bootout_timeout");
        assert!(error.excerpt.is_some());
        assert_eq!(p.actions, [Action::Bootstrap, Action::Bootout]);
        p.stuck = false;
        install_or_repair(&mut p)?;
        install_or_repair(&mut p)?;
        assert_eq!(p.bytes, Some(p.job.render()?));
        assert_eq!(p.writes, 2);
        assert_eq!(&p.actions[2..], [Action::Bootout, Action::Bootstrap]);
        Ok(())
    }
    #[test]
    fn sibling_label_prevents_install_or_repair() {
        for label in ["dev.talktalk.shell.dev.core", "dev.talktalk.shell.core"] {
            let mut p = Fake::new();
            p.job.label = label.into();
            p.sibling = true;
            assert_eq!(install_or_repair(&mut p), Err("sibling_installed".into()));
            assert_eq!(p.writes, 0);
            assert!(p.actions.is_empty());
        }
    }
    #[test]
    fn sibling_label_guard_checks_the_other_plist_under_lock() -> Result<()> {
        let home = std::env::temp_dir().join(format!("sibling-{}", std::process::id()));
        let job = |dev| super::super::plist::Job::new("dev.talktalk.shell", dev, &home, &home);
        let dev = Launchctl::new(job(true))?;
        let release = Launchctl::new(job(false))?;
        let guard = release.install_guard()?;
        assert!(dev.install_guard().is_err());
        assert!(dev.mutation_guard().is_err());
        fs::write(&release.job().plist, "release")?;
        drop(guard);
        assert_eq!(
            dev.install_guard().expect_err("conflict").code,
            "sibling_installed"
        );
        drop(dev.mutation_guard()?);
        fs::remove_dir_all(home)?;
        Ok(())
    }
    #[test]
    fn foreign_label_refused() {
        let mut p = Fake::new();
        p.job.label = "dev.talktalk.spike.s3.core".into();
        assert_eq!(install_or_repair(&mut p), Err("label_not_owned".into()));
        assert!(p.actions.is_empty());
        assert_eq!(p.writes, 0);
    }
    #[test]
    fn inv_daemon_001_atomic_replacement_preserves_open_reader() -> Result<()> {
        let home = std::env::temp_dir().join(format!("install-{}", std::process::id()));
        let job = super::super::plist::Job::new("dev.talktalk.shell", true, &home, &home);
        let mut p = Launchctl::new(job)?;
        p.replace(b"original")?;
        let old = fs::File::open(&p.job().plist)?;
        p.replace(b"complete")?;
        assert_ne!(old.metadata()?.ino(), fs::metadata(&p.job().plist)?.ino());
        assert_eq!(p.installed()?, Some(b"complete".to_vec()));
        fs::remove_dir_all(home)?;
        Ok(())
    }
}

#[test]
fn shell_repair_reloads_stale_program_only_after_consent() -> Result<()> {
    use super::port::fake::Fake;
    let mut p = Fake::new();
    install_or_repair(&mut p)?;
    p.actions.clear();
    p.state.as_mut().ok_or("missing_job")?.program_path = Some("/old/core".into());
    // The file was already repaired, but the loaded program is stale.
    assert_eq!(
        super::host::on_launch(&mut p, true),
        Err("repair_required".into())
    );
    assert!(p.actions.is_empty());
    p.stuck = true;
    assert_eq!(
        install_or_repair(&mut p).expect_err("timeout").code,
        "bootout_timeout"
    );
    assert_eq!(p.actions, [Action::Bootout]);
    p.stuck = false;
    p.actions.clear();
    install_or_repair(&mut p)?;
    assert_eq!(p.actions, [Action::Bootout, Action::Bootstrap]);
    assert_eq!(p.writes, 1);
    Ok(())
}
