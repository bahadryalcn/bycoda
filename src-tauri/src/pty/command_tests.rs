use super::*;

fn profile(kind: &str) -> ShellProfile {
    ShellProfile {
        id: kind.into(),
        name: kind.into(),
        path: kind.into(),
        kind: kind.into(),
    }
}

#[test]
fn one_shot_argv_preserves_code_without_stdin_or_markers() {
    let code = "printf '%s' \"a'b\"\nexit 7";
    assert_eq!(
        command_args(&profile("bash"), code, Some("posix")).unwrap(),
        vec!["-c", code]
    );
    let code = "Write-Output 'Türkçe'\nexit 9";
    assert_eq!(
        command_args(&profile("pwsh"), code, Some("powershell")).unwrap(),
        vec![
            "-NoLogo".to_owned(),
            "-NoProfile".to_owned(),
            "-Command".to_owned(),
            format!("{code}{POWERSHELL_EXIT}"),
        ]
    );
}

#[cfg(windows)]
#[test]
fn powershell_reports_the_real_exit_code() {
    let exit = |command: &str| {
        let args = command_args(&profile("powershell"), command, Some("powershell")).unwrap();
        std::process::Command::new("powershell.exe")
            .args(args)
            .output()
            .unwrap()
    };
    for (command, code) in [
        ("cmd /c exit 0", 0),
        ("cmd /c exit 7", 7),
        ("cmd /c exit 7 # note", 7),
        ("cmd /c exit 7\n# note", 7),
        ("cmd /c exit 7\nWrite-Output hi", 0),
        ("Write-Output \"say 'hi'\"\ncmd /c exit 7", 7),
        ("exit 3", 3),
        ("Get-Item ./does-not-exist", 1),
        (
            "Set-StrictMode -Version Latest; Get-Item ./does-not-exist",
            1,
        ),
        ("if (1) { Write-Output hi", 1),
        ("1 +", 1),
    ] {
        let output = exit(command);
        assert_eq!(output.status.code(), Some(code), "{command}");
        let text = [output.stdout, output.stderr].concat();
        assert!(
            !String::from_utf8_lossy(&text).contains("bycodaOk"),
            "{command}"
        );
    }
}

#[test]
fn a_stop_counts_only_once_the_process_ended() {
    let short = std::time::Duration::from_millis(30);
    assert!(!ended_within(short, || false));
    assert!(ended_within(short, || true));
}

#[cfg(windows)]
#[test]
fn a_windows_process_counts_as_ended_only_after_it_exits() {
    let mut child = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", "Start-Sleep 30"])
        .spawn()
        .unwrap();
    let process = StoppingProcess::open(child.id()).unwrap();
    let ended_early = process.has_ended();
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(!ended_early);
    assert!(process.has_ended());
}

#[test]
fn command_language_must_match_an_explicit_supported_shell() {
    assert!(command_args(&profile("bash"), "echo hi", Some("powershell")).is_err());
    assert!(command_args(&profile("fish"), "echo hi", Some("posix")).is_err());
    assert!(command_args(&profile("cmd"), "echo \"hello\"", Some("cmd")).is_err());
    assert!(command_args(&profile("bash"), "echo hi", None).is_err());
    assert!(launch(None, Some("echo hi"), Some("posix")).is_err());
    assert!(launch(None, None, Some("posix")).is_err());
}

#[test]
fn reject_empty_oversized_and_nul_commands() {
    for code in [" ".to_owned(), "echo\0hi".to_owned(), "x".repeat(10_001)] {
        assert!(command_args(&profile("bash"), &code, Some("posix")).is_err());
    }
    assert!(command_args(&profile("bash"), &"ş".repeat(10_000), Some("posix")).is_ok());
}

#[test]
fn one_shot_requires_drain_acknowledgement_but_interactive_exit_does_not_wait() {
    let (sender, receiver) = std::sync::mpsc::channel();
    sender.send(true).unwrap();
    assert_eq!(await_drain(true, receiver), Some(true));
    let (sender, receiver) = std::sync::mpsc::channel();
    drop(sender);
    assert_eq!(await_drain(true, receiver), Some(false));
    let (_sender, receiver) = std::sync::mpsc::channel();
    assert_eq!(await_drain(false, receiver), None);
}
