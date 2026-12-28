use std::ffi::OsStr;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

const OPEN: &str = "/usr/bin/open";

/// `$1` old pid, `$2` opener, `$3` bundle, the rest are the app's own arguments.
/// The wait is bounded well past `exit_shutdown::EXIT_DEADLINE`. `open` is retried because
/// LaunchServices can still hold the old instance for a moment after its process ended.
const WAIT_THEN_OPEN: &str = r#"
pid=$1; opener=$2; bundle=$3; shift 3
[ $# -gt 0 ] && set -- --args "$@"
tries=0
while kill -0 "$pid" 2>/dev/null && [ "$tries" -lt 300 ]; do
  sleep 0.1; tries=$((tries + 1))
done
for attempt in 1 2 3 4 5; do
  sleep 0.5
  "$opener" "$bundle" "$@" && exit 0
done
exit 1
"#;

/// Quit, then open the installed bundle once this process is gone.
///
/// Tauri's own restart runs `open -n` while this process still lives. The Dock gives that
/// second instance its own icon beside the pinned one, which stays behind after an update.
pub(super) fn restart(app: &AppHandle) {
    let bundle = tauri::process::current_binary(&app.env())
        .ok()
        .and_then(|binary| bundle_root(&binary));
    let Some(bundle) = bundle else {
        // An unbundled development binary has no Dock identity to keep.
        app.restart();
    };
    let args = std::env::args_os().skip(1);
    match relaunch_command(std::process::id(), OPEN.as_ref(), &bundle, args).spawn() {
        Ok(_) => app.exit(0),
        Err(error) => {
            log::warn!("relaunch helper did not start: {error}");
            app.restart();
        }
    }
}

fn bundle_root(binary: &Path) -> Option<PathBuf> {
    let bundle = binary.parent()?.parent()?.parent()?;
    (binary.parent()?.ends_with("Contents/MacOS") && bundle.extension()? == "app")
        .then(|| bundle.to_path_buf())
}

fn relaunch_command(
    pid: u32,
    opener: &OsStr,
    bundle: &Path,
    args: impl IntoIterator<Item = std::ffi::OsString>,
) -> Command {
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", WAIT_THEN_OPEN, "bycoda-relaunch"])
        .arg(pid.to_string())
        .arg(opener)
        .arg(bundle)
        .args(args)
        .current_dir("/")
        // The helper outlives this process, so it must not share its group or its pipes.
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn the_new_app_opens_only_after_the_old_process_ended() {
        let dir = tempfile::tempdir().unwrap();
        let mut old = Command::new("/bin/sleep").arg("1").spawn().unwrap();
        let opener = dir.path().join("opener");
        let seen = dir.path().join("seen");
        // Records whether the old process was alive, then every argument it was given.
        let script = format!(
            "#!/bin/sh\nkill -0 {} 2>/dev/null && echo alive > '{}' || printf '%s\\n' ended \"$@\" > '{}'\n",
            old.id(),
            seen.display(),
            seen.display()
        );
        std::fs::write(&opener, script).unwrap();
        std::fs::set_permissions(&opener, std::fs::Permissions::from_mode(0o755)).unwrap();

        let bundle = Path::new("/Applications/two words.app");
        let mut helper = relaunch_command(
            old.id(),
            opener.as_os_str(),
            bundle,
            ["--flag".into(), "a b".into()],
        )
        .spawn()
        .unwrap();
        // Reaped here, since a zombie would still answer `kill -0`.
        old.wait().unwrap();
        assert!(helper.wait().unwrap().success());
        assert_eq!(
            std::fs::read_to_string(&seen).unwrap(),
            "ended\n/Applications/two words.app\n--args\n--flag\na b\n"
        );
    }

    #[test]
    fn only_a_binary_inside_an_app_bundle_has_a_bundle_root() {
        assert_eq!(
            bundle_root(Path::new("/Applications/bycoda.app/Contents/MacOS/bycoda")),
            Some(PathBuf::from("/Applications/bycoda.app"))
        );
        assert_eq!(bundle_root(Path::new("/src/target/debug/bycoda")), None);
    }
}
