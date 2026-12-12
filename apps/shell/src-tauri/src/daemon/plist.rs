use std::path::{Path, PathBuf};

pub(super) const EXIT_TIMEOUT_SECS: u32 = 15;

#[derive(Clone, Debug)]
pub struct Job {
    pub label: String,
    pub program: PathBuf,
    pub logs: PathBuf,
    pub plist: PathBuf,
}

impl Job {
    pub fn new(bundle_id: &str, dev: bool, app: &Path, home: &Path) -> Self {
        let label = format!("{bundle_id}{}.core", if dev { ".dev" } else { "" });
        Self {
            program: app.join("Contents/MacOS/talktalk-core"),
            logs: home.join("Library/Logs/talktalk"),
            plist: home
                .join("Library/LaunchAgents")
                .join(format!("{label}.plist")),
            label,
        }
    }

    pub fn render(&self) -> Result<Vec<u8>, &'static str> {
        let label = xml(&self.label)?;
        let program = absolute(&self.program)?;
        let log = absolute(&self.logs.join("launchd.log"))?;
        Ok(format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{label}</string>
  <key>Program</key><string>{program}</string>
  <key>ProgramArguments</key><array><string>{program}</string><string>serve</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Standard</string>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>AbandonProcessGroup</key><true/>
  <key>ExitTimeOut</key><integer>{EXIT_TIMEOUT_SECS}</integer>
  <key>StandardOutPath</key><string>{log}</string>
  <key>StandardErrorPath</key><string>{log}</string>
</dict>
</plist>
"#).into_bytes())
    }
}
fn absolute(value: &Path) -> Result<String, &'static str> {
    if !value.is_absolute() {
        return Err("invalid_path");
    }
    xml(value.to_str().ok_or("invalid_path")?)
}
fn xml(text: &str) -> Result<String, &'static str> {
    if text.chars().any(char::is_control) {
        return Err("invalid_path");
    }
    Ok(text
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::io::Write;
    use std::process::{Command, Stdio};

    #[test]
    fn inv_daemon_001_inv_daemon_004_golden_contract() -> Result<(), Box<dyn std::error::Error>> {
        let job = Job::new(
            "dev.talktalk",
            true,
            Path::new("/Apps/A & B.app"),
            Path::new("/Users/test"),
        );
        let bytes = job.render()?;
        assert_eq!(bytes, job.render()?);
        let mut child = Command::new("/usr/bin/plutil")
            .args(["-convert", "json", "-o", "-", "--", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        child.stdin.take().ok_or("stdin")?.write_all(&bytes)?;
        let output = child.wait_with_output()?;
        assert!(output.status.success());
        let actual: Value = serde_json::from_slice(&output.stdout)?;
        let program = "/Apps/A & B.app/Contents/MacOS/talktalk-core";
        let log = "/Users/test/Library/Logs/talktalk/launchd.log";
        assert_eq!(
            actual,
            json!({
               "Label":"dev.talktalk.dev.core","Program":program,"ProgramArguments":[program,"serve"],
               "RunAtLoad":true,"KeepAlive":{"SuccessfulExit":false},"ProcessType":"Standard",
               "AbandonProcessGroup":true,"ExitTimeOut":15,"StandardOutPath":log,"StandardErrorPath":log
            })
        );
        assert!(actual.get("EnvironmentVariables").is_none());
        Ok(())
    }
}
