use super::*;
pub struct Fake {
    pub job: Job,
    pub bytes: Option<Vec<u8>>,
    pub writes: u32,
    pub state: Option<Print>,
    pub actions: Vec<Action>,
    pub stuck: bool,
    pub elapsed_ms: std::cell::Cell<u32>,
    pub print_ms: u32,
    start: Instant,
    pub sibling: bool,
    pub busy: bool,
    pub fail_terminate: bool,
    pub fail_restart_once: bool,
}
impl Fake {
    pub fn new() -> Self {
        Self {
            job: Job::new(
                "dev.talktalk.shell",
                true,
                Path::new("/App.app"),
                Path::new("/home"),
            ),
            bytes: None,
            writes: 0,
            state: None,
            actions: vec![],
            stuck: false,
            elapsed_ms: std::cell::Cell::new(0),
            print_ms: 0,
            start: Instant::now(),
            sibling: false,
            busy: false,
            fail_terminate: false,
            fail_restart_once: false,
        }
    }
}
impl LaunchctlPort for Fake {
    fn job(&self) -> &Job {
        &self.job
    }
    fn print(&self) -> Result<Option<Print>> {
        self.elapsed_ms.set(self.elapsed_ms.get() + self.print_ms);
        Ok(self.state.clone())
    }
    fn act(&mut self, action: Action) -> Result<()> {
        self.actions.push(action);
        if self.fail_restart_once && matches!(action, Action::Kickstart | Action::Force) {
            self.fail_restart_once = false;
            return Err("launchctl_failed".into());
        }
        if self.fail_terminate && action == Action::Terminate {
            return Err("launchctl_failed".into());
        }
        match action {
            Action::Bootout if !self.stuck => self.state = None,
            Action::Terminate if !self.stuck => {
                if let Some(s) = &mut self.state {
                    s.running = false;
                    s.pid = None;
                    s.last_exit_status = Some(0);
                }
            }
            Action::Bootstrap | Action::Kickstart | Action::Force => {
                let runs = self.state.as_ref().map_or(1, |s| s.runs + 1);
                self.state = Some(Print {
                    running: true,
                    runs,
                    pid: Some(42),
                    program_path: Some(self.job.program.clone()),
                    last_exit_status: None,
                });
            }
            _ => {}
        }
        Ok(())
    }
    fn wait(&self, delay: Duration) {
        self.elapsed_ms
            .set(self.elapsed_ms.get() + delay.as_millis() as u32);
    }
    fn now(&self) -> Instant {
        self.start + Duration::from_millis(u64::from(self.elapsed_ms.get()))
    }
    fn print_until(&self, deadline: Instant) -> Result<Option<Print>> {
        if self.now() + Duration::from_millis(u64::from(self.print_ms)) > deadline {
            self.wait(deadline.saturating_duration_since(self.now()));
            return Err("print_timeout".into());
        }
        self.print()
    }
    fn mutation_guard(&self) -> Result<Option<fs::File>> {
        if self.busy {
            return Err("daemon_busy".into());
        }
        Ok(None)
    }
    fn install_guard(&self) -> Result<Option<fs::File>> {
        let guard = self.mutation_guard()?;
        if self.sibling {
            return Err("sibling_installed".into());
        }
        Ok(guard)
    }
    fn installed(&self) -> Result<Option<Vec<u8>>> {
        Ok(self.bytes.clone())
    }
    fn replace(&mut self, bytes: &[u8]) -> Result<()> {
        self.writes += 1;
        self.bytes = Some(bytes.to_vec());
        Ok(())
    }
    fn remove(&mut self) -> Result<()> {
        self.bytes = None;
        Ok(())
    }
}
