//! Process helpers shared by the desktop shell: blocking-task runner, child
//! process ownership and termination, GUI search path and login-shell
//! environment, provider CLI binary discovery and one-shot CLI execution for
//! MCP configuration, and provider account directories. Provider turns run on
//! the Host, never here.

use std::collections::HashMap;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::dirs_home;
use crate::fs::expand_home;
use crate::passwd_identity;

pub(crate) mod process_lifecycle;
use process_lifecycle::OwnedChild;

pub(crate) const DEFAULT_PROVIDER_ACCOUNT_ID: &str = "default";

/// How long a retired child's output readers may keep draining after exit.
const EXIT_DRAIN_GRACE: Duration = Duration::from_secs(1);

/// Runs blocking command work (network RPC, process spawn/wait, file hashing)
/// on Tauri's blocking pool. A
/// `#[tauri::command(async)]` sync fn runs on the tokio workers (one per core);
/// enough stalled ones would freeze every IPC command, stop and write included.
pub(crate) async fn run_blocking<T, F>(label: &'static str, work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("{label} task failed: {error}"))?
}

fn resolve_mcp_binary(provider: &str, binary_path: Option<&str>) -> Result<PathBuf, String> {
    if !matches!(provider, "claude" | "codex" | "cursor" | "opencode") {
        return Err("Unsupported MCP provider".into());
    }
    match binary_path {
        Some(path) => resolve_harness_binary_override(provider, path),
        None => resolve_harness_binary_default(provider)
            .ok_or_else(|| format!("{provider} CLI not found")),
    }
}

fn claude_mcp_command(
    args: Vec<String>,
    cwd: String,
    timeout: Duration,
    binary_path: Option<&str>,
) -> Result<String, String> {
    let binary = resolve_mcp_binary("claude", binary_path)?;
    mcp_command(binary, args, cwd, timeout)
}

fn mcp_command(
    binary: PathBuf,
    args: Vec<String>,
    cwd: String,
    timeout: Duration,
) -> Result<String, String> {
    let workdir = crate::session_folder::resolve_session_cwd(&cwd)?;
    if !workdir.is_dir() {
        return Err("Project directory does not exist".into());
    }
    let read =
        args == ["--version"] || args == ["mcp", "list"] || args == ["mcp", "list", "--json"];
    let output = if read {
        exec_output_read(&binary.to_string_lossy(), &args, Some(&cwd), timeout)?
    } else {
        exec_output(&binary.to_string_lossy(), &args, Some(&cwd), timeout)?
    };
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if output.status.success() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(format!("{} {}", stderr.trim(), stdout).trim().to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuthStatus {
    name: String,
    /// Codex's `auth_status`: `o_auth`, `bearer_token`, `not_logged_in` or `unsupported`.
    auth_status: String,
}

pub(crate) async fn codex_mcp_list_in_directory(
    cwd: String,
    binary_path: Option<String>,
) -> Result<Vec<McpAuthStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !expand_home(&cwd).is_dir() {
            return Err("Project directory does not exist".into());
        }
        let binary = resolve_mcp_binary("codex", binary_path.as_deref())?;
        let output = exec_output_read(
            &binary.to_string_lossy(),
            &["mcp".into(), "list".into(), "--json".into()],
            Some(&cwd),
            Duration::from_secs(30),
        )?;
        if !output.status.success() {
            return Err("Codex could not list MCP server status".into());
        }
        parse_codex_mcp_auth(&String::from_utf8_lossy(&output.stdout))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn parse_codex_mcp_auth(stdout: &str) -> Result<Vec<McpAuthStatus>, String> {
    let servers: Vec<serde_json::Value> = serde_json::from_str(stdout.trim())
        .map_err(|_| "Codex returned unreadable MCP status".to_string())?;
    Ok(servers
        .iter()
        .filter_map(|server| {
            Some(McpAuthStatus {
                name: server.get("name")?.as_str()?.to_owned(),
                auth_status: server
                    .get("auth_status")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            })
        })
        .collect())
}

pub(crate) fn add_mcp_via_cli(
    provider: &str,
    scope: &str,
    cwd: &str,
    name: &str,
    config: &serde_json::Value,
    binary_path: Option<&str>,
) -> Result<(), String> {
    let (binary, args) = mcp_add_args(provider, scope, name, config, binary_path)?;
    mcp_command(binary, args, cwd.to_owned(), Duration::from_secs(30))?;
    Ok(())
}

pub(crate) fn opencode_major_version(cwd: &str, binary_path: Option<&str>) -> Result<u32, String> {
    let binary = resolve_mcp_binary("opencode", binary_path)?;
    let version = mcp_command(
        binary,
        vec!["--version".into()],
        cwd.to_owned(),
        Duration::from_secs(10),
    )?;
    version
        .split_whitespace()
        .find_map(|part| {
            part.trim_start_matches('v')
                .split('.')
                .next()?
                .parse::<u32>()
                .ok()
        })
        .filter(|major| matches!(major, 1 | 2))
        .ok_or_else(|| format!("Unsupported OpenCode version: {version}"))
}

fn mcp_add_args(
    provider: &str,
    scope: &str,
    name: &str,
    config: &serde_json::Value,
    binary_path: Option<&str>,
) -> Result<(PathBuf, Vec<String>), String> {
    if provider == "claude" {
        if !matches!(scope, "local" | "project" | "user") {
            return Err("Invalid Claude MCP scope".into());
        }
        let binary = resolve_mcp_binary("claude", binary_path)?;
        let config = serde_json::to_string(config).map_err(|e| e.to_string())?;
        return Ok((
            binary,
            vec![
                "mcp".into(),
                "add-json".into(),
                name.into(),
                config,
                "--scope".into(),
                scope.into(),
            ],
        ));
    }
    if provider == "codex" && scope != "user" {
        return Err("Codex CLI adds user-scoped servers only".into());
    }
    let binary = match provider {
        "codex" => resolve_mcp_binary("codex", binary_path)?,
        _ => return Err("Unsupported MCP provider".into()),
    };
    let object = config
        .as_object()
        .ok_or("Server configuration must be an object")?;
    let remote = object.get("url").and_then(serde_json::Value::as_str);
    let allowed: &[&str] = if remote.is_some() {
        &["type", "url", "bearerTokenEnvVar"]
    } else {
        &["type", "command", "args", "env"]
    };
    if let Some(key) = object.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(format!(
            "{provider} add cannot preserve '{key}'; edit its config file instead"
        ));
    }
    let kind = object.get("type").and_then(serde_json::Value::as_str);
    if remote.is_some() && !matches!(kind, None | Some("http") | Some("remote")) {
        return Err(format!("{provider} CLI supports HTTP URLs only"));
    }
    if remote.is_none() && !matches!(kind, None | Some("stdio") | Some("local")) {
        return Err("Local server type must be stdio".into());
    }
    let mut args = vec!["mcp".into(), "add".into(), name.into()];
    if let Some(url) = remote {
        let parsed = url::Url::parse(url).map_err(|_| "Invalid server URL")?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err("MCP URL must use HTTP or HTTPS".into());
        }
        args.extend(["--url".into(), url.into()]);
        if let Some(var) = object
            .get("bearerTokenEnvVar")
            .and_then(serde_json::Value::as_str)
        {
            args.extend(["--bearer-token-env-var".into(), var.into()]);
        }
    } else {
        args.extend(mcp_key_values(config, "env", "--env")?);
        let command = object
            .get("command")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or("Local server needs a command")?;
        let parameters = object
            .get("args")
            .map(|value| value.as_array().ok_or("args must be an array"))
            .transpose()?;
        args.push("--".into());
        args.push(command.into());
        for parameter in parameters.into_iter().flatten() {
            args.push(
                parameter
                    .as_str()
                    .ok_or("args must contain strings")?
                    .into(),
            );
        }
    }
    Ok((binary, args))
}

fn mcp_key_values(
    config: &serde_json::Value,
    field: &str,
    flag: &str,
) -> Result<Vec<String>, String> {
    let Some(value) = config.get(field) else {
        return Ok(Vec::new());
    };
    let values = value
        .as_object()
        .ok_or_else(|| format!("{field} must be an object"))?;
    let mut args = Vec::new();
    for (key, value) in values {
        let value = value
            .as_str()
            .ok_or_else(|| format!("{field} values must be strings"))?;
        args.extend([flag.to_owned(), format!("{key}={value}")]);
    }
    Ok(args)
}

pub(crate) async fn claude_mcp_remove_in_directory(
    cwd: String,
    name: String,
    scope: String,
    binary_path: Option<String>,
) -> Result<(), String> {
    if !valid_mcp_name(&name) {
        return Err("Invalid MCP server name".into());
    }
    if !matches!(scope.as_str(), "local" | "project" | "user") {
        return Err("Invalid MCP scope".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        claude_mcp_command(
            vec!["mcp".into(), "remove".into(), name, "--scope".into(), scope],
            cwd,
            Duration::from_secs(30),
            binary_path.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(())
}

fn valid_mcp_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Resolves a provider account folder without creating it.
/// `Ok(None)` is the default profile, `Ok(Some(None))` a profile whose folder
/// is gone (callers must report "no data", never fall back to the default).
pub(crate) fn provider_account_dir_existing(
    app: &AppHandle,
    provider: &str,
    account_id: Option<&str>,
) -> Result<Option<Option<PathBuf>>, String> {
    let Some(account_id) = account_id.filter(|id| *id != DEFAULT_PROVIDER_ACCOUNT_ID) else {
        return Ok(None);
    };
    let dir = provider_account_path(app, provider, account_id)?;
    Ok(Some(dir.is_dir().then_some(dir)))
}

pub(crate) fn provider_account_path(
    app: &AppHandle,
    provider: &str,
    account_id: &str,
) -> Result<PathBuf, String> {
    if !matches!(provider, "claude" | "codex" | "grok") {
        return Err("Provider account profiles are not supported for this provider".into());
    }
    if account_id == DEFAULT_PROVIDER_ACCOUNT_ID {
        return Err("The default provider account cannot be removed".into());
    }
    if account_id.is_empty()
        || account_id.len() > 80
        || !account_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Invalid provider account id".into());
    }
    if let Some(path) = crate::provider_terminal_profiles::resolve(app, provider, account_id)? {
        return Ok(path);
    }
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("provider-accounts")
        .join(provider)
        .join(account_id))
}

pub(crate) fn exec_output(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    exec_output_with_env(command, args, cwd, timeout, &[])
}

pub(crate) fn exec_output_with_env(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    timeout: Duration,
    env: &[(&str, &str)],
) -> Result<std::process::Output, String> {
    exec_command_output(
        configured_exec_command(command, args, cwd, env)?,
        command,
        timeout,
    )
}

fn exec_output_read(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    exec_command_output(
        configured_exec_command(command, args, cwd, &[])?,
        command,
        timeout,
    )
}

fn exec_capture_read(command: &str, args: &[String], cwd: Option<&str>) -> Result<String, String> {
    let output = exec_output_read(command, args, cwd, Duration::from_secs(15))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() || !stdout.trim().is_empty() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(stderr.trim().to_string())
}

fn configured_exec_command(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    env: &[(&str, &str)],
) -> Result<Command, String> {
    let mut cmd = Command::new(command);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    prepare_child(&mut cmd, command);
    cmd.envs(env.iter().copied());
    if let Some(dir) = cwd {
        let workdir = crate::session_folder::resolve_session_cwd(dir)?;
        if workdir.is_dir() {
            cmd.current_dir(workdir);
        }
    }

    Ok(cmd)
}

struct OutputWait {
    receiver: mpsc::Receiver<std::io::Result<std::process::Output>>,
    owner: Arc<process_lifecycle::ProcessOwner>,
    worker: Mutex<Option<thread::JoinHandle<()>>>,
}
impl OutputWait {
    fn recv_timeout(
        &self,
        timeout: Duration,
    ) -> Result<std::io::Result<std::process::Output>, mpsc::RecvTimeoutError> {
        self.receiver.recv_timeout(timeout)
    }
    /// A deadline is a stop request, never an unbounded join: a descendant that left the
    /// child's process group (`setsid`) keeps a pipe open out of reach of the stop signals.
    /// Past `OUTPUT_DRAIN_DEADLINE` the worker is left to reap the child once that pipe closes.
    fn stop_and_drain(&self) {
        let _ = self.owner.request_stop();
        let Some(worker) = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take() else {
            return;
        };
        let deadline = Instant::now() + OUTPUT_DRAIN_DEADLINE;
        while !worker.is_finished() {
            if Instant::now() >= deadline {
                log::warn!("A child's output stayed open after it was stopped; not waiting for it");
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let _ = worker.join();
    }
}

/// Covers the stop's SIGTERM and the SIGKILL that follows it 2 s later.
const OUTPUT_DRAIN_DEADLINE: Duration = Duration::from_secs(5);
impl Drop for OutputWait {
    fn drop(&mut self) {
        self.stop_and_drain();
    }
}

/// One-shot readers and waiters retain the same original OS owner as providers.
fn spawn_output_wait(cmd: &mut Command) -> Result<OutputWait, std::io::Error> {
    OwnedChild::spawn(cmd).map(output_wait)
}

fn output_wait<C: Into<OwnedChild>>(child: C) -> OutputWait {
    let mut child = child.into();
    drop(child.stdin.take());
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let owner = Arc::new(process_lifecycle::ProcessOwner::new(child));
    let capture = |reader: Option<Box<dyn Read + Send>>,
                   owner: &Arc<process_lifecycle::ProcessOwner>| {
        let pin = owner.pin().expect("new original output owner");
        thread::spawn(move || {
            let _pin = pin;
            let mut bytes = Vec::new();
            if let Some(mut reader) = reader {
                reader.read_to_end(&mut bytes)?;
            }
            Ok::<_, std::io::Error>(bytes)
        })
    };
    let stdout = capture(stdout.map(|v| Box::new(v) as Box<dyn Read + Send>), &owner);
    let stderr = capture(stderr.map(|v| Box::new(v) as Box<dyn Read + Send>), &owner);
    let (tx, receiver) = mpsc::channel();
    let waiting = owner.clone();
    let worker = thread::spawn(move || {
        waiting.activate();
        let status = waiting.wait();
        let stdout = stdout
            .join()
            .map_err(|_| std::io::Error::other("stdout reader panicked"))
            .and_then(|r| r);
        let stderr = stderr
            .join()
            .map_err(|_| std::io::Error::other("stderr reader panicked"))
            .and_then(|r| r);
        let result = status.and_then(|status| {
            Ok(std::process::Output {
                status,
                stdout: stdout?,
                stderr: stderr?,
            })
        });
        let _ = tx.send(result);
    });
    OutputWait {
        receiver,
        owner,
        worker: Mutex::new(Some(worker)),
    }
}

/// Data observation only: the output never certifies retirement. The process
/// owner reports an unverified retirement itself.
fn exec_command_output(
    cmd: Command,
    command: &str,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    exec_command_observed(cmd, command, timeout, |_| {})
}

fn exec_command_observed(
    mut cmd: Command,
    command: &str,
    timeout: Duration,
    observe: impl FnOnce(Arc<process_lifecycle::ProcessOwner>),
) -> Result<std::process::Output, String> {
    let rx = spawn_output_wait(&mut cmd).map_err(|e| format!("Failed to run {command}: {e}"))?;
    observe(rx.owner.clone());

    match rx.recv_timeout(timeout) {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(e)) => Err(format!("Failed to run {command}: {e}")),
        Err(_) => {
            rx.stop_and_drain();
            let mut error = format!("{command} timed out after {} seconds", timeout.as_secs());
            // Reap the terminated tree and retain diagnostics printed before it stalled.
            if let Ok(Ok(output)) = rx.recv_timeout(KILL_ESCALATE * 2) {
                for (label, bytes) in [("stdout", output.stdout), ("stderr", output.stderr)] {
                    let text = String::from_utf8_lossy(&bytes);
                    let tail: String = text
                        .chars()
                        .skip(text.chars().count().saturating_sub(2000))
                        .collect();
                    if !tail.trim().is_empty() {
                        error.push_str(&format!("\n{label}:\n{}", tail.trim()));
                    }
                }
            }
            Err(error)
        }
    }
}

/// What a `!command` from the composer printed, and how it ended.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellCommandOutput {
    pub output: String,
    /// None when the process was killed.
    pub exit_code: Option<i32>,
    pub timed_out: bool,
}

const SHELL_COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
/// Far above what the transcript keeps; only bounds the reply to the webview.
const SHELL_COMMAND_MAX_OUTPUT: usize = 512 * 1024;

/// Run a command line the user typed, in the user's shell, and return what it
/// printed. Unlike `harness_exec` this runs arbitrary input by design: the
/// composer's `!command` is the user's own terminal line.
/// `profile` is a terminal profile id (see `terminal_profiles`); without one,
/// or when that shell is gone, the default profile runs it.
#[tauri::command]
pub async fn run_shell_command(
    cwd: String,
    command: String,
    profile: Option<String>,
) -> Result<ShellCommandOutput, String> {
    if command.trim().is_empty() || command.contains('\0') {
        return Err("Enter a command to run".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_shell_command_sync(&cwd, &command, profile.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run_shell_command_sync(
    cwd: &str,
    command: &str,
    profile: Option<&str>,
) -> Result<ShellCommandOutput, String> {
    let shell = crate::terminal_profiles::resolve(profile)
        .ok_or_else(|| "No shell was found on this computer".to_string())?;
    let mut cmd = crate::terminal_profiles::command_for(&shell, command);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    prepare_gui_child(&mut cmd);
    let workdir = crate::session_folder::resolve_session_cwd(cwd)?;
    if !workdir.is_dir() {
        return Err(format!("{}: No such directory", workdir.display()));
    }
    cmd.current_dir(workdir);

    let rx = spawn_output_wait(&mut cmd).map_err(|e| format!("Failed to run the command: {e}"))?;
    let (result, timed_out) = match rx.recv_timeout(SHELL_COMMAND_TIMEOUT) {
        Ok(result) => (Some(result), false),
        Err(_) => {
            rx.stop_and_drain();
            // The killed process still hands back what it printed so far.
            (rx.recv_timeout(KILL_ESCALATE * 2).ok(), true)
        }
    };
    let output = match result {
        Some(Ok(output)) => output,
        Some(Err(e)) => return Err(format!("Failed to run the command: {e}")),
        None => {
            return Ok(ShellCommandOutput {
                output: String::new(),
                exit_code: None,
                timed_out,
            })
        }
    };
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&stderr);
    }
    if text.len() > SHELL_COMMAND_MAX_OUTPUT {
        // Keep the end, where a failing command says why.
        let mut start = text.len() - SHELL_COMMAND_MAX_OUTPUT;
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text = text[start..].to_string();
    }
    Ok(ShellCommandOutput {
        output: text,
        exit_code: if timed_out {
            None
        } else {
            output.status.code()
        },
        timed_out,
    })
}

#[cfg(test)]
mod shell_command_tests {
    use super::*;

    #[test]
    fn exec_timeout_retains_both_diagnostic_streams() {
        let mut cmd = if cfg!(windows) {
            let mut command = Command::new("cmd.exe");
            command.args([
                "/D",
                "/C",
                "echo checking & echo download-stalled 1>&2 & ping -n 30 127.0.0.1 >nul",
            ]);
            command
        } else {
            let mut command = Command::new("sh");
            command.args(["-c", "echo checking; echo download-stalled >&2; sleep 30"]);
            command
        };
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        isolate_child(&mut cmd);
        let started = Instant::now();
        let error = exec_command_output(cmd, "test updater", Duration::from_secs(1)).unwrap_err();
        assert!(error.contains("timed out after 1 seconds"), "{error}");
        assert!(error.contains("checking"), "{error}");
        assert!(error.contains("download-stalled"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn codex_mcp_auth_keeps_only_names_and_status() {
        let parsed = parse_codex_mcp_auth(
            r#"[{"name":"cloudflare","transport":{"env":{"TOKEN":"secret"}},"auth_status":"o_auth"},
                {"name":"arc","auth_status":"not_logged_in"},{"auth_status":"o_auth"}]"#,
        )
        .unwrap();
        let json = serde_json::to_string(&parsed).unwrap();
        assert_eq!(
            json,
            r#"[{"name":"cloudflare","authStatus":"o_auth"},{"name":"arc","authStatus":"not_logged_in"}]"#
        );
        assert!(parse_codex_mcp_auth("not json").is_err());
    }

    #[test]
    fn gui_path_deduplicates_login_and_inherited_directories_without_reordering() {
        let first = PathBuf::from("first-bin");
        let second = PathBuf::from("second-bin");
        let login = std::env::join_paths([&first, &second])
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let inherited = std::env::join_paths([&second, &first])
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let path = gui_search_path_from(Some(login), None, Some(inherited));
        let parts = std::env::split_paths(&path).collect::<Vec<_>>();
        assert_eq!(&parts[..2], &[first.clone(), second.clone()]);
        assert_eq!(parts.iter().filter(|part| **part == first).count(), 1);
        assert_eq!(parts.iter().filter(|part| **part == second).count(), 1);
    }

    fn cwd() -> String {
        std::env::temp_dir().to_string_lossy().into_owned()
    }

    #[test]
    fn returns_output_and_exit_code() {
        let ran = run_shell_command_sync(&cwd(), "echo hello", None).unwrap();
        assert_eq!(ran.output.trim(), "hello");
        assert_eq!(ran.exit_code, Some(0));
        assert!(!ran.timed_out);
    }

    #[test]
    fn reports_a_failing_exit_code() {
        let ran = run_shell_command_sync(&cwd(), "exit 3", None).unwrap();
        assert_eq!(ran.exit_code, Some(3));
    }

    #[test]
    fn rejects_a_missing_working_directory() {
        assert!(run_shell_command_sync("/no/such/bycoda/dir", "echo hi", None).is_err());
    }

    #[test]
    fn runs_bash_commands_in_git_bash_from_the_working_directory() {
        let Some(bash) = crate::terminal_profiles::resolve(Some("git-bash"))
            .filter(|profile| profile.id == "git-bash")
        else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("bycoda-git-bash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("marker.txt"), "x").unwrap();
        let ran = run_shell_command_sync(
            &dir.to_string_lossy(),
            "ls | grep marker && echo $((2 + 3))",
            Some(&bash.id),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(ran.exit_code, Some(0), "{}", ran.output);
        assert!(ran.output.contains("marker.txt"), "{}", ran.output);
        assert!(ran.output.contains('5'), "{}", ran.output);
    }
}

const KILL_ESCALATE: Duration = Duration::from_secs(2);
/// Quit and `Drop` cannot wait on a detached escalate thread — the process
/// exits first and isolated harness groups stay behind as PID-1 orphans.
#[cfg(not(windows))]
const KILL_ALL_GRACE: Duration = Duration::from_millis(300);
#[cfg(not(windows))]
const KILL_ALL_KILL_WAIT: Duration = Duration::from_millis(150);

/// An interactive shell has to source the user's whole rc file; nvm alone can
/// take a second.
#[cfg(not(windows))]
const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(5);

/// Its own process group, so one signal reaches the whole tree. Every
/// harness spawn goes through here, probes included.
fn isolate_child(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = cmd;
    }
}

/// Linux refuses to `execve` a file that any process holds open for writing,
/// and whether one does is not ours to decide: a sibling thread's spawn
/// inherits our write handles for the moment before it execs its own program.
/// So a binary written seconds ago — a CLI mid-upgrade, or a `--version` probe
/// of a path the user just pointed us at — can be briefly unrunnable rather
/// than wrong, and reporting it as invalid is the wrong answer.
#[cfg(unix)]
fn spawn_retrying_text_file_busy(cmd: &mut Command) -> std::io::Result<std::process::Child> {
    const ATTEMPTS: u32 = 4;
    for attempt in 1..ATTEMPTS {
        match cmd.spawn() {
            Err(e) if is_text_file_busy(&e) => thread::sleep(Duration::from_millis(20) * attempt),
            settled => return settled,
        }
    }
    cmd.spawn()
}

#[cfg(unix)]
fn is_text_file_busy(error: &std::io::Error) -> bool {
    error.raw_os_error() == Some(libc::ETXTBSY)
}

/// SIGTERM every tree, then SIGKILL whatever is still standing, before return.
pub(crate) fn terminate_all(pids: &[u32]) {
    let pids: Vec<u32> = pids.iter().copied().filter(|pid| *pid > 1).collect();
    #[cfg(windows)]
    taskkill_trees_until(&pids, Instant::now() + WINDOWS_KILL_DEADLINE);
    #[cfg(not(windows))]
    {
        if pids.is_empty() {
            return;
        }
        for pid in &pids {
            signal_tree(*pid, TreeSignal::Term);
        }
        wait_until_dead(&pids, Instant::now() + KILL_ALL_GRACE);
        let remaining: Vec<u32> = pids
            .iter()
            .copied()
            .filter(|pid| tree_alive(*pid))
            .collect();
        if remaining.is_empty() {
            return;
        }
        for pid in &remaining {
            signal_tree(*pid, TreeSignal::Kill);
        }
        wait_until_dead(&remaining, Instant::now() + KILL_ALL_KILL_WAIT);
    }
}

/// Upper bound on the Windows tree kill. Past it, the taskkill helpers are
/// abandoned so quit and window teardown never wait on a wedged process.
#[cfg(windows)]
const WINDOWS_KILL_DEADLINE: Duration = Duration::from_secs(3);

/// Starts `taskkill /T /F` for every pid at once, then waits for all of them
/// together. Waiting per pid cost ~0.2 s each, so 27 ConPTY shells stalled the
/// caller for seconds.
#[cfg(windows)]
fn taskkill_trees_until(pids: &[u32], deadline: Instant) {
    let children: Vec<std::process::Child> = pids
        .iter()
        .filter_map(|pid| {
            let mut cmd = Command::new("taskkill");
            crate::hide_window_console(&mut cmd);
            cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()
        })
        .collect();
    wait_children_until(children, deadline);
}

/// Polls all children together until each exits or `deadline` passes, then
/// kills and reaps the stragglers. Returns how many had to be killed.
#[cfg(any(windows, test))]
fn wait_children_until(mut children: Vec<std::process::Child>, deadline: Instant) -> usize {
    while !children.is_empty() {
        children.retain_mut(|child| matches!(child.try_wait(), Ok(None)));
        if children.is_empty() || Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let stragglers = children.len();
    for child in &mut children {
        let _ = child.kill();
        let _ = child.wait();
    }
    stragglers
}

#[cfg(test)]
mod wait_children_tests {
    use super::*;

    fn long_sleeper() -> std::process::Child {
        let mut cmd = if cfg!(windows) {
            let mut cmd = Command::new("ping");
            cmd.args(["-n", "60", "127.0.0.1"]);
            cmd
        } else {
            let mut cmd = Command::new("sleep");
            cmd.arg("60");
            cmd
        };
        cmd.stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleeper")
    }

    fn quick_exit() -> std::process::Child {
        let mut cmd = if cfg!(windows) {
            let mut cmd = Command::new("cmd");
            cmd.args(["/C", "exit 0"]);
            cmd
        } else {
            Command::new("true")
        };
        cmd.stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn quick exit")
    }

    #[test]
    fn wait_children_until_kills_every_straggler_at_the_deadline() {
        let children: Vec<_> = (0..4).map(|_| long_sleeper()).collect();
        let started = Instant::now();
        let killed = wait_children_until(children, started + Duration::from_millis(300));
        assert_eq!(killed, 4, "all four sleepers outlive the deadline");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "waiting must stop at the deadline, not on the children"
        );
    }

    #[test]
    fn wait_children_until_returns_once_children_exit() {
        let children: Vec<_> = (0..4).map(|_| quick_exit()).collect();
        let started = Instant::now();
        let killed = wait_children_until(children, started + Duration::from_secs(20));
        assert_eq!(killed, 0, "quick exits are reaped, not killed");
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}

/// The thread that owns each `Child` reaps it, so a killed leader stops
/// answering `kill(pid, 0)` within a poll or two. Reaping here instead would
/// race that thread for the exit status and free the pid while we still signal
/// it.
#[cfg(not(windows))]
fn wait_until_dead(pids: &[u32], until: Instant) {
    while Instant::now() < until {
        if pids.iter().all(|pid| !tree_alive(*pid)) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(not(windows))]
enum TreeSignal {
    Term,
    Kill,
}

#[cfg(not(windows))]
fn signal_tree(pid: u32, signal: TreeSignal) {
    #[cfg(unix)]
    {
        let sig = match signal {
            TreeSignal::Term => libc::SIGTERM,
            TreeSignal::Kill => libc::SIGKILL,
        };
        let ipid = pid as i32;
        unsafe {
            // Every child is isolated with process_group(0), so its pid is the
            // stable group id even after the leader exits. Signal the group
            // first; looking it up through a dead leader loses descendants
            // that ignored SIGTERM and prevents the SIGKILL escalation.
            libc::kill(-ipid, sig);
            libc::kill(ipid, sig);
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = signal;
        let _ = Command::new("kill").arg(pid.to_string()).status();
    }
}

#[cfg(not(windows))]
fn tree_alive(pid: u32) -> bool {
    #[cfg(target_os = "linux")]
    {
        proc_group_running(pid as i32)
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        let ipid = pid as i32;
        unsafe { libc::kill(ipid, 0) == 0 || libc::kill(-ipid, 0) == 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

/// Linux liveness from procfs. A zombie has exited and runs nothing, but
/// `kill(2)` still reports it, so an orphan that an init which never reaps
/// (common in containers) leaves behind would look like a live tree.
#[cfg(target_os = "linux")]
fn proc_group_running(pid: i32) -> bool {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return unsafe { libc::kill(pid, 0) == 0 || libc::kill(-pid, 0) == 0 };
    };
    entries.flatten().any(|entry| {
        let Some(member) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<i32>().ok())
        else {
            return false;
        };
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
            return false;
        };
        // Fields after the parenthesised command name: state, ppid, pgrp.
        let Some((_, rest)) = stat.rsplit_once(')') else {
            return false;
        };
        let mut fields = rest.split_whitespace();
        let state = fields.next().unwrap_or("Z");
        let group = fields.nth(1).and_then(|field| field.parse::<i32>().ok());
        !matches!(state, "Z" | "X") && (member == pid || group == Some(pid))
    })
}

fn resolve_cursor_agent() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Stable shims first. `command -v` often returns a versioned path
    // (`…/versions/<build>/cursor-agent`); macOS TCC then treats each
    // upgrade as a new binary.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/cursor-agent"));
        candidates.push(home.join(".local/bin/agent"));
        candidates.push(home.join(".cargo/bin/cursor-agent"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/cursor-agent"));
    candidates.push(PathBuf::from("/usr/local/bin/cursor-agent"));
    candidates.push(PathBuf::from("/usr/bin/cursor-agent"));
    candidates.push(PathBuf::from("/snap/bin/cursor-agent"));
    if let Some(from_shell) = which_via_login_shell("cursor-agent") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_cursor_agent)
}

fn resolve_harness_binary_default(provider: &str) -> Option<PathBuf> {
    match provider {
        "claude" => resolve_claude(),
        "codex" => resolve_codex(),
        "cursor" => resolve_cursor_agent(),
        "grok" => resolve_grok(),
        "opencode" => resolve_opencode(),
        "pi" => resolve_pi(),
        "omp" => resolve_omp(),
        "fx" => resolve_fx(),
        "hermes" => resolve_hermes(),
        "antigravity" => resolve_antigravity(),
        _ => None,
    }
}

const MAX_CONFIGURED_BINARY_VALIDATIONS: usize = 32;
type ConfiguredBinaryValidation = (String, PathBuf);
type ConfiguredBinaryValidationCache = HashMap<(String, String), ConfiguredBinaryValidation>;

static CONFIGURED_BINARY_VALIDATIONS: OnceLock<Mutex<ConfiguredBinaryValidationCache>> =
    OnceLock::new();

fn configured_binary_fingerprint(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!(
            "{}:{}:{}:{:?}",
            metadata.len(),
            metadata.dev(),
            metadata.ino(),
            metadata.modified().ok()
        ))
    }
    #[cfg(not(unix))]
    {
        Some(format!("{}:{:?}", metadata.len(), metadata.modified().ok()))
    }
}

fn resolve_harness_binary_override(provider: &str, binary_path: &str) -> Result<PathBuf, String> {
    let names: &[&str] = match provider {
        "claude" => &["claude"],
        "codex" => &["codex"],
        "cursor" => &["cursor-agent", "agent"],
        "grok" => &["grok"],
        "opencode" => &["opencode"],
        "pi" => &["pi", "pi-coding-agent"],
        "omp" => &["omp"],
        "fx" => &["fx"],
        "hermes" => &["hermes"],
        "antigravity" if cfg!(windows) => &["agy_acp_server", "agy"],
        "antigravity" => &["agy_acp_server.par", "agy"],
        _ => {
            return Err(format!(
                "Unsupported configured harness provider: {provider}"
            ))
        }
    };
    let path = resolve_configured_harness_binary(binary_path, provider, names)?;
    let fingerprint = configured_binary_fingerprint(&path);
    let key = (provider.to_string(), binary_path.to_string());
    let cache = CONFIGURED_BINARY_VALIDATIONS.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(fingerprint) = fingerprint.as_deref() {
        if let Ok(cache) = cache.lock() {
            if cache
                .get(&key)
                .is_some_and(|(cached, _)| Some(cached.as_str()) == Some(fingerprint))
            {
                return Ok(path);
            }
        }
    }
    validate_configured_harness_binary_identity(provider, &path, binary_path)?;
    validate_harness_binary_version(provider, &path)?;
    if let Some(fingerprint) = fingerprint {
        if let Ok(mut cache) = cache.lock() {
            if cache.len() >= MAX_CONFIGURED_BINARY_VALIDATIONS {
                if let Some(oldest) = cache.keys().next().cloned() {
                    cache.remove(&oldest);
                }
            }
            cache.insert(key, (fingerprint, path.clone()));
        }
    }
    Ok(path)
}

fn is_supported_harness_version(version: &str) -> bool {
    version.split_whitespace().any(|token| {
        let token = token
            .strip_prefix('v')
            .or_else(|| token.strip_prefix('V'))
            .unwrap_or(token);
        let (version, build) = match token.split_once('-') {
            Some((version, build)) => (version, Some(build)),
            None => (token, None),
        };
        let mut parts = version.split('.');
        let digits = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit());
        let valid = parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && parts.next().is_none();
        let valid_build = build.is_none_or(|build| {
            !build.is_empty()
                && build
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
        });
        valid && valid_build
    })
}

fn validate_harness_binary_version(provider: &str, path: &Path) -> Result<(), String> {
    if provider == "antigravity" {
        return Ok(());
    }
    let version = exec_capture_read(&path.to_string_lossy(), &["--version".to_string()], None)?;
    let lower = version.to_ascii_lowercase();
    let has_version = is_supported_harness_version(&version);
    let provider_marker = match provider {
        "claude" => lower.contains("claude"),
        "codex" => lower.contains("codex"),
        "hermes" => lower.contains("hermes"),
        _ => true,
    };
    if has_version && provider_marker {
        Ok(())
    } else {
        Err(format!(
            "Configured {provider} binary returned an invalid version."
        ))
    }
}

fn resolve_configured_harness_binary(
    binary_path: &str,
    provider: &str,
    names: &[&str],
) -> Result<PathBuf, String> {
    let binary_path = binary_path.trim();
    if binary_path.is_empty() {
        return Err(format!("Configured {provider} binary path is empty."));
    }
    if binary_path.contains('\0') {
        return Err(format!("Invalid configured {provider} binary path."));
    }
    if !Path::new(binary_path).is_absolute() {
        return Err(format!(
            "Configured {provider} binary path must be absolute."
        ));
    }
    let path = existing_binary(expand_home(binary_path))
        .ok_or_else(|| format!("Configured {provider} binary is not executable: {binary_path}"))?;
    if !names
        .iter()
        .any(|name| configured_binary_name_eq(&path, name))
    {
        return Err(format!(
            "Configured path is not a {provider} binary: {binary_path}"
        ));
    }
    Ok(path)
}

fn validate_configured_harness_binary_identity(
    provider: &str,
    path: &Path,
    binary_path: &str,
) -> Result<(), String> {
    let identity_valid = match provider {
        "cursor" => is_cursor_agent(path),
        "pi" => is_pi_coding_agent(path),
        "omp" => is_omp_agent(path),
        "fx" => is_fx_agent(path),
        "grok" => is_grok_agent(path),
        _ => true,
    };
    if identity_valid {
        Ok(())
    } else {
        Err(format!(
            "Configured path is not a valid {provider} binary: {binary_path}"
        ))
    }
}

fn resolve_codex() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    first_binary(codex_candidates(
        home.as_deref(),
        which_via_login_shell("codex"),
    ))
}

fn codex_candidates(home: Option<&Path>, from_shell: Option<PathBuf>) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // The user's login shell selects the active installation/version.
    if let Some(from_shell) = from_shell {
        candidates.push(from_shell);
    }

    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/codex"));
        candidates.push(home.join(".bun/bin/codex"));
        candidates.push(home.join(".npm-global/bin/codex"));
        candidates.push(home.join(".cargo/bin/codex"));
        candidates.push(home.join("n/bin/codex"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/codex"));
    candidates.push(PathBuf::from("/usr/local/bin/codex"));
    candidates.push(PathBuf::from("/usr/bin/codex"));
    candidates.push(PathBuf::from("/snap/bin/codex"));
    // Last resort: the Codex app bundles its own CLI, but never puts it on
    // PATH. It is pinned to the app release (often a prerelease), so a real
    // CLI install always wins.
    if let Some(home) = &home {
        candidates.push(home.join("Applications/Codex.app/Contents/Resources/codex"));
    }
    candidates.push(PathBuf::from(
        "/Applications/Codex.app/Contents/Resources/codex",
    ));

    candidates
}

#[cfg(test)]
#[path = "harness/codex_discovery_tests.rs"]
mod codex_discovery_tests;

fn resolve_opencode() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        candidates.push(home.join(".opencode/bin/opencode"));
        candidates.push(home.join(".local/bin/opencode"));
        candidates.push(home.join(".npm-global/bin/opencode"));
        candidates.push(home.join(".cargo/bin/opencode"));
        candidates.push(home.join("n/bin/opencode"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/opencode"));
    candidates.push(PathBuf::from("/usr/local/bin/opencode"));
    candidates.push(PathBuf::from("/usr/bin/opencode"));
    candidates.push(PathBuf::from("/snap/bin/opencode"));
    if let Some(from_shell) = which_via_login_shell("opencode") {
        candidates.push(from_shell);
    }

    first_binary(candidates)
}

/// Prefers whatever `claude` the user's own shell resolves.
///
/// The fixed paths below are a fallback for a GUI launch that never sees the
/// shell. Trying them first picks an install the user may have long since
/// replaced: an abandoned `~/.local/bin/claude` silently wins over the one on
/// their PATH, and the app then runs a different, older CLI than the terminal
/// does — with features the newer one has simply absent.
fn resolve_claude() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(from_shell) = which_via_login_shell("claude") {
        candidates.push(from_shell);
    }
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/claude"));
        candidates.push(home.join(".claude/local/claude"));
        candidates.push(home.join(".local/share/claude/claude"));
        candidates.push(home.join(".npm-global/bin/claude"));
        candidates.push(home.join(".cargo/bin/claude"));
        candidates.push(home.join("n/bin/claude"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/claude"));
    candidates.push(PathBuf::from("/usr/local/bin/claude"));
    candidates.push(PathBuf::from("/usr/bin/claude"));
    candidates.push(PathBuf::from("/snap/bin/claude"));

    first_binary(candidates)
}

fn resolve_pi() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        for name in ["pi-coding-agent", "pi"] {
            candidates.push(home.join(".local/bin").join(name));
            candidates.push(home.join(".npm-global/bin").join(name));
            candidates.push(home.join(".cargo/bin").join(name));
            candidates.push(home.join("n/bin").join(name));
        }
    }
    for name in ["pi-coding-agent", "pi"] {
        #[cfg(target_os = "macos")]
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(name));
        candidates.push(PathBuf::from("/usr/local/bin").join(name));
        candidates.push(PathBuf::from("/usr/bin").join(name));
        candidates.push(PathBuf::from("/snap/bin").join(name));
    }
    if let Some(from_shell) = which_via_login_shell("pi-coding-agent") {
        candidates.push(from_shell);
    }
    if let Some(from_shell) = which_via_login_shell("pi") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_pi_coding_agent)
}

fn resolve_omp() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Installer default first, then bun/brew, then anything on the login PATH.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/omp"));
        candidates.push(home.join(".bun/bin/omp"));
        candidates.push(home.join(".npm-global/bin/omp"));
        candidates.push(home.join(".cargo/bin/omp"));
        candidates.push(home.join("n/bin/omp"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/omp"));
    candidates.push(PathBuf::from("/usr/local/bin/omp"));
    candidates.push(PathBuf::from("/usr/bin/omp"));
    candidates.push(PathBuf::from("/snap/bin/omp"));
    if let Some(from_shell) = which_via_login_shell("omp") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_omp_agent)
}

/// omp ships as a ~126MB compiled binary, so the cheap string scan that
/// identifies the npm-installed Pi CLI finds nothing in its Mach-O header.
/// Identify it by name plus a `--help` probe instead.
fn is_omp_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if !binary_name_eq(path, "omp") {
        return false;
    }
    help_mentions_rpc_mode(path)
}

fn resolve_fx() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Installer default first so a Homebrew JSON-viewer `fx` does not win.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/fx"));
        candidates.push(home.join(".fx/bin/fx"));
        candidates.push(home.join(".npm-global/bin/fx"));
        candidates.push(home.join(".cargo/bin/fx"));
        candidates.push(home.join("n/bin/fx"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/fx"));
    candidates.push(PathBuf::from("/usr/local/bin/fx"));
    candidates.push(PathBuf::from("/usr/bin/fx"));
    candidates.push(PathBuf::from("/snap/bin/fx"));
    if let Some(from_shell) = which_via_login_shell("fx") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_fx_agent)
}

fn resolve_grok() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        candidates.push(home.join(".grok/bin/grok"));
        candidates.push(home.join(".local/bin/grok"));
        candidates.push(home.join(".npm-global/bin/grok"));
        candidates.push(home.join(".cargo/bin/grok"));
        candidates.push(home.join("n/bin/grok"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/grok"));
    candidates.push(PathBuf::from("/usr/local/bin/grok"));
    candidates.push(PathBuf::from("/usr/bin/grok"));
    candidates.push(PathBuf::from("/snap/bin/grok"));
    if let Some(from_shell) = which_via_login_shell("grok") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_grok_agent)
}

fn resolve_hermes() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        // Official per-user installer, then its underlying virtualenv in case
        // the launcher symlink has not been added to PATH yet.
        candidates.push(home.join(".local/bin/hermes"));
        candidates.push(home.join(".hermes/hermes-agent/venv/bin/hermes"));
        candidates.push(home.join(".hermes/hermes-agent/.venv/bin/hermes"));
        candidates.push(home.join(".npm-global/bin/hermes"));
        candidates.push(home.join(".cargo/bin/hermes"));
        candidates.push(home.join("n/bin/hermes"));
    }
    #[cfg(windows)]
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        // Native Windows installer launchers, then the underlying virtualenv.
        candidates.push(local_app_data.join("hermes/bin/hermes"));
        candidates.push(local_app_data.join("hermes/hermes-agent/venv/Scripts/hermes"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/hermes"));
    candidates.push(PathBuf::from("/usr/local/bin/hermes"));
    candidates.push(PathBuf::from("/usr/bin/hermes"));
    candidates.push(PathBuf::from("/snap/bin/hermes"));
    if let Some(from_shell) = which_via_login_shell("hermes") {
        candidates.push(from_shell);
    }

    first_binary(candidates)
}

/// Where the Windows installer puts `agy.exe`, then wherever PATH finds it.
fn agy_cli_candidates(local_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(dir) = local_app_data {
        candidates.push(dir.join("agy/bin/agy"));
    }
    if let Some(from_path) = which_via_login_shell("agy") {
        candidates.push(from_path);
    }
    candidates
}

fn resolve_antigravity() -> Option<PathBuf> {
    // The .par wrapper is a POSIX self-extracting archive. On Windows the
    // official ACP server (a separate download, extracted to
    // %LOCALAPPDATA%\agy-acp) is preferred when present, since it can ask for
    // approval; otherwise the agy CLI's headless stream-json mode is driven.
    if cfg!(windows) {
        let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let mut candidates = Vec::new();
        if let Some(dir) = local_app_data.as_deref() {
            candidates.push(dir.join("agy-acp/agy_acp_server"));
        }
        if let Some(from_path) = which_via_login_shell("agy_acp_server") {
            candidates.push(from_path);
        }
        candidates.extend(agy_cli_candidates(local_app_data.as_deref()));
        return first_binary(candidates);
    }
    let mut candidates = Vec::new();
    if let Some(home) = dirs_home().map(PathBuf::from) {
        // Prefer the wrapper: it sets the server's required resource directory.
        candidates.push(home.join(".local/bin/agy_acp_server.par"));
        candidates.push(home.join(".local/share/agy-acp/agy_acp_server.par"));
    }
    if let Some(from_shell) = which_via_login_shell("agy_acp_server.par") {
        candidates.push(from_shell);
    }
    if let Some(home) = dirs_home().map(PathBuf::from) {
        candidates.push(home.join(".local/bin/agy"));
    }
    if let Some(from_shell) = which_via_login_shell("agy") {
        candidates.push(from_shell);
    }
    first_binary(candidates)
}

fn is_pi_coding_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if binary_name_eq(path, "pi-coding-agent") {
        return true;
    }
    if !binary_name_eq(path, "pi") {
        return false;
    }
    file_mentions_pi_coding_agent(path) || help_mentions_rpc_mode(path)
}

fn file_mentions_pi_coding_agent(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut buf = vec![0u8; 64 * 1024];
    let Ok(n) = file.read(&mut buf) else {
        return false;
    };
    let text = String::from_utf8_lossy(&buf[..n]);
    text.contains("pi-coding-agent")
        || text.contains("@earendil-works/pi")
        || text.contains("@mariozechner/pi-coding-agent")
        || text.contains("PI_CODING_AGENT")
}

fn help_mentions_rpc_mode(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // npm-installed harnesses are `#!/usr/bin/env node` scripts, so this probe
    // fails outright without a PATH that has node on it.
    prepare_gui_child(&mut cmd);
    let Ok(rx) = spawn_output_wait(&mut cmd) else {
        return false;
    };
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(output)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .to_ascii_lowercase();
            text.contains("--mode") && text.contains("rpc")
        }
        _ => {
            rx.stop_and_drain();
            false
        }
    }
}

fn is_fx_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if !binary_name_eq(path, "fx") {
        return false;
    }
    file_mentions_fx_agent(path) || fx_help_mentions_acp(path)
}

fn is_grok_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if !binary_name_eq(path, "grok") {
        return false;
    }
    // Official installer: ~/.grok/bin/grok
    if path_has_component(path, ".grok") {
        return true;
    }
    file_mentions_grok_agent(path) || grok_help_mentions_agent(path)
}

/// The fx markers sit megabytes into the compiled binary, so a small head-read
/// never matched and every resolve fell through to spawning `fx --help`. Scan
/// the whole file in chunks instead, overlapping enough to catch a marker that
/// straddles a boundary.
fn file_mentions_fx_agent(path: &Path) -> bool {
    const MARKERS: [&str; 4] = ["vercel-labs/fx", "FX_MODEL", "createFxAgent", "fx acp"];
    const CHUNK: usize = 1024 * 1024;
    const OVERLAP: usize = 64;

    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut reader = BufReader::new(file);
    let mut buf = vec![0u8; CHUNK + OVERLAP];
    let mut carry = 0usize;
    loop {
        let Ok(n) = reader.read(&mut buf[carry..]) else {
            return false;
        };
        if n == 0 {
            return false;
        }
        let filled = carry + n;
        let text = String::from_utf8_lossy(&buf[..filled]);
        if MARKERS.iter().any(|marker| text.contains(marker)) {
            return true;
        }
        carry = filled.min(OVERLAP);
        buf.copy_within(filled - carry..filled, 0);
    }
}

fn fx_help_mentions_acp(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // npm-installed harnesses are `#!/usr/bin/env node` scripts, so this probe
    // fails outright without a PATH that has node on it.
    prepare_gui_child(&mut cmd);
    let Ok(rx) = spawn_output_wait(&mut cmd) else {
        return false;
    };
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(output)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .to_ascii_lowercase();
            text.contains("acp") && (text.contains("ask") || text.contains("gateway"))
        }
        _ => {
            rx.stop_and_drain();
            false
        }
    }
}

fn file_mentions_grok_agent(path: &Path) -> bool {
    const MARKERS: [&str; 4] = ["xai-grok", "Grok Build", "docs.x.ai/build", "grok agent"];
    const CHUNK: usize = 1024 * 1024;
    const OVERLAP: usize = 64;

    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut reader = BufReader::new(file);
    let mut buf = vec![0u8; CHUNK + OVERLAP];
    let mut carry = 0usize;
    loop {
        let Ok(n) = reader.read(&mut buf[carry..]) else {
            return false;
        };
        if n == 0 {
            return false;
        }
        let filled = carry + n;
        let text = String::from_utf8_lossy(&buf[..filled]);
        if MARKERS.iter().any(|marker| text.contains(marker)) {
            return true;
        }
        carry = filled.min(OVERLAP);
        buf.copy_within(filled - carry..filled, 0);
    }
}

fn grok_help_mentions_agent(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    prepare_gui_child(&mut cmd);
    let Ok(rx) = spawn_output_wait(&mut cmd) else {
        return false;
    };
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(output)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .to_ascii_lowercase();
            text.contains("grok build") || (text.contains("agent") && text.contains("stdio"))
        }
        _ => {
            rx.stop_and_drain();
            false
        }
    }
}

fn is_cursor_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if path_has_component(path, ".grok") {
        return false;
    }
    if binary_name_eq(path, "cursor-agent") {
        return true;
    }
    if binary_name_eq(path, "agent") {
        // One symlink hop. canonicalize() can walk into another .app
        // and trip macOS "data from other apps" TCC.
        if let Ok(target) = std::fs::read_link(path) {
            let resolved = if target.is_absolute() {
                target
            } else {
                path.parent().unwrap_or(path).join(target)
            };
            return path_has_component(&resolved, "cursor-agent")
                || resolved
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("cursor-agent");
        }
    }
    false
}

/// Look `name` up in the interactive login shell's PATH.
///
/// Reads the cached PATH rather than spawning a shell per lookup: six
/// resolvers each asking `command -v` meant six shell startups per probe.
fn which_via_login_shell(name: &str) -> Option<PathBuf> {
    which_in_path(&gui_search_path(), name)
}

fn which_in_path(path: &str, name: &str) -> Option<PathBuf> {
    std::env::split_paths(std::ffi::OsStr::new(path)).find_map(|dir| {
        if dir.as_os_str().is_empty() {
            return None;
        }
        existing_binary(dir.join(name))
    })
}

fn first_binary(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find_map(existing_binary)
}

fn first_binary_matching(
    candidates: Vec<PathBuf>,
    pred: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    candidates.into_iter().find_map(|path| {
        let path = existing_binary(path)?;
        pred(&path).then_some(path)
    })
}

fn existing_binary(path: PathBuf) -> Option<PathBuf> {
    #[cfg(windows)]
    if path.extension().is_none() {
        for ext in ["exe", "cmd", "bat", "com"] {
            let candidate = path.with_extension(ext);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    is_executable_file(&path).then_some(path)
}

#[cfg(all(test, windows))]
mod windows_launcher_tests {
    use super::*;

    #[test]
    fn npm_shell_shim_does_not_hide_windows_launcher() {
        let dir = std::env::temp_dir().join(format!("bycoda-launcher-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bare = dir.join("agent");
        let cmd = dir.join("agent.cmd");
        std::fs::write(&bare, b"#!/bin/sh\n").unwrap();
        std::fs::write(&cmd, b"@echo off\n").unwrap();
        assert_eq!(existing_binary(bare.clone()), Some(cmd.clone()));
        std::fs::remove_file(&cmd).unwrap();
        assert_eq!(existing_binary(bare.clone()), None);
        std::fs::remove_file(bare).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}

fn configured_binary_name_eq(path: &Path, expected: &str) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if cfg!(windows) {
        return binary_name_eq(path, expected);
    }
    name == expected
}

fn binary_name_eq(path: &Path, expected: &str) -> bool {
    path.file_stem()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            if cfg!(windows) {
                name.eq_ignore_ascii_case(expected)
            } else {
                name == expected
            }
        })
}

fn path_has_component(path: &Path, needle: &str) -> bool {
    path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name == needle)
    })
}

fn is_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ["exe", "cmd", "bat", "com"]
                        .iter()
                        .any(|allowed| ext.eq_ignore_ascii_case(allowed))
                })
    }
}

/// Resolve `name` the way a terminal would, then fall back to common install
/// dirs. Finder-launched apps inherit launchd's PATH (`/usr/bin:/bin/…`), so
/// Homebrew / mise / `~/.local/bin` tools look missing unless we search here.
pub(crate) fn resolve_gui_binary(name: &str) -> Option<PathBuf> {
    which_in_path(&gui_search_path(), name)
}

pub(crate) fn gui_search_path() -> String {
    gui_search_path_from(login_shell_path(), dirs_home(), std::env::var("PATH").ok())
}

/// Never starts or waits for the login shell on frequent Git status/diff calls.
pub(crate) fn cached_gui_search_path() -> String {
    let login_path = LOGIN_SHELL_ENV.try_cached("PATH");
    gui_search_path_from(login_path, dirs_home(), std::env::var("PATH").ok())
}

fn gui_search_path_from(
    login_path: Option<String>,
    home: Option<String>,
    existing: Option<String>,
) -> String {
    let mut parts: Vec<PathBuf> = Vec::new();
    // Login-shell PATH first so Homebrew, mise, nvm, and custom dirs match
    // the user's terminal. Our own PATH next: that read can fail or time out,
    // and an app started from a terminal still inherits the real thing, which
    // beats guessing. The fixed dirs come last — they are all a Finder launch
    // has, since launchd hands it a bare PATH, and preferring them over an
    // inherited PATH is how an abandoned `~/.local/bin` install wins.
    if let Some(path) = login_path {
        parts.extend(std::env::split_paths(&path));
    }
    if let Some(existing) = existing {
        parts.extend(std::env::split_paths(&existing));
    }
    if let Some(home) = home {
        parts.push(format!("{home}/.local/bin").into());
        parts.push(format!("{home}/.cargo/bin").into());
        parts.push(format!("{home}/.claude/local").into());
        parts.push(format!("{home}/.local/share/claude").into());
        parts.push(format!("{home}/.opencode/bin").into());
        parts.push(format!("{home}/.grok/bin").into());
        parts.push(format!("{home}/.npm-global/bin").into());
        parts.push(format!("{home}/.bun/bin").into());
        parts.push(format!("{home}/AppData/Roaming/npm").into());
        parts.push(format!("{home}/AppData/Local/Yarn/bin").into());
        parts.push(format!("{home}/scoop/shims").into());
    }
    parts.push("/opt/homebrew/bin".into());
    parts.push("/usr/local/bin".into());
    parts.push("/usr/bin".into());
    parts.push("/bin".into());
    parts.push("/snap/bin".into());
    #[cfg(windows)]
    {
        parts.push(r"C:\Program Files\Git\cmd".into());
        parts.push(r"C:\Program Files\nodejs".into());
    }
    // Windows reads the inherited PATH as its login-shell PATH too. Keeping
    // both copies can exceed cmd.exe's 8191-character expansion limit and hide
    // system tools from child shells. Preserve the first search position.
    let mut seen = std::collections::HashSet::new();
    parts.retain(|path| {
        #[cfg(windows)]
        let key = path.to_string_lossy().to_lowercase();
        #[cfg(not(windows))]
        let key = path.clone();
        seen.insert(key)
    });
    std::env::join_paths(parts)
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn apply_gui_path(cmd: &mut Command) {
    cmd.env("PATH", gui_search_path());
}

/// Standard non-PTY GUI child setup; terminal sessions retain their own setsid policy.
pub(crate) fn prepare_gui_child(cmd: &mut Command) {
    apply_gui_env(cmd);
    isolate_child(cmd);
}

pub(crate) fn apply_gui_env(cmd: &mut Command) {
    apply_gui_path(cmd);
    crate::hide_window_console(cmd);
    if let Some(id) = passwd_identity() {
        if std::env::var_os("HOME").is_none() {
            cmd.env("HOME", &id.home);
        }
        if std::env::var_os("USER").is_none() {
            cmd.env("USER", &id.user);
            cmd.env("LOGNAME", &id.user);
        }
        if std::env::var_os("SHELL").is_none() && !id.shell.is_empty() {
            cmd.env("SHELL", &id.shell);
        }
    } else if let Some(home) = dirs_home() {
        cmd.env("HOME", &home);
        if std::env::var_os("USERPROFILE").is_none() {
            cmd.env("USERPROFILE", &home);
        }
        if std::env::var_os("USER").is_none() {
            if let Ok(username) = std::env::var("USERNAME") {
                cmd.env("USER", username);
            }
        }
    }
    if std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
}

fn prepare_child(cmd: &mut Command, command: &str) {
    apply_gui_env(cmd);
    if command_basename(command) == "fx" {
        apply_fx_env(cmd);
    }
    if command_basename(command) == "grok" {
        apply_grok_env(cmd);
    }
    isolate_child(cmd);
}

/// fx keeps its Gateway credential in the macOS Keychain and reads it by
/// shelling out to `osascript`. From a bundled app that read can block on a
/// SecurityAgent prompt nobody ever sees, and fx then rejects `initialize`
/// outright. Forwarding an API key from the login shell skips the Keychain
/// entirely for users who have one set.
fn apply_fx_env(cmd: &mut Command) {
    for key in [
        "AI_GATEWAY_API_KEY",
        "FX_AI_GATEWAY_API_KEY",
        "VERCEL_OIDC_TOKEN",
    ] {
        if std::env::var_os(key).is_some() {
            continue;
        }
        if let Some(value) = login_shell_env(key) {
            cmd.env(key, value);
        }
    }
}

fn apply_grok_env(cmd: &mut Command) {
    for key in ["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"] {
        if std::env::var_os(key).is_some() {
            continue;
        }
        if let Some(value) = login_shell_env(key) {
            cmd.env(key, value);
        }
    }
}

/// One login-shell read is shared by every caller. A failed or timed-out read
/// is remembered for `LOGIN_SHELL_RETRY_AFTER`, so a slow rc file costs one
/// wait instead of one per spawn, and the shell runs without the lock held.
static LOGIN_SHELL_ENV: LoginShellCache = LoginShellCache::new();

const LOGIN_SHELL_RETRY_AFTER: Duration = Duration::from_secs(300);

/// How long a caller waits for another caller's read before it goes on without the login
/// environment: the read's own timeout plus its bounded drain, with a margin.
const LOGIN_SHELL_WAIT: Duration = Duration::from_secs(15);

struct LoginShellCache {
    state: Mutex<LoginShellState>,
    ready: Condvar,
    wait: Duration,
}

enum LoginShellState {
    Unread,
    Loading,
    Loaded(HashMap<String, String>),
    Failed(Instant),
}

impl LoginShellCache {
    const fn new() -> Self {
        Self::with_wait(LOGIN_SHELL_WAIT)
    }

    const fn with_wait(wait: Duration) -> Self {
        Self {
            state: Mutex::new(LoginShellState::Unread),
            ready: Condvar::new(),
            wait,
        }
    }

    /// Never waits: `None` while unread, loading or failed.
    fn try_cached(&self, name: &str) -> Option<String> {
        match &*self.state.try_lock().ok()? {
            LoginShellState::Loaded(env) => env_value(env, name),
            _ => None,
        }
    }

    fn get(
        &self,
        name: &str,
        retry_after: Duration,
        load: impl FnOnce() -> HashMap<String, String>,
    ) -> Option<String> {
        let mut state = self.state.lock().ok()?;
        let mut deadline = None;
        loop {
            match &*state {
                LoginShellState::Loaded(env) => return env_value(env, name),
                LoginShellState::Failed(at) if at.elapsed() < retry_after => return None,
                // Single flight: wait for the running read instead of starting
                // a second shell, but never longer than `wait`: a stuck read
                // degrades to no login environment instead of blocking every caller.
                LoginShellState::Loading => {
                    let until = *deadline.get_or_insert_with(|| Instant::now() + self.wait);
                    let remaining = until.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return None;
                    }
                    state = self.ready.wait_timeout(state, remaining).ok()?.0;
                }
                LoginShellState::Unread | LoginShellState::Failed(_) => break,
            }
        }
        *state = LoginShellState::Loading;
        drop(state);
        // Records a failure even if `load` panics, so waiters never hang.
        let mut finish = LoginShellFinish {
            cache: self,
            env: HashMap::new(),
        };
        finish.env = load();
        env_value(&finish.env, name)
    }
}

struct LoginShellFinish<'a> {
    cache: &'a LoginShellCache,
    env: HashMap<String, String>,
}

impl Drop for LoginShellFinish<'_> {
    fn drop(&mut self) {
        let env = std::mem::take(&mut self.env);
        let next = if env.is_empty() {
            LoginShellState::Failed(Instant::now())
        } else {
            LoginShellState::Loaded(env)
        };
        match self.cache.state.lock() {
            Ok(mut state) => *state = next,
            Err(poisoned) => *poisoned.into_inner() = next,
        }
        self.cache.ready.notify_all();
    }
}

fn env_value(env: &HashMap<String, String>, name: &str) -> Option<String> {
    env.get(name).filter(|value| !value.is_empty()).cloned()
}

/// Keys worth keeping out of `printenv`. PATH is the important one: a
/// Finder-launched app inherits only launchd's bare PATH.
const LOGIN_SHELL_KEYS: [&str; 6] = [
    "PATH",
    "AI_GATEWAY_API_KEY",
    "FX_AI_GATEWAY_API_KEY",
    "VERCEL_OIDC_TOKEN",
    "XAI_API_KEY",
    "GROK_CODE_XAI_API_KEY",
];

fn login_shell_path() -> Option<String> {
    login_shell_env("PATH")
}

fn login_shell_env(name: &str) -> Option<String> {
    LOGIN_SHELL_ENV.get(name, LOGIN_SHELL_RETRY_AFTER, load_login_shell_env)
}

fn load_login_shell_env() -> HashMap<String, String> {
    #[cfg(windows)]
    {
        LOGIN_SHELL_KEYS
            .into_iter()
            .filter_map(|key| {
                let value = std::env::var(key).ok()?;
                (!value.is_empty()).then(|| (key.to_string(), value))
            })
            .collect()
    }
    #[cfg(not(windows))]
    load_unix_login_shell_env()
}

/// Read the environment the user actually gets in a terminal.
///
/// `-lic`, not `-lc`: zsh reads `.zshrc` only for *interactive* shells, and
/// version managers (nvm, fnm, mise, volta) all initialize from there. A
/// login-but-not-interactive shell sees `.zshenv`/`.zprofile` only, so every
/// nvm-managed CLI looks uninstalled.
#[cfg(not(windows))]
fn load_unix_login_shell_env() -> HashMap<String, String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".into()
        } else {
            "/bin/bash".into()
        }
    });
    let mut cmd = Command::new(&shell);
    cmd.args(["-lic", "printenv"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    isolate_child(&mut cmd);
    let Ok(child) = OwnedChild::spawn(&mut cmd) else {
        return HashMap::new();
    };
    let rx = output_wait(child);
    let output = match rx.recv_timeout(LOGIN_SHELL_TIMEOUT) {
        Ok(Ok(output)) if output.status.success() => output,
        _ => {
            rx.stop_and_drain();
            return HashMap::new();
        }
    };
    let mut map = HashMap::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if LOGIN_SHELL_KEYS.contains(&key) && !value.is_empty() {
            map.insert(key.to_string(), value.to_string());
        }
    }
    map
}

fn command_basename(command: &str) -> &str {
    Path::new(command)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(command)
}

#[cfg(test)]
mod login_shell_cache_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn path_env(value: &str) -> HashMap<String, String> {
        HashMap::from([("PATH".to_string(), value.to_string())])
    }

    #[test]
    fn failed_read_is_cached_until_retry_window_passes() {
        let cache = LoginShellCache::new();
        let calls = AtomicUsize::new(0);
        let failing = || {
            calls.fetch_add(1, Ordering::SeqCst);
            HashMap::new()
        };
        let hour = Duration::from_secs(3600);
        assert_eq!(cache.get("PATH", hour, failing), None);
        assert_eq!(cache.get("PATH", hour, failing), None);
        assert_eq!(cache.get("PATH", hour, failing), None);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Once the window is over, the next caller retries and a success sticks.
        let loaded = cache.get("PATH", Duration::ZERO, || path_env("/opt/bin"));
        assert_eq!(loaded.as_deref(), Some("/opt/bin"));
        let cached = cache.get("PATH", Duration::ZERO, || panic!("must not reload"));
        assert_eq!(cached.as_deref(), Some("/opt/bin"));
        assert_eq!(cache.try_cached("PATH").as_deref(), Some("/opt/bin"));
    }

    #[test]
    fn concurrent_callers_share_one_read_without_holding_the_lock() {
        let cache = Arc::new(LoginShellCache::new());
        let calls = Arc::new(AtomicUsize::new(0));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();

        let loader = {
            let cache = cache.clone();
            let calls = calls.clone();
            thread::spawn(move || {
                cache.get("PATH", LOGIN_SHELL_RETRY_AFTER, move || {
                    calls.fetch_add(1, Ordering::SeqCst);
                    started_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    path_env("/login/bin")
                })
            })
        };
        started_rx.recv().unwrap();
        // The shell is running: non-blocking readers get the fallback at once.
        assert_eq!(cache.try_cached("PATH"), None);

        let waiters: Vec<_> = (0..4)
            .map(|_| {
                let cache = cache.clone();
                let calls = calls.clone();
                thread::spawn(move || {
                    cache.get("PATH", LOGIN_SHELL_RETRY_AFTER, move || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        HashMap::new()
                    })
                })
            })
            .collect();
        thread::sleep(Duration::from_millis(50));
        release_tx.send(()).unwrap();

        assert_eq!(loader.join().unwrap().as_deref(), Some("/login/bin"));
        for waiter in waiters {
            assert_eq!(waiter.join().unwrap().as_deref(), Some("/login/bin"));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn panicking_read_records_failure_and_wakes_waiters() {
        let cache = LoginShellCache::new();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            cache.get("PATH", LOGIN_SHELL_RETRY_AFTER, || {
                panic!("shell read failed")
            })
        }));
        assert!(result.is_err());
        let after = cache.get("PATH", LOGIN_SHELL_RETRY_AFTER, || {
            panic!("must not reload")
        });
        assert_eq!(after, None);
    }

    #[test]
    fn a_stuck_read_never_blocks_other_callers_past_their_wait() {
        let cache = Arc::new(LoginShellCache::with_wait(Duration::from_millis(50)));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let loader = {
            let cache = cache.clone();
            thread::spawn(move || {
                cache.get("PATH", LOGIN_SHELL_RETRY_AFTER, move || {
                    started_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    path_env("/login/bin")
                })
            })
        };
        started_rx.recv().unwrap();
        let waited = Instant::now();
        let fallback = cache.get("PATH", LOGIN_SHELL_RETRY_AFTER, || {
            panic!("must not start a second read")
        });
        assert_eq!(fallback, None);
        assert!(waited.elapsed() < Duration::from_secs(5));
        release_tx.send(()).unwrap();
        assert_eq!(loader.join().unwrap().as_deref(), Some("/login/bin"));
    }
}
#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn configured_binary_paths_fail_closed_and_stay_exact() {
        use std::os::unix::fs::PermissionsExt;

        let dir =
            std::env::temp_dir().join(format!("bycoda-configured-binaries-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let codex = dir.join("codex");
        let opencode = dir.join("opencode");
        let cursor_agent = dir.join("cursor-agent");
        let decoy = dir.join("codex.sh");
        let antigravity = dir.join("agy_acp_server");
        let antigravity_wrapper = dir.join("agy_acp_server.par");
        for path in [
            &codex,
            &opencode,
            &cursor_agent,
            &decoy,
            &antigravity,
            &antigravity_wrapper,
        ] {
            let script: &[u8] =
                if path == &decoy || path == &antigravity || path == &antigravity_wrapper {
                    b"#!/bin/sh\n"
                } else if path == &codex {
                    b"#!/bin/sh\necho 'codex-cli 0.156.1'\n"
                } else if path == &cursor_agent {
                    b"#!/bin/sh\necho '2026.09.23-86fc751'\n"
                } else {
                    b"#!/bin/sh\necho '1.18.32-beta'\n"
                };
            std::fs::write(path, script).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let codex_path = codex.to_string_lossy().into_owned();
        let version_log = dir.join("version.log");
        std::fs::write(
            &codex,
            format!(
                "#!/bin/sh\necho check >> '{}'\necho 'codex-cli 0.156.1'\n",
                version_log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&codex, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        let _ = std::fs::remove_file(&version_log);
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(!version_log.exists());
        std::fs::write(
            &codex,
            format!(
                "#!/bin/sh\necho check >> '{}'\necho 'codex-cli 0.157.0'\n",
                version_log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&codex, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(version_log.exists());
        assert_eq!(
            resolve_harness_binary_override("opencode", &opencode.to_string_lossy()),
            Ok(opencode.clone())
        );
        assert_eq!(
            resolve_harness_binary_override("cursor", &cursor_agent.to_string_lossy()),
            Ok(cursor_agent.clone())
        );
        assert!(resolve_harness_binary_override("codex", &opencode.to_string_lossy()).is_err());
        assert!(resolve_harness_binary_override(
            "opencode",
            &dir.join("missing").to_string_lossy()
        )
        .is_err());
        assert!(resolve_harness_binary_override("codex", "codex").is_err());
        assert!(resolve_harness_binary_override("codex", &decoy.to_string_lossy()).is_err());
        assert!(
            resolve_harness_binary_override("antigravity", &antigravity.to_string_lossy()).is_err()
        );
        assert_eq!(
            resolve_harness_binary_override("antigravity", &antigravity_wrapper.to_string_lossy()),
            Ok(antigravity_wrapper.clone())
        );

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn which_in_path_takes_the_first_executable_hit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("bycoda-which-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (empty, unreadable, real) = (dir.join("a"), dir.join("b"), dir.join("c"));
        for sub in [&empty, &unreadable, &real] {
            std::fs::create_dir_all(sub).unwrap();
        }

        // A same-named file that is not executable must not win.
        let decoy = unreadable.join("claude");
        std::fs::write(&decoy, b"not a program\n").unwrap();
        std::fs::set_permissions(&decoy, std::fs::Permissions::from_mode(0o644)).unwrap();

        let target = real.join("claude");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();

        let path = format!(
            "{}::{}:{}",
            empty.display(),
            unreadable.display(),
            real.display()
        );
        assert_eq!(which_in_path(&path, "claude"), Some(target));
        assert_eq!(which_in_path(&path, "codex"), None);
        assert_eq!(which_in_path("", "claude"), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gui_search_path_puts_login_path_ahead_of_fallbacks() {
        let path = gui_search_path_from(
            Some("/custom/gh-dir:/usr/bin".into()),
            Some("/tmp/home".into()),
            Some("/inherited/bin".into()),
        );
        let parts: Vec<&str> = path.split(':').collect();
        let at = |dir: &str| parts.iter().position(|part| *part == dir).unwrap();
        assert_eq!(parts[0], "/custom/gh-dir");
        assert!(parts.contains(&"/tmp/home/.grok/bin"));
        assert!(parts.contains(&"/usr/local/bin"));
        assert!(at("/custom/gh-dir") < at("/inherited/bin"));
        assert!(at("/inherited/bin") < at("/tmp/home/.local/bin"));
        assert!(at("/tmp/home/.local/bin") < at("/opt/homebrew/bin"));
    }

    /// The login read can fail or time out, and the fixed dirs are guesses: a
    /// `claude` the user actually installed, on the PATH we were launched with,
    /// has to win over an abandoned `~/.local/bin` one.
    #[test]
    fn inherited_path_beats_fixed_dirs_when_the_login_read_fails() {
        let path = gui_search_path_from(
            None,
            Some("/tmp/home".into()),
            Some("/opt/mise/shims:/usr/bin".into()),
        );
        let parts: Vec<&str> = path.split(':').collect();
        let at = |dir: &str| parts.iter().position(|part| *part == dir).unwrap();
        assert_eq!(parts[0], "/opt/mise/shims");
        assert!(at("/opt/mise/shims") < at("/tmp/home/.local/bin"));
        assert!(at("/tmp/home/.local/bin") < at("/opt/homebrew/bin"));
    }

    #[test]
    fn resolve_gui_binary_finds_a_binary_on_the_gui_path() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("bycoda-gui-bin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("gh");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();

        let path = gui_search_path_from(Some(dir.to_string_lossy().into_owned()), None, None);
        assert_eq!(which_in_path(&path, "gh"), Some(target));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cursor_agent_accepts_symlink_named_agent() {
        let dir = std::env::temp_dir().join(format!("bycoda-agent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("cursor-agent-pack")).unwrap();
        let target = dir.join("cursor-agent-pack/cursor-agent");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        let agent = dir.join("agent");
        std::os::unix::fs::symlink(&target, &agent).unwrap();
        assert!(is_cursor_agent(&agent));
        assert!(!is_cursor_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pi_accepts_coding_agent_and_rejects_other_pi() {
        let dir = std::env::temp_dir().join(format!("bycoda-pi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let named = dir.join("pi-coding-agent");
        std::fs::write(&named, b"#!/bin/sh\n").unwrap();
        assert!(is_pi_coding_agent(&named));

        let shim = dir.join("pi");
        std::fs::write(
            &shim,
            b"#!/usr/bin/env node\nrequire('@earendil-works/pi-coding-agent/cli.js');\n",
        )
        .unwrap();
        assert!(is_pi_coding_agent(&shim));

        let other = dir.join("pi");
        std::fs::write(&other, b"#!/bin/sh\necho 3.14159\n").unwrap();
        // Overwrite the shim: a calculator named `pi` must not match.
        assert!(!file_mentions_pi_coding_agent(&other));
        assert!(!is_pi_coding_agent(&other));

        assert!(!is_pi_coding_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn omp_accepts_rpc_capable_binary_and_rejects_other_names() {
        let dir = std::env::temp_dir().join(format!("bycoda-omp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // omp is a compiled binary, so identification leans on the --help probe.
        // A shell stub that answers `--help` the same way stands in for it here.
        let agent = dir.join("omp");
        std::fs::write(
            &agent,
            b"#!/bin/sh\necho '--mode=<value> Output mode: text, json, rpc, or rpc-ui'\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        #[cfg(unix)]
        assert!(is_omp_agent(&agent));

        // oh-my-posh and friends must not win the name.
        let other = dir.join("oh-my-posh");
        std::fs::write(&other, b"#!/bin/sh\necho prompt theme engine\n").unwrap();
        assert!(!is_omp_agent(&other));

        assert!(!is_omp_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fx_accepts_vercel_agent_and_rejects_json_viewer() {
        let dir = std::env::temp_dir().join(format!("bycoda-fx-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let agent = dir.join("fx");
        std::fs::write(&agent, b"#!/bin/sh\necho vercel-labs/fx\n# FX_MODEL\n").unwrap();
        assert!(is_fx_agent(&agent));

        let viewer = dir.join("fx-viewer");
        std::fs::write(&viewer, b"#!/bin/sh\necho Terminal JSON viewer\n").unwrap();
        assert!(!is_fx_agent(&viewer));

        let other = dir.join("fx");
        std::fs::write(&other, b"#!/bin/sh\necho json viewer\n").unwrap();
        assert!(!file_mentions_fx_agent(&other));
        assert!(!is_fx_agent(&other));

        assert!(!is_fx_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The real fx binary carries its markers megabytes in. A head-only read
    /// missed them and silently fell back to spawning `fx --help`.
    #[test]
    fn fx_marker_is_found_past_the_first_chunk() {
        let dir = std::env::temp_dir().join(format!("bycoda-fx-deep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let agent = dir.join("fx");
        let mut blob = vec![b'\0'; 6 * 1024 * 1024];
        blob.extend_from_slice(b"https://github.com/vercel-labs/fx");
        std::fs::write(&agent, &blob).unwrap();
        assert!(file_mentions_fx_agent(&agent));

        // A marker straddling a chunk boundary must still be caught.
        let split = dir.join("fx-split");
        let mut edge = vec![b'\0'; 1024 * 1024 - 4];
        edge.extend_from_slice(b"vercel-labs/fx");
        std::fs::write(&split, &edge).unwrap();
        assert!(file_mentions_fx_agent(&split));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grok_accepts_official_install_path_and_markers() {
        let dir = std::env::temp_dir().join(format!("bycoda-grok-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let home = dir.join(".grok/bin");
        std::fs::create_dir_all(&home).unwrap();

        let agent = home.join("grok");
        std::fs::write(&agent, b"#!/bin/sh\necho other grok\n").unwrap();
        assert!(is_grok_agent(&agent));

        let marked = dir.join("grok");
        std::fs::write(&marked, b"#!/bin/sh\n# Grok Build\n# xai-grok\n").unwrap();
        assert!(is_grok_agent(&marked));

        let other = dir.join("grok-cli");
        std::fs::write(&other, b"#!/bin/sh\necho not grok\n").unwrap();
        assert!(!is_grok_agent(&other));

        assert!(!is_grok_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(unix)]
    fn antigravity_resolver_prefers_executable_wrapper() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("bycoda-agy-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let wrapper = dir.join("bin/agy_acp_server.par");
        let server = dir.join("agy_acp_server.par");
        std::fs::write(&wrapper, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::write(&server, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&server, std::fs::Permissions::from_mode(0o755)).unwrap();
        let candidates = vec![wrapper.clone(), server.clone()];
        assert_eq!(first_binary(candidates.clone()), Some(server));
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(first_binary(candidates), Some(wrapper));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn command_basename_strips_path() {
        assert_eq!(command_basename("/Users/me/.local/bin/fx"), "fx");
        assert_eq!(command_basename("fx"), "fx");
        assert_eq!(command_basename("/Users/me/.grok/bin/grok"), "grok");
        assert_eq!(command_basename("fx.exe"), "fx");
    }

    #[test]
    fn passwd_identity_resolves_the_current_user() {
        let id = passwd_identity().expect("passwd");
        assert!(!id.user.is_empty());
        assert!(PathBuf::from(&id.home).is_dir());
    }
}
