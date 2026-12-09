//! Member capture regressions: a member captured once is not re-opened by later
//! supervision observations (#1436), and an exited member's HANDLE is released
//! instead of being held for the job's life. Kept beside `windows_job.rs` so the
//! supervision source stays focused. It reuses the isolated `owned_job_api_child`
//! helper in `tests`; its `blocked` mode prints a ready line and waits.
use super::*;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;

fn api_child() -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "windows_job::tests::owned_job_api_child",
            "--ignored",
            "--nocapture",
        ])
        .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

fn blocked_child() -> Command {
    let mut command = api_child();
    command.env("BYCODA_OWNED_JOB_CHILD_MODE", "blocked");
    command
}

/// Returns the open stdout: the member still prints after release, and a closed
/// pipe would fail that write.
fn wait_ready(member: &mut std::process::Child) -> BufReader<std::process::ChildStdout> {
    let mut output = BufReader::new(member.stdout.take().unwrap());
    let mut line = String::new();
    loop {
        line.clear();
        assert_ne!(
            output.read_line(&mut line).unwrap(),
            0,
            "member exited early"
        );
        if line.contains("owned-job-ready") {
            return output;
        }
    }
}

#[test]
fn exited_members_release_their_handles_and_retirement_stays_verified() {
    const SEQUENTIAL: usize = 20;
    let job = OwnedProcessJob::new().unwrap();
    let mut running = job.spawn(&mut blocked_child()).unwrap();
    let _running_output = wait_ready(&mut running);
    let running_pid = running.id();
    // Observe each child while alive so both it and its transient conhost.exe are
    // captured before exit; then release it so the job must drop exited HANDLEs
    // instead of holding them for its whole life.
    for _ in 0..SEQUENTIAL {
        let mut child = job.spawn(&mut blocked_child()).unwrap();
        let _child_output = wait_ready(&mut child);
        job.observe();
        child.stdin.take().unwrap().write_all(b"release\n").unwrap();
        assert!(child.wait().unwrap().success());
        job.observe();
    }
    // A per-child conhost can outlive its client briefly; it is released too.
    // The running member and its own conhost are the only lifetimes still live.
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        job.observe();
        let live = job.members.lock().unwrap().live.len();
        if live <= 2 || Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    {
        let members = job.members.lock().unwrap();
        // Exited members became counts; only running ones keep a HANDLE.
        assert!(
            members.live.len() <= 2,
            "exited members kept their HANDLEs: {} live",
            members.live.len()
        );
        assert!(members.live.keys().any(|&(pid, _)| pid == running_pid));
        assert!(members.retired >= SEQUENTIAL, "retired {}", members.retired);
    }
    running
        .stdin
        .take()
        .unwrap()
        .write_all(b"release\n")
        .unwrap();
    assert!(running.wait().unwrap().success());
    job.settle()
        .expect("released members still prove the job's retirement");
}

fn captured_handle(job: &OwnedProcessJob, pid: u32) -> *const OwnedHandle {
    job.members
        .lock()
        .unwrap()
        .live
        .iter()
        .find_map(|(&(member_pid, _), handle)| {
            (member_pid == pid).then_some(std::sync::Arc::as_ptr(handle))
        })
        .expect("the live member was never captured")
}

#[test]
fn captured_member_is_not_reopened_by_later_observations() {
    let job = OwnedProcessJob::new().unwrap();
    let mut member = job.spawn(&mut blocked_child()).unwrap();
    let _output = wait_ready(&mut member);
    // spawn() already captured the member. Repeated supervision ticks must not
    // open it again (member handles, IsProcessInJob, GetProcessTimes) nor swap
    // the HANDLE that pins its PID.
    let pid = member.id();
    let opens_before = job.member_opens.lock().unwrap()[&pid];
    let handle_before = captured_handle(&job, pid);
    for _ in 0..5 {
        job.observe();
    }
    assert_eq!(
        job.member_opens.lock().unwrap()[&pid],
        opens_before,
        "later observations re-opened a captured member"
    );
    assert_eq!(captured_handle(&job, pid), handle_before);
    assert!(!job.uncertain.load(Ordering::Acquire));
    member
        .stdin
        .take()
        .unwrap()
        .write_all(b"release\n")
        .unwrap();
    assert!(member.wait().unwrap().success());
    job.settle()
        .expect("captured member retirement stays verified");
}
