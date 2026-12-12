use super::*;
use crate::daemon::install::install_or_repair;
use crate::daemon::port::{fake::Fake, parse_print};
use std::path::PathBuf;

fn installed() -> Result<Fake> {
    let mut p = Fake::new();
    install_or_repair(&mut p)?;
    p.actions.clear();
    Ok(p)
}
#[test]
fn inv_daemon_001_inv_daemon_004_stop_start_and_update() -> Result<()> {
    let mut p = installed()?;
    for _ in 0..20 {
        stop(&mut p)?;
        start(&mut p)?;
        assert!(!update(&mut p, false)?.forced);
    }
    assert_eq!(p.writes, 1);
    println!("plist_writes={}", p.writes - 1);
    assert_eq!(p.actions, [Action::Terminate, Action::Kickstart].repeat(40));
    p.stuck = true;
    assert!(update(&mut p, false)?.forced);
    assert_eq!(p.actions.last(), Some(&Action::Force));
    Ok(())
}
#[test]
fn status_from_scrubbed_print() -> Result<()> {
    let mut p = installed()?;
    p.state = Some(parse_print(
        include_str!("../print.fixture"),
        "gui/501/dev.talktalk.dev.core",
    )?);
    let report = status(&p)?;
    assert!(report.installed && report.loaded && report.plist_in_sync);
    assert_eq!(
        report.process,
        Print {
            running: true,
            runs: 2,
            pid: Some(51236),
            last_exit_status: Some(0),
            program_path: Some(p.job.program)
        }
    );
    Ok(())
}

fn fake_core(count: usize) -> Result<(Fake, PathBuf)> {
    let root = std::env::temp_dir().join(format!("uninstall-{}-{count}", std::process::id()));
    fs::create_dir(&root)?;
    let mut p = Fake::new();
    p.job.program = root.join("talktalk-core");
    fs::write(
        root.join("active"),
        if count > 0 {
            "[\"lane_a\",\"lane_b\"]"
        } else {
            "[]"
        },
    )?;
    fs::write(
        &p.job.program,
        r#"#!/bin/sh
dir="$TALKTALK_CONTROL_DIR"
if [ "$2" = list ]; then /bin/cat "$dir/active"; exit; fi
echo "$@" >> "$dir/calls"
echo "{\"stopped\":$(/bin/cat "$dir/active"),\"incomplete\":[]}"
echo '[]' > "$dir/active"
"#,
    )?;
    fs::set_permissions(&p.job.program, fs::Permissions::from_mode(0o700))?;
    install_or_repair(&mut p)?;
    p.actions.clear();
    Ok((p, root))
}

#[test]
fn uninstall_two_or_zero_lanes_requires_exact_confirmation() -> Result<()> {
    for count in [2, 0] {
        let (mut p, root) = fake_core(count)?;
        let mut result = uninstall(&mut p, &root, None)?;
        if count > 0 {
            let Removal::Confirm { lanes } = result else {
                return Err("expected_prompt".into());
            };
            assert_eq!(lanes, ["lane_a", "lane_b"]);
            assert!(matches!(
                uninstall(&mut p, &root, Some(&[]))?,
                Removal::Confirm { .. }
            ));
            assert!(p.actions.is_empty() && p.bytes.is_some() && !root.join("calls").exists());
            result = uninstall(&mut p, &root, Some(&lanes))?;
        }
        let Removal::Removed { stopped, note } = result else {
            return Err("expected_removal".into());
        };
        assert_eq!(stopped.len(), count);
        assert!(note.contains("macOS"));
        assert_eq!(p.actions, [Action::Bootout]);
        assert!(p.bytes.is_none());
        uninstall(&mut p, &root, None)?;
        assert_eq!(fs::read_to_string(root.join("calls"))?, "lanes stop-all\n");
        fs::remove_dir_all(root)?;
    }
    Ok(())
}

#[test]
fn replaces_staged_binary_before_restart() -> Result<()> {
    let (mut p, root) = fake_core(1)?;
    let next = p.job.program.with_extension("next");
    fs::write(&next, "new")?;
    fs::set_permissions(&next, fs::Permissions::from_mode(0o700))?;
    update(&mut p, true)?;
    assert!(!next.exists());
    assert_eq!(fs::read_to_string(&p.job.program)?, "new");
    fs::remove_dir_all(root)?;
    Ok(())
}
