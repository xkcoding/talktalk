use super::{
    install::owned,
    ops::{status, update},
    port::{LaunchctlPort, Result},
};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    cmp::Ordering,
    fs,
    io::{ErrorKind, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::Command,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Build {
    pub core_version: String,
    pub protocol_major: u32,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Decision {
    Current,
    ProtocolMismatch {
        code: &'static str,
    },
    Restarted {
        forced: bool,
    },
    Banner {
        code: &'static str,
        app: String,
        running: String,
        bundled: String,
        attempted: bool,
    },
}

pub fn bundled(path: &Path) -> Result<Build> {
    if !path.is_absolute() || path.canonicalize()? != path || !path.is_file() {
        return Err("repair_required".into());
    }
    let raw = Command::new(path).arg("--version").env_clear().output()?;
    if !raw.status.success() {
        return Err("version_failed".into());
    }
    serde_json::from_slice(&raw.stdout).map_err(|_| "invalid_version".into())
}

fn parse(s: &str) -> Result<Version> {
    Version::parse(s).map_err(|_| "invalid_version".into())
}

pub fn version_check(
    port: &mut impl LaunchctlPort,
    root: &Path,
    app: &str,
    running: &Build,
    disk: &Build,
) -> Result<Decision> {
    owned(port)?;
    let app = parse(app)?;
    let old = parse(&running.core_version)?;
    let new = parse(&disk.core_version)?;
    let banner = |code, attempted| Decision::Banner {
        code,
        app: app.to_string(),
        running: old.to_string(),
        bundled: new.to_string(),
        attempted,
    };
    if running.protocol_major != disk.protocol_major {
        return Ok(banner("protocol_mismatch", false));
    }
    match new.cmp_precedence(&old) {
        Ordering::Less => return Ok(banner("app_older", false)),
        Ordering::Equal if new == old => return Ok(Decision::Current),
        Ordering::Equal => return Ok(banner("different_build", false)),
        Ordering::Greater => {}
    }
    let s = status(port)?;
    if !s.plist_in_sync
        || !s.process.running
        || s.process.program_path.as_ref() != Some(&port.job().program)
    {
        return Ok(banner("repair_required", false));
    }
    // O_EXCL makes a second shell lose the race. Even a torn or empty
    // record is an attempt. Never forget older pairs when a later pair runs.
    let file = root.join(format!("restart-{app}_{old}.json"));
    let mut record = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(file)
    {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            return Ok(banner("already_attempted", true));
        }
        Err(e) => return Err(e.into()),
    };
    writeln!(
        record,
        "{}",
        serde_json::json!({"appVersion":app.to_string(),"runningCoreVersion":running.core_version,"bundledCoreVersion":disk.core_version})
    )?;
    record.sync_all()?;
    fs::File::open(root)?.sync_all()?;
    match update(port, false) {
        Ok(report) => Ok(Decision::Restarted {
            forced: report.forced,
        }),
        Err(e) => Ok(banner(e.code, true)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::{
        install::install_or_repair,
        port::{Action, fake::Fake},
    };
    fn build(version: &str) -> Build {
        Build {
            core_version: version.into(),
            protocol_major: 1,
        }
    }
    #[test]
    fn inv_daemon_005_persists_across_sessions_and_failures() -> Result<()> {
        let root = std::env::temp_dir().join(format!("pair-{}", std::process::id()));
        fs::create_dir(&root)?;
        let mut p = Fake::new();
        install_or_repair(&mut p)?;
        let old = build("0.9.0");
        let new = build("0.10.0");
        let check = |port: &mut Fake, app: &str| version_check(port, &root, app, &old, &new);
        p.fail_terminate = true;
        assert!(matches!(
            check(&mut p, "1.0.0")?,
            Decision::Banner {
                code: "launchctl_failed",
                attempted: true,
                ..
            }
        ));
        p.fail_terminate = false;
        for n in 1..=10 {
            let app = format!("1.0.{n}");
            assert_eq!(check(&mut p, &app)?, Decision::Restarted { forced: false });
            assert!(matches!(
                check(&mut p, &app)?,
                Decision::Banner {
                    code: "already_attempted",
                    ..
                }
            ));
        }
        assert!(matches!(
            check(&mut p, "1.0.0")?,
            Decision::Banner {
                code: "already_attempted",
                ..
            }
        ));
        let count = p
            .actions
            .iter()
            .filter(|a| **a == Action::Kickstart)
            .count();
        assert_eq!(count, 10);
        println!("automatic_updates_per_pair={}", count / 10);
        fs::remove_dir_all(root)?;
        Ok(())
    }
    #[test]
    fn inv_daemon_005_newer_core_protocol_or_foreign_program_cannot_trigger_update() -> Result<()> {
        let mut p = Fake::new();
        install_or_repair(&mut p)?;
        p.actions.clear();
        let root = Path::new("/unused");
        let old = build("0.2.0");
        let mut new = build("0.3.0");
        assert!(matches!(
            version_check(&mut p, root, "0.2.0", &new, &old)?,
            Decision::Banner {
                code: "app_older",
                ..
            }
        ));
        new.protocol_major = 2;
        assert!(matches!(
            version_check(&mut p, root, "0.3.0", &old, &new)?,
            Decision::Banner {
                code: "protocol_mismatch",
                ..
            }
        ));
        new.protocol_major = 1;
        p.state.as_mut().ok_or("missing_job")?.program_path = Some("/foreign".into());
        assert!(matches!(
            version_check(&mut p, root, "0.3.0", &old, &new)?,
            Decision::Banner {
                code: "repair_required",
                ..
            }
        ));
        assert!(p.actions.is_empty());
        Ok(())
    }
}

#[test]
fn sibling_plist_does_not_consume_automatic_restart_without_acting() -> Result<()> {
    use crate::daemon::{
        install::install_or_repair,
        port::{Action, fake::Fake},
    };
    let root = std::env::temp_dir().join(format!("sibling-pair-{}", std::process::id()));
    fs::create_dir(&root)?;
    let mut p = Fake::new();
    install_or_repair(&mut p)?;
    p.actions.clear();
    p.sibling = true;
    let build = |v: &str| Build {
        core_version: v.into(),
        protocol_major: 1,
    };
    let check =
        |port: &mut Fake| version_check(port, &root, "1.1.0", &build("1.0.0"), &build("1.1.0"));
    assert_eq!(check(&mut p)?, Decision::Restarted { forced: false });
    assert!(matches!(
        check(&mut p)?,
        Decision::Banner {
            code: "already_attempted",
            ..
        }
    ));
    assert_eq!(p.actions, [Action::Terminate, Action::Kickstart]);
    fs::remove_dir_all(root)?;
    Ok(())
}
