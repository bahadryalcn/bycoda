//! One authentication for a setup job's steps. The first ssh of a job becomes a private
//! ControlMaster on a socket only this job knows, and the job's later steps (probe,
//! bootstrap, pairing, upgrade) ride that connection, so their password or 2FA prompt
//! appears once. The tunnel the job hands over still signs in on its own. The socket never aliases a master
//! from the user's own ssh config: the path is chosen here and the command line wins.

use super::SshTarget;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

/// How long an idle master (no session, no forward) stays up. A crash of the app therefore
/// leaves no connection behind for longer than this.
const PERSIST: &str = "ControlPersist=60";

pub struct Mux {
    /// `None` where ssh cannot multiplex (Windows OpenSSH has no ControlMaster).
    // shortcut: Windows keeps one login per step; upgrade when the Windows OpenSSH build
    // supports ControlMaster or the steps are combined into one remote script.
    enabled: bool,
    dir: PathBuf,
    /// The dialed addresses in the order they got a socket; the index names the socket.
    dials: Mutex<Vec<SshTarget>>,
}

impl Mux {
    pub fn new() -> Self {
        Self {
            enabled: !cfg!(windows),
            // Short on purpose: a unix socket path is limited to about 100 bytes.
            dir: std::env::temp_dir().join(format!(
                "by-{}",
                &uuid::Uuid::new_v4().simple().to_string()[..8]
            )),
            dials: Mutex::new(Vec::new()),
        }
    }

    /// The socket of `dial`, creating the private directory on first use. `None` when
    /// multiplexing is off or the directory cannot be made private.
    pub fn socket(&self, dial: &SshTarget) -> Option<PathBuf> {
        if !self.enabled {
            return None;
        }
        let mut dials = self.dials.lock().unwrap_or_else(|e| e.into_inner());
        let index = match dials.iter().position(|known| known == dial) {
            Some(index) => index,
            None => {
                create_private_dir(&self.dir).ok()?;
                dials.push(dial.clone());
                dials.len() - 1
            }
        };
        Some(self.dir.join(format!("s{index}")))
    }

    /// Ends the job's masters now and removes their private directory.
    pub fn close(&self) {
        let dials = self.dials.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for (index, dial) in dials.iter().enumerate() {
            let socket = self.dir.join(format!("s{index}"));
            control(&socket, dial, "exit");
        }
        // Only an empty directory goes: a master that did not answer keeps its socket.
        let _ = std::fs::remove_dir(&self.dir);
    }
}

/// The `-o` values that make a command share `socket`'s master, or run alone.
pub fn options(socket: Option<&Path>) -> Vec<String> {
    match socket {
        Some(socket) => vec![
            "ControlMaster=auto".into(),
            format!("ControlPath={}", socket.display()),
            PERSIST.into(),
        ],
        None => vec!["ControlMaster=no".into(), "ControlPath=none".into()],
    }
}

fn control(socket: &Path, dial: &SshTarget, operation: &str) -> bool {
    let mut command = Command::new("ssh");
    command.args(["-o", &format!("ControlPath={}", socket.display())]);
    if let Some(port) = dial.port {
        command.args(["-p", &port.to_string()]);
    }
    command
        .args(["-O", operation, "--", &dial.target])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::hide_window_console(&mut command);
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    // A control request talks to a local socket; a stuck one is not worth waiting for.
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        other => other,
    }
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(name: &str) -> SshTarget {
        SshTarget {
            target: name.into(),
            identity_file: None,
            port: None,
            remote_port: 3776,
            alternate: None,
            host_key_alias: None,
        }
    }

    #[test]
    fn a_shared_command_names_its_private_socket_and_a_lone_one_disables_sharing() {
        let socket = Path::new("/tmp/by-1/s0");
        let shared = options(Some(socket));
        assert!(shared.contains(&"ControlMaster=auto".to_string()));
        assert!(shared.contains(&"ControlPath=/tmp/by-1/s0".to_string()));
        assert_eq!(
            options(None),
            vec![
                "ControlMaster=no".to_string(),
                "ControlPath=none".to_string()
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn each_dialed_address_gets_its_own_stable_socket() {
        let mux = Mux::new();
        let a = mux.socket(&target("a.example")).unwrap();
        let b = mux.socket(&target("b.example")).unwrap();
        assert_ne!(a, b);
        assert_eq!(mux.socket(&target("a.example")).unwrap(), a);
        assert!(a.starts_with(std::env::temp_dir()));
        mux.close();
        assert!(!a.parent().unwrap().exists());
    }

    #[cfg(windows)]
    #[test]
    fn windows_never_shares_a_connection() {
        assert!(Mux::new().socket(&target("a.example")).is_none());
    }
}
