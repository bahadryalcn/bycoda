//! `bycoda host-service NODE HOST.MJS serve ...`: the macOS login service runs
//! the Host as a child of this executable. macOS then assigns the Host's
//! privacy access to bycoda, as it does when the desktop app starts the Host.
use std::{
    ffi::{CString, OsString},
    os::unix::{
        ffi::OsStrExt,
        process::{CommandExt, ExitStatusExt},
    },
    path::{Component, Path},
    process::Command,
    sync::atomic::{AtomicI32, Ordering},
};

static CHILD: AtomicI32 = AtomicI32::new(0);
/// A stop signal that arrived before the child existed.
static PENDING: AtomicI32 = AtomicI32::new(0);

extern "C" fn forward(signal: libc::c_int) {
    let pid = CHILD.load(Ordering::Acquire);
    if pid > 0 {
        // SAFETY: kill is async-signal-safe; the PID is this process's unreaped child.
        unsafe { libc::kill(pid, signal) };
    } else {
        PENDING.store(signal, Ordering::Release);
    }
}

/// Only the installed Host may run with bycoda's privacy access.
fn is_installed_host(base: &Path, args: &[OsString]) -> bool {
    let [node, entry, command, ..] = args else {
        return false;
    };
    let entry = Path::new(entry);
    Path::new(node) == base.join("engine/node")
        && entry.starts_with(base.join("runtime"))
        && !entry.components().any(|part| part == Component::ParentDir)
        && entry.file_name().is_some_and(|name| name == "host.mjs")
        && command == "serve"
}

/// Waits for the child, passing on stop signals and its exit result. launchd
/// restarts the service only after an unsuccessful exit.
fn supervise(mut command: Command) -> std::io::Result<i32> {
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        // SAFETY: the handler only uses atomics and kill.
        unsafe { libc::signal(signal, forward as *const () as libc::sighandler_t) };
    }
    let mut child = command.spawn()?;
    CHILD.store(child.id() as i32, Ordering::Release);
    let pending = PENDING.swap(0, Ordering::AcqRel);
    if pending != 0 {
        forward(pending);
    }
    let status = child.wait();
    CHILD.store(0, Ordering::Release);
    let status = status?;
    Ok(status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(0)))
}

/// Tells `macos-launch.sh` where the app is, whatever folder the owner chose.
/// A disk image or a translocated download is read-only and disappears later,
/// so it never replaces a lasting record.
pub(crate) fn record_app(base: &Path, app: &Path) -> std::io::Result<()> {
    let path = CString::new(app.as_os_str().as_bytes())?;
    // SAFETY: statvfs is plain data that the call fills for a valid C string.
    let mut volume: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut volume) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    if volume.f_flag & libc::ST_RDONLY != 0 {
        return Ok(());
    }
    let file = base.join("app-path");
    let mut line = app.as_os_str().as_bytes().to_vec();
    line.push(b'\n');
    if std::fs::read(&file).is_ok_and(|saved| saved == line) {
        return Ok(());
    }
    crate::diagnostics::write_atomic(&file, &line)
}

pub fn maybe_run() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()? != "host-service" {
        return None;
    }
    let args: Vec<OsString> = args.collect();
    let Some(program) = args.first() else {
        eprintln!("Use: host-service NODE HOST.MJS serve [options]");
        return Some(64);
    };
    let mut command = Command::new(program);
    command.args(&args[1..]);
    let result =
        if crate::bundled_host::data_dir().is_some_and(|base| is_installed_host(&base, &args)) {
            supervise(command)
        } else {
            // Replacing this process also drops bycoda's identity, so any other
            // command keeps only the privacy access it has on its own.
            Err(command.exec())
        };
    Some(result.unwrap_or_else(|error| {
        eprintln!("Could not start bycoda Host: {error}");
        1
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_installed_host_runs_under_the_app_identity() {
        let base = Path::new("/Users/a/.bycoda-host");
        let allowed = |args: &[&str]| {
            is_installed_host(base, &args.iter().map(OsString::from).collect::<Vec<_>>())
        };
        let node = "/Users/a/.bycoda-host/engine/node";
        let entry = "/Users/a/.bycoda-host/runtime/1.0.0/host.mjs";
        assert!(allowed(&[node, entry, "serve", "--port", "3776"]));
        assert!(!allowed(&["/bin/sh", entry, "serve"]));
        assert!(!allowed(&[node, "/tmp/host.mjs", "serve"]));
        assert!(!allowed(&[
            node,
            "/Users/a/.bycoda-host/runtime/../../x/host.mjs",
            "serve"
        ]));
        assert!(!allowed(&[node, entry, "service"]));
        assert!(!allowed(&[node]));
    }

    #[test]
    fn records_the_app_folder_and_follows_a_move() {
        let home = tempfile::tempdir().unwrap();
        let base = home.path().join(".bycoda-host");
        for folder in ["My Tools", "Elsewhere"] {
            let app = home.path().join(folder).join("bycoda.app");
            std::fs::create_dir_all(&app).unwrap();
            record_app(&base, &app).unwrap();
            assert_eq!(
                std::fs::read_to_string(base.join("app-path")).unwrap(),
                format!("{}\n", app.display())
            );
        }
    }

    #[test]
    fn returns_the_child_result_and_forwards_a_stop_request() {
        let shell = |script: &str| {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            command
        };
        assert_eq!(supervise(shell("exit 0")).unwrap(), 0);
        assert_eq!(supervise(shell("exit 7")).unwrap(), 7);
        // The child asks its supervisor to stop, as launchd does on bootout.
        let stopped = supervise(shell(
            "trap 'exit 9' TERM; while :; do kill -TERM $PPID; sleep 0.05; done",
        ));
        assert_eq!(stopped.unwrap(), 9);
    }
}
