use super::LaunchShell;
use crate::terminal_profiles::ShellProfile;
use tauri::Manager;

/// Dedicated IPC prevents older native builds from ignoring one-shot arguments.
#[tauri::command]
pub async fn pty_spawn_command(
    app: tauri::AppHandle,
    window: tauri::Window,
    host: tauri::State<'_, super::PtyHost>,
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    profile: String,
    command: String,
    shell_kind: String,
) -> Result<(), String> {
    let _ = host;
    tauri::async_runtime::spawn_blocking(move || {
        super::pty_spawn(
            app.clone(),
            window,
            app.state(),
            id,
            cwd,
            cols,
            rows,
            Some(profile),
            Some(command),
            Some(shell_kind),
        )
    })
    .await
    .map_err(|err| err.to_string())?
}

/// PowerShell's `-Command` turns a failing program's exit code into 1. Added only to the process
/// argument, never to the shown or saved command, and the same as in `host/terminal-process.ts`.
/// It starts with a line break and `;` so a last-line comment, a trailing backtick or an unfinished
/// expression cannot join it. `$?` must be read first. A failing cmdlet after an earlier failing
/// program still shows that program's code.
const POWERSHELL_EXIT: &str = "\n; $bycodaOk = $?; if ($bycodaOk) { exit 0 }; $bycodaCode = Get-Variable LASTEXITCODE -ValueOnly -ErrorAction Ignore; if ($bycodaCode) { exit $bycodaCode }; exit 1";

/// Longer than the kill escalation on Unix plus the output drain.
const STOP_DEADLINE: std::time::Duration = std::time::Duration::from_secs(8);

/// Stops a command terminal and succeeds only once its process ended. Unlike `pty_kill`, the
/// terminal stays registered until then, so its last output and exit still reach the window and
/// a failed stop can be retried.
#[tauri::command]
pub async fn pty_stop_command(
    window: tauri::Window,
    host: tauri::State<'_, super::PtyHost>,
    id: String,
) -> Result<(), String> {
    let app = window.app_handle().clone();
    let owner = window.label().to_owned();
    let _ = host;
    tauri::async_runtime::spawn_blocking(move || stop_command(&app.state(), &owner, &id))
        .await
        .map_err(|err| err.to_string())?
}

fn stop_command(host: &super::PtyHost, owner: &str, id: &str) -> Result<(), String> {
    let (pid, process) = {
        let live = host.get_for_window(id, owner)?;
        #[cfg(windows)]
        let process = {
            // Opened before the kill, so a reused process id can never answer for this one.
            let process = StoppingProcess::open(live.pid)?;
            super::terminate(live.pid);
            process
        };
        #[cfg(unix)]
        let process = {
            let child = live.child.clone().ok_or("Terminal is not running")?;
            child.terminate();
            child
        };
        (live.pid, process)
    };
    // Leaving the registry means the output drain is over, but a close or a failed wait also
    // removes the terminal, so only the process itself proves that it ended.
    if ended_within(STOP_DEADLINE, || {
        process.has_ended() && !host.get(id).is_some_and(|live| live.pid == pid)
    }) {
        Ok(())
    } else {
        Err("Stopping the command was not confirmed. Check the terminal and try again.".into())
    }
}

fn ended_within(deadline: std::time::Duration, ended: impl Fn() -> bool) -> bool {
    let started = std::time::Instant::now();
    while !ended() {
        if started.elapsed() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    true
}

#[cfg(windows)]
struct StoppingProcess(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl StoppingProcess {
    fn open(pid: u32) -> Result<Self, String> {
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
        // SAFETY: the handle is checked before `OwnedHandle` takes and later closes it.
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                return Err(format!(
                    "The command could not be stopped: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(Self(std::os::windows::io::OwnedHandle::from_raw_handle(
                handle,
            )))
        }
    }

    fn has_ended(&self) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
        use windows_sys::Win32::System::Threading::WaitForSingleObject;
        // SAFETY: the owned handle stays open for this call, which does not wait.
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) == WAIT_OBJECT_0 }
    }
}

/// Bounded reader acknowledgement: child exit alone does not prove output drain.
pub(super) fn await_drain(one_shot: bool, drain: std::sync::mpsc::Receiver<bool>) -> Option<bool> {
    one_shot.then(|| {
        drain
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap_or(false)
    })
}

/// One-shot PTYs require an exact catalog profile, never a default-shell fallback.
pub(super) fn launch(
    profile_id: Option<&str>,
    command: Option<&str>,
    shell_kind: Option<&str>,
) -> Result<Option<LaunchShell>, String> {
    let Some(command) = command else {
        return if shell_kind.is_some() {
            Err("A command is required for a command terminal.".into())
        } else {
            Ok(None)
        };
    };
    let profile_id = profile_id.ok_or("An explicit command terminal profile is required.")?;
    let profile = crate::terminal_profiles::resolve(Some(profile_id))
        .filter(|profile| profile.id == profile_id)
        .ok_or("The command terminal profile is unavailable.")?;
    let args = command_args(&profile, command, shell_kind)?;
    Ok(Some((
        profile.path.clone(),
        args,
        crate::terminal_profiles::profile_env(&profile),
    )))
}

fn command_args(
    profile: &ShellProfile,
    command: &str,
    shell_kind: Option<&str>,
) -> Result<Vec<String>, String> {
    if command.trim().is_empty() || command.chars().count() > 10_000 || command.contains('\0') {
        return Err("Invalid terminal command.".into());
    }
    let args = match (shell_kind, profile.kind.as_str()) {
        (Some("powershell"), "pwsh" | "powershell") => vec![
            "-NoLogo".to_owned(),
            "-NoProfile".to_owned(),
            "-Command".to_owned(),
            format!("{command}{POWERSHELL_EXIT}"),
        ],
        (Some("posix"), "bash" | "zsh" | "sh") => vec!["-c".to_owned(), command.to_owned()],
        (Some("cmd"), "cmd") => {
            return Err("Command Prompt command terminals are not supported.".into())
        }
        _ => return Err("The terminal profile does not support this command language.".into()),
    };
    Ok(args)
}

#[cfg(test)]
#[path = "command_tests.rs"]
mod tests;
