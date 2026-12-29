use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};

const STOP_WAIT: Duration = Duration::from_secs(60);
const MAX_CAPTURED_PIPE_BYTES: usize = 128 * 1024;
const PIPE_DRAIN_WAIT: Duration = Duration::from_secs(1);

fn runtime(base: &Path) -> Result<PathBuf, String> {
    let pointer = fs::read_to_string(base.join("runtime-path"))
        .map_err(|error| format!("Could not read the Host runtime pointer: {error}"))?;
    let path = PathBuf::from(pointer.trim_start_matches('\u{feff}').trim());
    if !path.is_absolute() || !path.join("host.mjs").is_file() {
        return Err("The installed Host runtime is incomplete.".into());
    }
    Ok(path)
}

fn packaged_node(runtime: &Path) -> PathBuf {
    runtime.join(if cfg!(windows) {
        "node.exe"
    } else {
        "bin/node"
    })
}

fn digest(path: &Path) -> std::io::Result<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    std::io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(digest.finalize().into())
}

fn serve_command(base: &Path, port: u16) -> Result<Command, String> {
    let runtime = runtime(base)?;
    let packaged = packaged_node(&runtime);
    let stable = base.join(if cfg!(windows) {
        "engine/node.exe"
    } else {
        "engine/node"
    });
    let node = if digest(&stable)
        .ok()
        .is_some_and(|hash| digest(&packaged).ok() == Some(hash))
    {
        stable
    } else {
        // App-mode rollback and packages predating the stable engine can still
        // run the Node binary that belongs to the selected Host runtime.
        packaged
    };
    let mut command = Command::new(node);
    command
        .arg(runtime.join("host.mjs"))
        .arg("serve")
        .arg("--data-dir")
        .arg(base)
        .arg("--port")
        .arg(port.to_string())
        .arg("--parent-pid")
        .arg(std::process::id().to_string());
    Ok(command)
}

struct OwnedTree {
    child: Child,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
}

impl OwnedTree {
    fn spawn(mut command: Command) -> std::io::Result<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::{io::AsRawHandle, process::CommandExt};
            use windows_sys::Win32::System::{
                JobObjects::AssignProcessToJobObject,
                Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
            };
            let job = crate::windows::create_job()?;
            command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
            let mut child = command.spawn()?;
            let result =
                if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) }
                    == 0
                {
                    Err(std::io::Error::last_os_error())
                } else {
                    crate::windows::resume_child(child.id())
                };
            if let Err(error) = result {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Ok(Self {
                child,
                job: Some(job),
            })
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
            Ok(Self {
                child: command.spawn()?,
            })
        }
    }

    fn terminate_and_reap(
        &mut self,
        reap_timeout: Duration,
        timeout_message: &str,
    ) -> Result<(), String> {
        #[cfg(windows)]
        let killed_tree = self.job.take().is_some();
        #[cfg(unix)]
        let killed_tree =
            unsafe { libc::kill(-(self.child.id() as libc::pid_t), libc::SIGKILL) == 0 };
        // The job/group is the primary tree boundary. The child handle is also
        // available if the OS reports that tree already gone.
        if !killed_tree
            && self
                .child
                .try_wait()
                .map_err(|error| error.to_string())?
                .is_none()
        {
            self.child.kill().map_err(|error| error.to_string())?;
        }
        let reap_deadline = Instant::now() + reap_timeout;
        while self
            .child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_none()
        {
            if Instant::now() >= reap_deadline {
                return Err(timeout_message.into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(())
    }
}

pub(super) struct OwnedHost {
    tree: OwnedTree,
    started: Instant,
}

impl OwnedHost {
    pub(super) fn spawn(base: &Path, port: u16) -> Result<Self, String> {
        Self::spawn_logged(serve_command(base, port)?, base)
            .map_err(|error| format!("Could not launch the app-owned Host: {error}"))
    }

    fn spawn_logged(mut command: Command, base: &Path) -> std::io::Result<Self> {
        let path = base.join("host.log");
        if fs::metadata(&path).is_ok_and(|meta| meta.len() > 10 * 1024 * 1024) {
            // ast-grep-ignore: rust-rename-without-fsync -- Rotate an existing append-only log.
            let _ = fs::rename(&path, base.join("host.log.old"));
        }
        let mut log = OpenOptions::new();
        log.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            log.mode(0o600);
        }
        let log = log.open(path)?;
        command
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log);
        Ok(Self {
            tree: OwnedTree::spawn(command)?,
            started: Instant::now(),
        })
    }

    pub(super) fn id(&self) -> u32 {
        self.tree.child.id()
    }

    pub(super) fn age(&self) -> Duration {
        self.started.elapsed()
    }

    pub(super) fn exit_status(&mut self) -> Result<Option<ExitStatus>, String> {
        self.tree
            .child
            .try_wait()
            .map_err(|error| format!("Could not inspect the owned Host: {error}"))
    }

    pub(super) fn drain(&mut self, base: &Path, if_idle: bool) -> Result<(), String> {
        self.drain_for(base, if_idle, STOP_WAIT)
    }

    fn drain_for(&mut self, base: &Path, if_idle: bool, timeout: Duration) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        let mut requested = false;
        while Instant::now() < deadline {
            if self.exit_status()?.is_some() {
                return Ok(());
            }
            if !requested {
                requested = request_stop(base, self.id(), if_idle)?;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        if if_idle && !requested {
            return Err("Could not confirm that the owned Host is idle.".into());
        }
        log::warn!("local Host exceeded its graceful shutdown deadline; stopping the owned tree");
        self.tree.terminate_and_reap(
            Duration::from_secs(2),
            "The app-owned Host did not exit after the tree stop.",
        )
    }
}

fn request_stop(base: &Path, pid: u32, if_idle: bool) -> Result<bool, String> {
    let Some(state) = fs::read_to_string(base.join("running.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
    else {
        return Ok(false);
    };
    if state["pid"].as_u64() != Some(u64::from(pid)) {
        return Ok(false);
    }
    let (Some(port), Some(secret)) = (
        state["port"]
            .as_u64()
            .and_then(|port| u16::try_from(port).ok())
            .filter(|port| *port != 0),
        state["secret"].as_str(),
    ) else {
        return Ok(false);
    };
    let body = if if_idle {
        r#"{"action":"stop","ifIdle":true}"#
    } else {
        r#"{"action":"stop"}"#
    };
    match ureq::post(&format!("http://127.0.0.1:{port}/lifecycle"))
        .timeout(Duration::from_secs(1))
        .set("Authorization", &format!("Bearer {secret}"))
        .set("Content-Type", "application/json")
        .send_string(body)
    {
        Ok(_) => Ok(true),
        Err(ureq::Error::Status(409, _)) => Err("The Host is still running work.".into()),
        Err(_) => Ok(false),
    }
}

pub(super) fn run_cli(base: &Path, args: &[&str], timeout: Duration) -> Result<String, String> {
    let runtime = runtime(base)?;
    let mut command = Command::new(packaged_node(&runtime));
    command
        .arg(runtime.join("host.mjs"))
        .args(args)
        .arg("--data-dir")
        .arg(base);
    run_command(command, timeout)
}

struct PipeState {
    kept: Vec<u8>,
    finished: bool,
}

struct FinishPipeOnDrop(Arc<(Mutex<PipeState>, Condvar)>);

impl Drop for FinishPipeOnDrop {
    fn drop(&mut self) {
        let mut guard = self.0 .0.lock().unwrap_or_else(|e| e.into_inner());
        guard.finished = true;
        self.0 .1.notify_all();
    }
}

struct PipeCollector {
    state: Arc<(Mutex<PipeState>, Condvar)>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl PipeCollector {
    fn spawn(mut pipe: Box<dyn Read + Send>) -> Self {
        let state = Arc::new((
            Mutex::new(PipeState {
                kept: Vec::new(),
                finished: false,
            }),
            Condvar::new(),
        ));
        let reader_state = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            let _finish = FinishPipeOnDrop(Arc::clone(&reader_state));
            let mut chunk = [0u8; 4096];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(read) => {
                        let mut guard = reader_state.0.lock().unwrap_or_else(|e| e.into_inner());
                        let remaining = MAX_CAPTURED_PIPE_BYTES.saturating_sub(guard.kept.len());
                        if remaining > 0 {
                            guard.kept.extend_from_slice(&chunk[..read.min(remaining)]);
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        Self {
            state,
            handle: Some(handle),
        }
    }

    fn collect_until(mut self, deadline: Instant) -> String {
        let (lock, ready) = &*self.state;
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        while !guard.finished {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let (next, wait_result) = ready
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
            guard = next;
            if wait_result.timed_out() {
                break;
            }
        }
        let finished = guard.finished;
        let text = String::from_utf8_lossy(&guard.kept).trim().to_owned();
        drop(guard);
        if finished {
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
        text
    }
}

pub(super) fn run_command(mut command: Command, timeout: Duration) -> Result<String, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut tree = OwnedTree::spawn(command)
        .map_err(|error| format!("Could not run the Host CLI: {error}"))?;
    let stdout = PipeCollector::spawn(Box::new(tree.child.stdout.take().expect("piped stdout")));
    let stderr = PipeCollector::spawn(Box::new(tree.child.stderr.take().expect("piped stderr")));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match tree.child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = tree.terminate_and_reap(
                    Duration::from_secs(2),
                    "The Host lifecycle command tree did not exit after timeout.",
                );
                let drain_deadline = Instant::now() + PIPE_DRAIN_WAIT;
                let _ = stdout.collect_until(drain_deadline);
                let _ = stderr.collect_until(drain_deadline);
                return Err("The Host lifecycle command did not finish.".into());
            }
            Err(error) => {
                let _ = tree.terminate_and_reap(
                    Duration::from_secs(2),
                    "The Host lifecycle command tree did not exit after a wait error.",
                );
                let drain_deadline = Instant::now() + PIPE_DRAIN_WAIT;
                let _ = stdout.collect_until(drain_deadline);
                let _ = stderr.collect_until(drain_deadline);
                return Err(format!(
                    "Could not wait for the Host lifecycle command: {error}"
                ));
            }
        }
    };
    let drain_deadline = Instant::now() + PIPE_DRAIN_WAIT;
    let out = stdout.collect_until(drain_deadline);
    let err = stderr.collect_until(drain_deadline);
    if status.success() {
        Ok(out)
    } else {
        Err(if err.is_empty() {
            format!("Host CLI failed with {status}.")
        } else {
            err
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process_exited(pid: u32) -> bool {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
            use windows_sys::Win32::System::Threading::{
                OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
            };
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            if handle.is_null() {
                return true;
            }
            let waited = unsafe { WaitForSingleObject(handle, 0) };
            unsafe { CloseHandle(handle) };
            waited == WAIT_OBJECT_0
        }
        #[cfg(unix)]
        {
            let result = unsafe { libc::kill(pid as libc::pid_t, 0) };
            result != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
        }
    }

    fn spawn_waiting_process() -> Child {
        let mut command;
        #[cfg(windows)]
        {
            command = Command::new("ping.exe");
            crate::hide_window_console(&mut command);
            command.args(["-n", "60", "127.0.0.1"]);
        }
        #[cfg(unix)]
        {
            command = Command::new("/bin/sh");
            command.args(["-c", "sleep 60"]);
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap()
    }

    #[test]
    fn unresponsive_child_gets_the_grace_period_before_the_owned_tree_is_killed() {
        let base = tempfile::tempdir().unwrap();
        let mut command;
        #[cfg(windows)]
        {
            command = Command::new("ping.exe");
            command.args(["-n", "30", "127.0.0.1"]);
        }
        #[cfg(unix)]
        {
            command = Command::new("/bin/sh");
            command.args(["-c", "sleep 30"]);
        }
        let mut child = OwnedHost::spawn_logged(command, base.path()).unwrap();
        let grace = Duration::from_millis(250);
        let start = Instant::now();
        child.drain_for(base.path(), false, grace).unwrap();
        assert!(start.elapsed() >= grace);
        assert!(child.exit_status().unwrap().is_some());
    }

    #[test]
    fn run_command_timeout_kills_descendant_without_affecting_unrelated_process() {
        const MODE_ENV: &str = "BYCODA_LIFECYCLE_TREE_TEST_MODE";
        const PID_FILE_ENV: &str = "BYCODA_LIFECYCLE_TREE_TEST_PIDS";
        if std::env::var(MODE_ENV).as_deref() == Ok("spawn-descendant") {
            let mut descendant = spawn_waiting_process();
            let pid_file = PathBuf::from(std::env::var_os(PID_FILE_ENV).unwrap());
            let tmp = pid_file.with_extension("tmp");
            fs::write(
                &tmp,
                format!("{}\n{}\n", std::process::id(), descendant.id()),
            )
            .unwrap();
            // ast-grep-ignore: rust-rename-without-fsync -- Test fixture PID file.
            fs::rename(&tmp, &pid_file).unwrap();
            let _ = descendant.wait();
            return;
        }

        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pids.txt");
        let mut unrelated = spawn_waiting_process();
        let mut helper = Command::new(std::env::current_exe().unwrap());
        helper
            .args([
                "--exact",
                "host_lifecycle::process::tests::run_command_timeout_kills_descendant_without_affecting_unrelated_process",
                "--nocapture",
            ])
            .env(MODE_ENV, "spawn-descendant")
            .env(PID_FILE_ENV, &pid_file);

        let result = run_command(helper, Duration::from_millis(1500));
        assert!(
            result
                .as_ref()
                .err()
                .is_some_and(|message| message.contains("did not finish")),
            "expected timeout error, got: {result:?}"
        );

        let recorded = fs::read_to_string(&pid_file)
            .expect("helper should have recorded child and descendant PIDs before timing out");
        let pids: Vec<u32> = recorded
            .lines()
            .filter_map(|line| line.trim().parse::<u32>().ok())
            .collect();
        assert_eq!(
            pids.len(),
            2,
            "expected child and descendant PIDs: {recorded:?}"
        );
        let (child_pid, descendant_pid) = (pids[0], pids[1]);

        let wait_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < wait_deadline
            && (!process_exited(child_pid) || !process_exited(descendant_pid))
        {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            process_exited(child_pid),
            "CLI child {child_pid} should have exited after timeout"
        );
        assert!(
            process_exited(descendant_pid),
            "waiting descendant {descendant_pid} should have exited after timeout"
        );
        assert!(
            unrelated.try_wait().unwrap().is_none(),
            "unrelated process must survive lifecycle command tree cleanup"
        );
        let _ = unrelated.kill();
        let _ = unrelated.wait();
    }

    #[test]
    fn run_command_bounds_pipe_drain_and_returns_partial_output_when_descendant_holds_pipe() {
        const MODE_ENV: &str = "BYCODA_LIFECYCLE_PIPE_HOLD_TEST_MODE";
        if std::env::var(MODE_ENV).as_deref() == Ok("hold-pipe-after-exit") {
            use std::io::Write;
            let mut command;
            #[cfg(windows)]
            {
                command = Command::new("ping.exe");
                crate::hide_window_console(&mut command);
                command.args(["-n", "6", "127.0.0.1"]);
            }
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                command = Command::new("/bin/sh");
                command.args(["-c", "sleep 6"]);
                command.process_group(0);
            }
            // Inherit stdout/stderr so the pipe stays open after this child intentionally exits;
            // the parent's Job Object / OS reaps the short-lived sleeper.
            #[allow(clippy::zombie_processes)]
            let _ = command
                .stdin(Stdio::null())
                .stdout(Stdio::inherit())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap();
            println!("partial stdout");
            let _ = std::io::stdout().flush();
            return;
        }

        let mut helper = Command::new(std::env::current_exe().unwrap());
        helper
            .args([
                "--exact",
                "host_lifecycle::process::tests::run_command_bounds_pipe_drain_and_returns_partial_output_when_descendant_holds_pipe",
                "--nocapture",
            ])
            .env(MODE_ENV, "hold-pipe-after-exit");

        let start = Instant::now();
        let result = run_command(helper, Duration::from_secs(5));
        let elapsed = start.elapsed();
        assert!(
            elapsed < Duration::from_secs(3),
            "run_command waited too long for an open pipe: {elapsed:?}"
        );
        let output = result.expect("expected partial stdout on normal exit");
        assert!(
            output.contains("partial stdout"),
            "expected partial stdout in {output:?}"
        );
    }

    #[test]
    fn pipe_collector_bounds_wait_and_returns_bytes_read_so_far() {
        struct StallingPipe {
            initial: Option<Vec<u8>>,
            release: Arc<(Mutex<bool>, Condvar)>,
        }

        impl Read for StallingPipe {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if let Some(bytes) = self.initial.take() {
                    let count = bytes.len().min(buf.len());
                    buf[..count].copy_from_slice(&bytes[..count]);
                    return Ok(count);
                }
                let (lock, cv) = &*self.release;
                let mut released = lock.lock().unwrap();
                while !*released {
                    released = cv.wait(released).unwrap();
                }
                Ok(0)
            }
        }

        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let collector = PipeCollector::spawn(Box::new(StallingPipe {
            initial: Some(b"  read before stall  \n".to_vec()),
            release: Arc::clone(&release),
        }));

        let start = Instant::now();
        let text = collector.collect_until(Instant::now() + Duration::from_millis(120));
        assert_eq!(text, "read before stall");
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "collect_until should return promptly at its deadline"
        );

        // Release the background reader so the test leaves no blocked thread behind.
        *release.0.lock().unwrap() = true;
        release.1.notify_all();
    }
}
