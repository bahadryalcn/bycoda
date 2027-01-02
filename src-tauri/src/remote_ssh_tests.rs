#[test]
fn tunnel_keepalive_is_fifteen_seconds() {
    assert_eq!(TUNNEL_KEEPALIVE_SECS, 15);
}

#[test]
fn tunnel_is_kept_unless_ssh_exited_or_probe_failed() {
    use tunnel_probe::{verdict, Probe, Verdict};
    assert_eq!(verdict(true, Some(Probe::Answered)), Verdict::Keep);
    assert!(matches!(
        verdict(true, Some(Probe::Failed)),
        Verdict::Teardown(_)
    ));
    assert!(matches!(
        verdict(false, Some(Probe::Answered)),
        Verdict::Teardown(_)
    ));
    assert!(matches!(verdict(false, None), Verdict::Teardown(_)));
}

#[test]
fn wake_is_detected_from_a_late_tick_or_a_wall_clock_jump() {
    use tunnel_probe::sleep_gap;
    let second = Duration::from_secs(1);
    assert_eq!(sleep_gap(second, Some(second), second), None);
    assert_eq!(sleep_gap(Duration::from_millis(1400), None, second), None);
    // The monotonic clock stopped during sleep; the wall clock did not.
    assert_eq!(
        sleep_gap(second, Some(Duration::from_secs(40)), second),
        Some(Duration::from_secs(39))
    );
    // The wall clock was stepped back; the late tick still shows it.
    assert!(sleep_gap(Duration::from_secs(30), None, second).is_some());
}

#[test]
fn probe_answers_for_any_http_status_and_fails_for_a_dead_port() {
    use std::io::{Read, Write};
    use tunnel_probe::{probe_once, Probe, PROBE_TIMEOUT};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buffer = [0; 512];
        let _ = stream.read(&mut buffer);
        stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
            .unwrap();
    });
    assert_eq!(probe_once(port, PROBE_TIMEOUT), Probe::Answered);
    server.join().unwrap();
    // The listener is gone now.
    assert_eq!(probe_once(port, PROBE_TIMEOUT), Probe::Failed);
}

#[test]
fn probe_waits_for_a_slow_host_instead_of_calling_the_tunnel_dead() {
    use std::io::{Read, Write};
    use tunnel_probe::{probe_once, Probe, PROBE_TIMEOUT};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buffer = [0; 512];
        let _ = stream.read(&mut buffer);
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    });
    assert_eq!(probe_once(port, PROBE_TIMEOUT), Probe::Answered);
    server.join().unwrap();
}

#[test]
fn job_remains_readable_and_writable_after_mutex_poison() {
    let job = Job::new();
    let poisoned = job.clone();
    assert!(std::thread::spawn(move || {
        let _guard = poisoned.inner.lock().unwrap();
        panic!("simulate worker panic");
    })
    .join()
    .is_err());
    job.message("Recovered");
    assert_eq!(job.view().message, "Recovered");
}

#[test]
fn job_reports_its_flow_and_current_step() {
    let job = Job::new();
    let view = serde_json::to_value(job.view()).unwrap();
    assert_eq!(
        (view["flow"].as_str(), view["step"].as_str()),
        (Some("reconnect"), Some("connect"))
    );
    job.flow("add");
    job.step("pair", "Pairing this desktop with the host…");
    let view = serde_json::to_value(job.view()).unwrap();
    assert_eq!(view["flow"], "add");
    assert_eq!(view["step"], "pair");
    assert_eq!(view["message"], "Pairing this desktop with the host…");
}

#[test]
fn setup_falls_back_after_ssh_failure_and_keeps_the_selected_host_key() {
    let primary = SshTarget {
        target: "me@home".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let alternate = SshTarget {
        target: "me@tailnet".into(),
        host_key_alias: Some("home".into()),
        ..primary.clone()
    };
    let mut attempted = Vec::new();
    let (platform, selected) =
        detect_platform_from_dials(vec![primary, alternate], &Job::new(), |dial| {
            attempted.push(dial.target.clone());
            if dial.target == "me@home" {
                Err("SSH connection refused".into())
            } else {
                Ok(HostPlatform::Unix)
            }
        })
        .unwrap();
    assert_eq!(attempted, ["me@home", "me@tailnet"]);
    assert_eq!(platform, HostPlatform::Unix);
    let script_dial = dial_order(&selected).remove(0);
    assert_eq!(script_dial.target, "me@tailnet");
    assert_eq!(script_dial.host_key_alias.as_deref(), Some("home"));
}

#[test]
fn cancelled_setup_does_not_try_another_address() {
    let job = Job::new();
    job.cancel();
    let target = SshTarget {
        target: "me@home".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let result = detect_platform_from_dials(vec![target], &job, |_| {
        panic!("cancelled setup must not connect")
    });
    assert_eq!(result.unwrap_err(), "Connection cancelled");
}
use super::*;

#[test]
fn stale_requests_cannot_invalidate_a_newer_tunnel() {
    let tunnels = Tunnels::default();
    let slot = |generation| {
        Arc::new(Mutex::new(Slot {
            tunnel: None,
            failure: Some((Instant::now(), "keep".into())),
            generation,
            ..Slot::default()
        }))
    };
    let old = slot(1);
    tunnels.slots().insert("host".into(), old.clone());
    let old_lease = TunnelLease {
        endpoint: String::new(),
        slot: old,
        generation: 1,
    };
    let newer = slot(2);
    tunnels.slots().insert("host".into(), newer.clone());
    tunnels.invalidate("host", &old_lease);
    assert!(newer.lock().unwrap().failure.is_some());
    let stale_lease = TunnelLease {
        endpoint: String::new(),
        slot: newer.clone(),
        generation: 1,
    };
    tunnels.invalidate("host", &stale_lease);
    assert!(newer.lock().unwrap().failure.is_some());
    tunnels.invalidate(
        "host",
        &TunnelLease {
            generation: 2,
            ..stale_lease
        },
    );
    assert!(newer.lock().unwrap().failure.is_none());
}
#[test]
fn a_requested_reconnect_forgets_the_cached_failure() {
    let tunnels = Tunnels::default();
    let slot = Arc::new(Mutex::new(Slot {
        tunnel: None,
        failure: Some((Instant::now(), "SSH connection failed".into())),
        generation: 1,
        ..Slot::default()
    }));
    tunnels.slots().insert("host".into(), slot.clone());
    tunnels.forget_failure("other");
    assert!(slot.lock().unwrap().failure.is_some());
    tunnels.forget_failure("host");
    assert!(slot.lock().unwrap().failure.is_none());
}
// scripts/checks/test-remote-ssh.py creates an isolated sshd, host and keypair.
// This test uses the production tunnel lifecycle and shell transport.
#[test]
#[ignore = "requires the isolated loopback SSH fixture"]
fn loopback_transport_preserves_host_and_reconnects() {
    let required = |key| std::env::var(key).expect("Run scripts/checks/test-remote-ssh.py");
    let target = SshTarget {
        target: required("BYCODA_TEST_SSH_TARGET"),
        port: Some(required("BYCODA_TEST_SSH_PORT").parse().unwrap()),
        remote_port: required("BYCODA_TEST_HOST_PORT").parse().unwrap(),
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let make_command = || {
        let mut command = command(&target, false);
        command.args([
            "-F",
            "/dev/null",
            "-i",
            &required("BYCODA_TEST_SSH_KEY"),
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            &format!("UserKnownHostsFile={}", required("BYCODA_TEST_KNOWN_HOSTS")),
        ]);
        command
    };
    let job = Job::new();
    let askpass = job.askpass().unwrap();
    let detected = run_remote_command(
        &target,
        String::new(),
        &job,
        &askpass,
        make_command(),
        PLATFORM_PROBE,
    )
    .unwrap();
    assert_eq!(parse_platform(&detected).unwrap(), HostPlatform::Unix);
    let output = run_script_with_command(
        &target,
        "printf 'remote-script-ok\\n'\n".into(),
        &job,
        &askpass,
        make_command(),
    )
    .unwrap();
    assert_eq!(output.trim(), "remote-script-ok");
    let environment = required("BYCODA_TEST_ENVIRONMENT");
    for _ in 0..2 {
        let tunnel = Tunnel::start_with_command(&target, None, None, make_command(), None).unwrap();
        let response = ureq::post(&format!("http://127.0.0.1:{}/rpc", tunnel.port))
            .set(
                "Authorization",
                &format!("Bearer {}", required("BYCODA_TEST_TOKEN")),
            )
            .send_string(r#"{"version":1,"method":"environment.describe"}"#)
            .unwrap();
        let value: serde_json::Value = serde_json::from_reader(response.into_reader()).unwrap();
        assert_eq!(value["result"]["environmentId"], environment);
        drop(tunnel);
        // A client disappearing must not kill the independently owned host.
        assert!(TcpStream::connect(("127.0.0.1", target.remote_port)).is_ok());
    }
}
/// A harmless stand-in for ssh: prints `boom` to stderr and exits with 3.
fn short_lived_child() -> Child {
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("cmd");
        command.args(["/C", "echo boom 1>&2 & exit 3"]);
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("sh");
        command.args(["-c", "echo boom >&2; exit 3"]);
        command
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}
/// A stand-in that keeps running until it is killed: its own end is far beyond the
/// time a loaded computer needs for one test.
fn long_lived_child() -> Child {
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("ping");
        command.args(["-n", "600", "127.0.0.1"]);
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("sleep");
        command.arg("600");
        command
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}
fn exit_events() -> (Tunnels, std::sync::mpsc::Receiver<TunnelExit>) {
    let tunnels = Tunnels::default();
    let (sender, receiver) = std::sync::mpsc::channel();
    let sender = Mutex::new(sender);
    tunnels.set_exit_sink(Arc::new(move |exit| {
        let _ = sender.lock().unwrap().send(exit);
    }));
    (tunnels, receiver)
}
#[test]
fn an_unexpected_ssh_exit_is_reported_once_with_its_status_and_last_words() {
    let (tunnels, events) = exit_events();
    tunnels.insert("m".into(), "env", Tunnel::adopt(short_lived_child(), 1));
    let exit = events.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(exit.environment_id, "env");
    assert_eq!(exit.exit_code, Some(3));
    assert_eq!(exit.stderr, "boom");
    // Dropping the dead tunnel afterwards says nothing more.
    tunnels.remove("m");
    assert!(events.recv_timeout(Duration::from_millis(700)).is_err());
}
#[test]
fn the_exit_log_line_names_the_code_and_what_ssh_said_without_credentials() {
    let tail = stderr_tail("debug token=abc\nTimeout, server box not responding.\r\nbye\n");
    assert_eq!(
        exit_log_line(Some(255), &tail),
        "ssh tunnel: ssh exited on its own (code 255): Timeout, server box not responding. | bye"
    );
    assert_eq!(
        exit_log_line(None, ""),
        "ssh tunnel: ssh exited on its own (killed by a signal): it printed nothing"
    );
}

/// After a network change a tunnel that carries no traffic is reported as dropped
/// at once, and one that still answers stays the same tunnel.
#[test]
fn a_network_change_closes_silent_tunnels_and_keeps_working_ones() {
    let (tunnels, events) = exit_events();
    let target = SshTarget {
        target: "me@silent-check.invalid".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let tunnel = |port| {
        let mut tunnel = Tunnel::adopt(long_lived_child(), port);
        tunnel.target = Some(target.clone());
        tunnel
    };
    tunnels.insert("silent".into(), "env-silent", tunnel(1));
    tunnels.insert("working".into(), "env-working", tunnel(2));
    let lease = tunnels
        .endpoint("working", "env-working", &target, false)
        .unwrap();
    tunnels.close_silent_with(|port, _| {
        if port == 1 {
            tunnel_probe::Probe::Failed
        } else {
            tunnel_probe::Probe::Answered
        }
    });
    let exit = events.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(exit.environment_id, "env-silent");
    assert!(events.recv_timeout(Duration::from_millis(1500)).is_err());
    assert!(!tunnels.is_up("silent"));
    assert!(tunnels.is_current("working", &lease));
}

#[test]
fn an_unknown_address_takes_no_time_from_a_reachable_one() {
    assert_eq!(dials_sharing_budget(&[Some(true), None, None]), 1);
    assert_eq!(dials_sharing_budget(&[Some(true), Some(true), None]), 2);
    // One that may be silent leaves the others their share.
    assert_eq!(dials_sharing_budget(&[None, Some(true), None]), 3);
    assert_eq!(dials_sharing_budget(&[None]), 1);
}

#[test]
fn closing_replacing_or_clearing_a_tunnel_on_purpose_reports_nothing() {
    let (tunnels, events) = exit_events();
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 1));
    // Replacement by a fresh tunnel, then a disconnect, then app quit.
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 2));
    tunnels.remove("m");
    tunnels.insert("n".into(), "env", Tunnel::adopt(long_lived_child(), 3));
    tunnels.clear();
    assert!(events.recv_timeout(Duration::from_millis(900)).is_err());
}
#[test]
fn removing_a_machines_tunnel_clears_its_failure_and_reports_nothing() {
    let (tunnels, events) = exit_events();
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 1));
    tunnels.slots().get("m").unwrap().lock().unwrap().failure =
        Some((Instant::now(), "old address failed".into()));
    tunnels.remove("m");
    assert!(tunnels.slots().get("m").is_none());
    assert!(events.recv_timeout(Duration::from_millis(700)).is_err());
}
#[test]
fn a_tunnel_started_for_another_address_is_not_reused() {
    let tunnels = Tunnels::default();
    let target = |host: &str| SshTarget {
        target: host.into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let mut tunnel = Tunnel::adopt(long_lived_child(), 4321);
    tunnel.target = Some(target("me@old"));
    tunnels.insert("m".into(), "env", tunnel);
    let Ok(lease) = tunnels.endpoint("m", "env", &target("me@old"), false) else {
        panic!("same address reuses the tunnel")
    };
    assert_eq!(lease.endpoint, "http://127.0.0.1:4321");
    let error = tunnels
        .endpoint("m", "env", &target("me@new"), false)
        .err()
        .expect("the old tunnel is dropped, not reused");
    assert!(error.starts_with("Machine is unreachable"));
    let slot = tunnels.slots().get("m").unwrap().clone();
    assert!(slot.lock().unwrap().tunnel.is_none());
}
#[test]
fn a_pinned_lease_cannot_authorize_a_replaced_removed_or_reconnected_tunnel() {
    let tunnels = Tunnels::default();
    let target = SshTarget {
        target: "fixture@host".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 4321));
    let lease = tunnels.endpoint("m", "env", &target, false).unwrap();
    assert!(tunnels.is_current("m", &lease));
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 4321));
    assert!(
        !tunnels.is_current("m", &lease),
        "even equal port/generation has a different actual slot"
    );
    let current = tunnels.endpoint("m", "env", &target, false).unwrap();
    assert!(tunnels.is_current("m", &current));
    tunnels.remove("m");
    assert!(!tunnels.is_current("m", &current));
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 4321));
    let clearing = tunnels.endpoint("m", "env", &target, false).unwrap();
    tunnels.clear();
    assert!(!tunnels.is_current("m", &clearing));
}
#[test]
fn a_polled_lease_survives_a_busy_slot_but_not_a_replacement() {
    let tunnels = Tunnels::default();
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 4321));
    let slot = tunnels.slots().get("m").unwrap().clone();
    let lease = TunnelLease {
        endpoint: String::new(),
        slot: slot.clone(),
        generation: 1,
    };
    assert!(!tunnels.is_replaced("m", &lease));
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        let _guard = slot.lock().unwrap();
        locked_tx.send(()).unwrap();
        let _ = release_rx.recv();
    });
    locked_rx.recv().unwrap();
    assert!(
        !tunnels.is_replaced("m", &lease),
        "a Host RPC holding the slot must not end a mounted folder gateway"
    );
    release_tx.send(()).unwrap();
    holder.join().unwrap();
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 4321));
    assert!(tunnels.is_replaced("m", &lease));
    tunnels.remove("m");
    assert!(tunnels.is_replaced("m", &lease));
}
/// Runs `action` while another thread holds the slot until `release` is sent. One that
/// waits for the slot never ends by itself, so the time allowed can be long.
fn without_waiting<T: Send>(
    release: &std::sync::mpsc::Sender<()>,
    action: impl FnOnce() -> T + Send,
) -> T {
    std::thread::scope(|scope| {
        let (done, result) = std::sync::mpsc::channel();
        scope.spawn(move || done.send(action()));
        result
            .recv_timeout(Duration::from_secs(60))
            .unwrap_or_else(|_| {
                let _ = release.send(());
                panic!("waited for the slot")
            })
    })
}

#[test]
fn a_slot_held_by_a_tunnel_start_reads_as_busy_without_waiting() {
    let tunnels = Tunnels::default();
    tunnels.insert("m".into(), "env", Tunnel::adopt(long_lived_child(), 4321));
    let slot = tunnels.slots().get("m").unwrap().clone();
    let lease = TunnelLease {
        endpoint: String::new(),
        slot: slot.clone(),
        generation: 1,
    };
    assert!(tunnels.is_current("m", &lease));
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        let _guard = slot.lock().unwrap();
        locked_tx.send(()).unwrap();
        let _ = release_rx.recv();
    });
    locked_rx.recv().unwrap();
    without_waiting(&release_tx, || {
        assert!(!tunnels.is_current("m", &lease));
        assert!(!tunnels.take_host_refusal("m"));
    });
    release_tx.send(()).unwrap();
    holder.join().unwrap();
}

fn adopt_tracked(port: u16) -> (Tunnel, Arc<Mutex<Child>>) {
    let tunnel = Tunnel::adopt(long_lived_child(), port);
    let child = tunnel.child.clone();
    (tunnel, child)
}
fn stopped(child: &Arc<Mutex<Child>>) -> bool {
    matches!(child.lock().unwrap().try_wait(), Ok(Some(_)))
}

#[test]
fn detaching_a_tunnel_leaves_ssh_running_until_the_caller_drops_it() {
    let (tunnels, events) = exit_events();
    let (tunnel, child) = adopt_tracked(4321);
    tunnels.insert("m".into(), "env", tunnel);
    // What a command does while it holds the connection-store lock.
    let retired = tunnels.detach("m");
    assert!(tunnels.slots().get("m").is_none());
    assert!(!stopped(&child), "detaching must not wait for ssh to stop");
    // What it does after releasing that lock.
    drop(retired);
    assert!(stopped(&child));
    assert!(
        events.recv_timeout(Duration::from_millis(700)).is_err(),
        "a tunnel closed on purpose reports nothing"
    );
}

#[test]
fn a_detached_tunnel_never_stops_its_replacement_or_authorizes_an_old_lease() {
    let tunnels = Tunnels::default();
    let target = SshTarget {
        target: "fixture@host".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let (old, old_child) = adopt_tracked(4321);
    tunnels.insert("m".into(), "env", old);
    let old_lease = tunnels.endpoint("m", "env", &target, false).unwrap();
    let retired = tunnels.detach("m");
    // A reconnect registers the replacement while the old ssh is still dying.
    let (fresh, fresh_child) = adopt_tracked(4322);
    drop(tunnels.insert("m".into(), "env", fresh));
    drop(retired);
    assert!(stopped(&old_child));
    assert!(!stopped(&fresh_child), "the replacement is another process");
    assert!(!tunnels.is_current("m", &old_lease));
    let current = tunnels.endpoint("m", "env", &target, false).unwrap();
    assert_eq!(current.endpoint, "http://127.0.0.1:4322");
    assert!(tunnels.is_current("m", &current));
}

#[test]
fn detaching_never_waits_for_a_slot_holder_and_ssh_stops_once_it_lets_go() {
    let tunnels = Tunnels::default();
    let (tunnel, child) = adopt_tracked(4321);
    tunnels.insert("m".into(), "env", tunnel);
    let slot = tunnels.slots().get("m").unwrap().clone();
    // A lease pinned to the old slot keeps the slot alive, not the process.
    let lease = TunnelLease {
        endpoint: String::new(),
        slot: slot.clone(),
        generation: 1,
    };
    let held = slot.clone();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        let _guard = held.lock().unwrap();
        locked_tx.send(()).unwrap();
        let _ = release_rx.recv();
    });
    locked_rx.recv().unwrap();
    let retired = without_waiting(&release_tx, || tunnels.detach("m"));
    assert!(!stopped(&child));
    assert!(!tunnels.is_current("m", &lease));
    release_tx.send(()).unwrap();
    holder.join().unwrap();
    drop(retired);
    assert!(stopped(&child));
    let current = slot.lock().unwrap();
    assert!(current.tunnel.is_none());
    assert_eq!(
        current.generation, 2,
        "the old lease's generation is fenced"
    );
}

#[test]
fn replacing_a_tunnel_returns_the_old_one_for_the_caller_to_stop() {
    let tunnels = Tunnels::default();
    let (old, old_child) = adopt_tracked(4321);
    tunnels.insert("m".into(), "env", old);
    let (fresh, fresh_child) = adopt_tracked(4322);
    let retired = tunnels.insert("m".into(), "env", fresh);
    assert!(
        !stopped(&old_child),
        "insert must not stop ssh under a lock"
    );
    drop(retired);
    assert!(stopped(&old_child));
    assert!(!stopped(&fresh_child));
}

/// Runs `close` while a watcher waits for ssh's stop to begin (a tunnel marks
/// itself settled first, then waits for the process) and reports whether the
/// slot was free at that moment.
fn slot_free_while_ssh_stops(
    slot: Arc<Mutex<Slot>>,
    settled: Arc<AtomicBool>,
    close: impl FnOnce(),
) -> bool {
    let watcher = std::thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(10);
        while !settled.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::yield_now();
        }
        slot.try_lock().is_ok()
    });
    close();
    watcher.join().unwrap()
}

#[test]
fn stopping_ssh_never_holds_the_machine_slot() {
    let target = SshTarget {
        target: "fixture@host".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    // A failed request closes its lease's tunnel.
    let tunnels = Tunnels::default();
    let (tunnel, _child) = adopt_tracked(4321);
    let settled = tunnel.settled.clone();
    tunnels.insert("m".into(), "env", tunnel);
    let slot = tunnels.slots().get("m").unwrap().clone();
    let lease = TunnelLease {
        endpoint: String::new(),
        slot: slot.clone(),
        generation: 1,
    };
    assert!(slot_free_while_ssh_stops(slot, settled, || {
        tunnels.invalidate("m", &lease)
    }));
    // A request that finds the tunnel stale or reconnect off drops it off the slot.
    for allow_connect in [false, true] {
        let tunnels = Tunnels::default();
        let (mut tunnel, _child) = adopt_tracked(4321);
        // Started for another address, so this request cannot reuse it.
        tunnel.target = Some(SshTarget {
            target: "fixture@elsewhere".into(),
            ..target.clone()
        });
        let settled = tunnel.settled.clone();
        tunnels.insert("m".into(), "env", tunnel);
        let slot = tunnels.slots().get("m").unwrap().clone();
        if allow_connect {
            let mut current = slot.lock().unwrap();
            current.failure = Some((Instant::now(), "recent".into()));
            current.failed_target = Some(target.clone());
            current.cooldown = Duration::from_secs(60);
        }
        assert!(slot_free_while_ssh_stops(slot, settled, || {
            let result = tunnels.endpoint_with("m", "env", &target, allow_connect, |_, _| {
                panic!("no ssh is started")
            });
            assert!(result.is_err());
        }));
    }
}

#[test]
fn reconnect_does_not_queue_requests_or_publish_to_a_replaced_machine_slot() {
    let tunnels = Tunnels::default();
    let target = SshTarget {
        target: "fixture@host".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let result = tunnels.endpoint_with("m", "old-env", &target, true, |_, _| {
        for allow_connect in [true, false] {
            let error = tunnels
                .endpoint("m", "old-env", &target, allow_connect)
                .err()
                .unwrap();
            assert!(error.contains("in progress"));
        }
        tunnels.forget_failure("m");
        tunnels.remove("m");
        tunnels.insert(
            "m".into(),
            "new-env",
            Tunnel::adopt(long_lived_child(), 4321),
        );
        Ok(Tunnel::adopt(long_lived_child(), 4322))
    });
    assert!(result.err().unwrap().contains("changed during reconnect"));
    let lease = tunnels.endpoint("m", "new-env", &target, false).unwrap();
    assert_eq!(lease.endpoint, "http://127.0.0.1:4321");
    assert!(tunnels.is_current("m", &lease));
}

#[test]
fn reconnect_preserves_failure_cooldown_and_explicit_retry() {
    let tunnels = Tunnels::default();
    let target = SshTarget {
        target: "fixture@host".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let first = tunnels.endpoint_with("m", "env", &target, true, |_, _| Err(SSH_TIMEOUT.into()));
    assert_eq!(first.err().as_deref(), Some(SSH_TIMEOUT));
    let cached = tunnels.endpoint_with("m", "env", &target, true, |_, _| {
        panic!("a recent failure should be cached")
    });
    assert_eq!(cached.err().as_deref(), Some(SSH_TIMEOUT));
    tunnels.forget_failure("m");
    let stale = tunnels.endpoint_with("m", "env", &target, true, |_, _| {
        tunnels.forget_failures();
        Err(SSH_TIMEOUT.into())
    });
    assert_eq!(stale.err().as_deref(), Some(SSH_TIMEOUT));
    let retried = tunnels
        .endpoint_with("m", "env", &target, true, |_, _| {
            Ok(Tunnel::adopt(long_lived_child(), 4321))
        })
        .unwrap();
    assert!(tunnels.is_current("m", &retried));
}

#[test]
fn failure_cooldown_doubles_up_to_five_minutes() {
    let seconds: Vec<u64> = [0, 1, 2, 3, 4, 5, 6, 7, 40, u32::MAX]
        .map(|failures| failure_cooldown(failures, 1.0).as_secs())
        .into();
    assert_eq!(seconds, [10, 10, 20, 40, 80, 160, 300, 300, 300, 300]);
}

#[test]
fn failure_cooldown_jitter_stays_between_half_and_all_of_the_ceiling() {
    let halves: Vec<u64> = [1, 2, 3, 40]
        .map(|failures| failure_cooldown(failures, 0.0).as_secs())
        .into();
    assert_eq!(halves, [5, 10, 20, 150]);
    assert_eq!(failure_cooldown(3, 0.5), Duration::from_secs(30));
    assert_eq!(failure_cooldown(1, 9.0), Duration::from_secs(10));
}

fn backoff_target(host: &str) -> SshTarget {
    SshTarget {
        target: host.into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    }
}

fn age_failure(tunnels: &Tunnels, id: &str, age: Duration) {
    let slot = tunnels.slots().get(id).unwrap().clone();
    let mut current = slot.lock().unwrap();
    let (_, error) = current.failure.take().unwrap();
    current.failure = Some((Instant::now().checked_sub(age).unwrap(), error));
}

#[test]
fn repeated_failed_redials_back_off_and_stay_quiet_inside_the_window() {
    let tunnels = Tunnels::default();
    let target = backoff_target("fixture@host");
    let dials = std::cell::Cell::new(0u32);
    let fail = |_: &SshTarget, _: Instant| {
        dials.set(dials.get() + 1);
        Err::<Tunnel, _>(SSH_TIMEOUT.to_string())
    };
    let cooldown = || tunnels.slots().get("m").unwrap().lock().unwrap().cooldown;
    // Each failure is remembered for its own jittered window: just inside it
    // nothing is dialed, just past it the next dial happens.
    assert!(tunnels
        .endpoint_with("m", "env", &target, true, fail)
        .is_err());
    assert_eq!(dials.get(), 1);
    for failures in 1..=3u32 {
        let window = cooldown();
        let ceiling = Duration::from_secs(10 << (failures - 1));
        assert!(
            window >= ceiling / 2 && window <= ceiling,
            "{window:?} in {ceiling:?}"
        );
        age_failure(&tunnels, "m", window - Duration::from_millis(1));
        assert!(tunnels
            .endpoint_with("m", "env", &target, true, fail)
            .is_err());
        assert_eq!(dials.get(), failures, "window has not passed");
        age_failure(&tunnels, "m", window + Duration::from_millis(1));
        assert!(tunnels
            .endpoint_with("m", "env", &target, true, fail)
            .is_err());
        assert_eq!(dials.get(), failures + 1);
    }
}

#[test]
fn explicit_retry_a_new_address_or_environment_and_success_reset_the_backoff() {
    let tunnels = Tunnels::default();
    let target = backoff_target("fixture@host");
    let fail = |_: &SshTarget, _: Instant| Err::<Tunnel, _>(SSH_TIMEOUT.to_string());
    let failures = |tunnels: &Tunnels| tunnels.slots().get("m").unwrap().lock().unwrap().failures;
    for _ in 0..3 {
        assert!(tunnels
            .endpoint_with("m", "env", &target, true, fail)
            .is_err());
        age_failure(&tunnels, "m", Duration::from_secs(600));
    }
    assert_eq!(failures(&tunnels), 3);
    // An explicit reconnect starts over.
    tunnels.forget_failure("m");
    assert_eq!(failures(&tunnels), 0);
    // A changed address or identity file is not answered with the old memo.
    assert!(tunnels
        .endpoint_with("m", "env", &target, true, fail)
        .is_err());
    let edited = SshTarget {
        identity_file: Some("C:/keys/other".into()),
        ..target.clone()
    };
    let dialed = std::cell::Cell::new(false);
    assert!(tunnels
        .endpoint_with("m", "env", &edited, true, |_, _| {
            dialed.set(true);
            Err(SSH_TIMEOUT.into())
        })
        .is_err());
    assert!(dialed.get());
    assert_eq!(
        failures(&tunnels),
        1,
        "the new address starts at one failure"
    );
    // So does a new environment.
    let dialed = std::cell::Cell::new(false);
    assert!(tunnels
        .endpoint_with("m", "other-env", &edited, true, |_, _| {
            dialed.set(true);
            Err(SSH_TIMEOUT.into())
        })
        .is_err());
    assert!(dialed.get());
    assert_eq!(failures(&tunnels), 1);
    // A successful dial forgets the failures.
    age_failure(&tunnels, "m", Duration::from_secs(600));
    let lease = tunnels
        .endpoint_with("m", "other-env", &edited, true, |_, _| {
            Ok(Tunnel::adopt(long_lived_child(), 4321))
        })
        .unwrap();
    assert!(tunnels.is_current("m", &lease));
    assert_eq!(failures(&tunnels), 0);
    // Dropping the lease on purpose clears them too.
    tunnels.invalidate("m", &lease);
    assert_eq!(failures(&tunnels), 0);
}

#[test]
fn another_machines_failures_do_not_delay_this_machine() {
    let tunnels = Tunnels::default();
    let target = backoff_target("fixture@host");
    let fail = |_: &SshTarget, _: Instant| Err::<Tunnel, _>(SSH_TIMEOUT.to_string());
    assert!(tunnels
        .endpoint_with("down", "env", &target, true, fail)
        .is_err());
    let lease = tunnels
        .endpoint_with("up", "env", &target, true, |_, _| {
            Ok(Tunnel::adopt(long_lived_child(), 4321))
        })
        .unwrap();
    assert!(tunnels.is_current("up", &lease));
}

#[test]
fn reconnect_tries_another_route_only_while_the_original_budget_remains() {
    let primary = SshTarget {
        target: "fixture@primary".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let alternate = SshTarget {
        target: "fixture@alternate".into(),
        ..primary.clone()
    };
    let dials = vec![primary.clone(), alternate.clone()];
    let result = Tunnel::start_dials(
        &primary,
        None,
        dials.clone(),
        Some(Instant::now() + Duration::from_secs(60)),
        |dial| {
            if dial == &primary {
                return Err("first dial failed".into());
            }
            Ok(Tunnel::adopt(long_lived_child(), 4321))
        },
    )
    .unwrap();
    assert_eq!(result.target.as_ref(), Some(&primary));
    assert_eq!(result.dialed.as_ref(), Some(&alternate));

    let deadline = Instant::now() + Duration::from_millis(200);
    let expired = Tunnel::start_dials(&primary, None, dials, Some(deadline), |dial| {
        assert_eq!(dial, &primary);
        while Instant::now() < deadline {
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
        }
        Err(SSH_TIMEOUT.into())
    });
    assert_eq!(expired.err().as_deref(), Some(SSH_TIMEOUT));

    // A process that never opens the forward must also honor the given deadline. It ends
    // long before a setup job's own limit, and then the failure is another one.
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("cmd");
        command.args(["/C", "ping -n 30 127.0.0.1 >nul & rem"]);
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("sh");
        command.args(["-c", "exec sleep 30"]);
        command
    };
    crate::hide_window_console(&mut command);
    let result = Tunnel::start_with_command(
        &primary,
        Some(&Job::new()),
        None,
        command,
        Some(Instant::now() + Duration::from_millis(500)),
    );
    assert_eq!(result.err().as_deref(), Some(SSH_TIMEOUT));
}

#[test]
fn reconnect_skips_silent_routes_but_keeps_unknown_routes_and_one_last_resort() {
    let primary = SshTarget {
        target: "fixture@primary".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let alternate = SshTarget {
        target: "fixture@alternate".into(),
        ..primary.clone()
    };
    let learned = SshTarget {
        target: "fixture@learned".into(),
        ..primary.clone()
    };
    let dials = vec![primary.clone(), alternate.clone(), learned.clone()];
    assert_eq!(
        rank_dials(dials.clone(), vec![Some(false), None, Some(true)], true),
        vec![learned, alternate]
    );
    assert_eq!(rank_dials(dials, vec![Some(false); 3], true), vec![primary]);
}

#[test]
fn reconnect_keeps_saved_target_first_when_promoted_learned_lan_route_is_silent() {
    let learned_lan = SshTarget {
        target: "user@172.17.213.183".into(),
        port: None,
        remote_port: 3776,
        alternate: None,
        host_key_alias: Some("100.97.82.0".into()),
        identity_file: None,
    };
    let saved_tailscale = SshTarget {
        target: "user@macbook".into(),
        port: None,
        remote_port: 3776,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let ordered = rank_dials_with_reachability_for(
        Some(&saved_tailscale.target),
        vec![learned_lan.clone(), saved_tailscale.clone()],
        vec![Some(false), Some(false)],
        true,
    );
    let targets: Vec<SshTarget> = ordered.into_iter().map(|(dial, _)| dial).collect();
    assert_eq!(targets, vec![saved_tailscale, learned_lan]);
}

#[test]
fn concurrent_invalidate_unless_healthy_runs_only_one_probe_per_generation() {
    let tunnels = Arc::new(Tunnels::default());
    let tunnel = Tunnel::adopt(long_lived_child(), 1);
    drop(tunnels.insert("m1".into(), "env", tunnel));
    let lease = tunnels
        .endpoint(
            "m1",
            "env",
            &SshTarget {
                target: "user@host".into(),
                port: None,
                remote_port: 3776,
                alternate: None,
                host_key_alias: None,
                identity_file: None,
            },
            false,
        )
        .unwrap();
    let probes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let started = Arc::new(std::sync::Barrier::new(2));
    let release = Arc::new(std::sync::Barrier::new(2));

    let t1 = tunnels.clone();
    let l1 = TunnelLease {
        endpoint: lease.endpoint.clone(),
        slot: lease.slot.clone(),
        generation: lease.generation,
    };
    let p1 = probes.clone();
    let s1 = started.clone();
    let r1 = release.clone();
    let first = std::thread::spawn(move || {
        t1.invalidate_unless_healthy_with("m1", &l1, |_, _| {
            p1.fetch_add(1, Ordering::SeqCst);
            s1.wait();
            r1.wait();
            tunnel_probe::Probe::Failed
        })
    });

    started.wait();
    let second_closed = tunnels.invalidate_unless_healthy_with("m1", &lease, |_, _| {
        probes.fetch_add(1, Ordering::SeqCst);
        tunnel_probe::Probe::Failed
    });
    release.wait();
    let first_closed = first.join().unwrap();

    assert!(first_closed);
    assert!(!second_closed);
    assert_eq!(probes.load(Ordering::SeqCst), 1);
}
#[test]
fn a_tunnel_dropped_after_its_ssh_died_still_reports_the_exit() {
    let (tunnels, events) = exit_events();
    let tunnel = Tunnel::adopt(short_lived_child(), 1);
    tunnels.watch("env", &tunnel);
    std::thread::sleep(Duration::from_millis(300));
    drop(tunnel);
    let exit = events.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(exit.exit_code, Some(3));
    assert_eq!(exit.stderr, "boom");
}
#[test]
fn ssh_stderr_keeps_its_newest_bytes() {
    let mut text = String::new();
    for _ in 0..10 {
        append_stderr_tail(&mut text, "n".repeat(1024).as_bytes());
    }
    append_stderr_tail(&mut text, b"\nfinal line\n");
    assert!(text.len() <= 8192);
    assert!(text.ends_with("final line\n"));
    // The cut lands on a character boundary even inside multi-byte text.
    append_stderr_tail(&mut text, "é".repeat(6000).as_bytes());
    assert!(text.len() <= 8192 && text.ends_with('é'));
}
#[test]
fn ssh_failure_text_drops_credential_lines_before_it_is_shown() {
    let tail = stderr_tail("Permission denied\npassword=hunter2\nBearer abc\n\u{7}bell line\n");
    assert_eq!(tail, "Permission denied\nbell line");
    assert!(!tail.contains("hunter2"));
}
#[test]
fn a_missing_tunnel_is_not_started_when_connecting_is_not_allowed() {
    let tunnels = Tunnels::default();
    let target = SshTarget {
        target: "nowhere.invalid".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let started = Instant::now();
    let error = tunnels
        .endpoint("m", "env", &target, false)
        .err()
        .expect("no tunnel exists");
    assert_eq!(error, "Machine is unreachable. No active SSH tunnel.");
    assert!(started.elapsed() < Duration::from_secs(1), "spawned ssh");
    // Nothing is cached, so a user-initiated attempt is not answered with it.
    let slot = tunnels.slots().get("m").unwrap().clone();
    assert!(slot.lock().unwrap().failure.is_none());
}
#[test]
fn saved_identity_is_used_for_setup_tunnels_and_alternate_addresses() {
    let target = SshTarget {
        target: "alice@host.invalid".into(),
        port: Some(2222),
        remote_port: 3776,
        alternate: Some("alice@alternate.invalid".into()),
        host_key_alias: None,
        identity_file: Some("C:/keys/saved key".into()),
    };
    let decoded: SshTarget =
        serde_json::from_str(&serde_json::to_string(&target).unwrap()).unwrap();
    for interactive in [false, true] {
        let command = command(&decoded, interactive);
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-i", "C:/keys/saved key"]));
        assert!(args.contains(&"IdentitiesOnly=yes".into()));
    }
    assert!(dial_order(&decoded)
        .iter()
        .all(|dial| dial.identity_file == target.identity_file));
    let legacy: SshTarget =
        serde_json::from_str(r#"{"target":"host.invalid","port":22,"remotePort":3776}"#).unwrap();
    assert!(legacy.identity_file.is_none());
    let mut tunnel = Tunnel::adopt(long_lived_child(), 4321);
    tunnel.target = Some(decoded.clone());
    let tunnels = Tunnels::default();
    tunnels.insert("saved".into(), "env", tunnel);
    let changed_key = SshTarget {
        identity_file: Some("C:/keys/replacement".into()),
        ..decoded
    };
    assert_eq!(
        tunnels
            .endpoint("saved", "env", &changed_key, false)
            .unwrap()
            .endpoint,
        "http://127.0.0.1:4321"
    );
}

#[test]
fn tunnels_use_fast_keepalives_without_blocking_interactive_auth() {
    let target = SshTarget {
        target: "me@host".into(),
        port: Some(2222),
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let args = |command: &Command| -> Vec<String> {
        command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    };
    let tunnel = args(&command_with_keepalive(
        &target,
        false,
        TUNNEL_KEEPALIVE_SECS,
    ));
    for option in [
        "ServerAliveInterval=15",
        "ServerAliveCountMax=3",
        "ExitOnForwardFailure=yes",
        "ConnectTimeout=15",
        "BatchMode=yes",
        // #1850: a config RemoteCommand made ssh refuse every setup command.
        "RemoteCommand=none",
    ] {
        assert!(tunnel.contains(&option.to_string()), "{option}");
    }
    // Setup commands keep the slower probes; an interactive attempt may prompt.
    let setup = args(&command(&target, true));
    assert!(setup.contains(&"ServerAliveInterval=15".to_string()));
    assert!(setup.contains(&"BatchMode=no".to_string()));
    let probe = command(&target, false);
    let env = |name: &str| {
        probe
            .get_envs()
            .find(|(key, _)| *key == name)
            .and_then(|(_, value)| value.map(|v| v.to_string_lossy().into_owned()))
    };
    assert_eq!(env("LC_ALL").as_deref(), Some("C"));
    assert_eq!(env("LANG").as_deref(), Some("C"));
}
#[test]
fn ssh_stderr_is_reduced_to_a_few_safe_lines() {
    let noisy = "one\ntwo\x07\nBearer abc.def\nthree\nfour\nfive\nsix\nPASSWORD=hunter2\n";
    assert_eq!(stderr_tail(noisy), "two\nthree\nfour\nfive\nsix");
    assert_eq!(stderr_tail(&"x".repeat(500)).len(), 200);
    assert_eq!(stderr_tail(""), "");
}
#[test]
fn a_refused_forward_is_told_from_a_dead_tunnel() {
    assert!(host_refused(
        "channel 2: open failed: connect failed: Connection refused\n"
    ));
    assert!(host_refused(
        "channel 0: open failed: connect failed: No connection could be made because the target machine actively refused it.\n"
    ));
    assert!(!host_refused(
        "ssh: connect to host mini port 22: Connection refused\n"
    ));
    assert!(!host_refused(""));
    let tunnels = Tunnels::default();
    let tunnel = Tunnel::adopt(long_lived_child(), 1);
    tunnel
        .stderr
        .lock()
        .unwrap()
        .push_str("channel 3: open failed: connect failed: Connection refused\n");
    tunnels.insert("m".into(), "env", tunnel);
    assert!(tunnels.take_host_refusal("m"));
    assert!(!tunnels.take_host_refusal("m"), "a report is used once");
    assert!(!tunnels.take_host_refusal("other"));
}
// Regression for #1849: a server with `AllowTcpForwarding no` surfaced as a generic
// "host connection closed" error while ssh's stderr named the real reason.
#[test]
fn a_forward_refused_by_server_policy_is_named() {
    assert!(forwarding_prohibited(
        "channel 2: open failed: administratively prohibited: open failed\n"
    ));
    assert!(!forwarding_prohibited(
        "channel 2: open failed: connect failed: Connection refused\n"
    ));
    let tunnel = Tunnel::adopt(long_lived_child(), 1);
    tunnel
        .stderr
        .lock()
        .unwrap()
        .push_str("channel 2: open failed: administratively prohibited: open failed\n");
    assert_eq!(tunnel.forwarding_refusal(), Some(FORWARDING_PROHIBITED));
}
#[test]
fn ssh_config_dumps_give_the_address_ssh_would_dial() {
    let dump = "user me\nhostname 10.0.0.7\nport 2200\nidentityfile ~/.ssh/id_ed25519\n";
    assert_eq!(parse_ssh_config_dump(dump), Some(("10.0.0.7".into(), 2200)));
    assert_eq!(
        parse_ssh_config_dump("hostname a\nport 22\nproxycommand none\nproxyjump none\n"),
        Some(("a".into(), 22))
    );
    for proxied in ["proxyjump bastion", "proxycommand nc %h %p"] {
        assert_eq!(
            parse_ssh_config_dump(&format!("hostname a\nport 22\n{proxied}\n")),
            None
        );
    }
    assert_eq!(parse_ssh_config_dump("hostname a\n"), None);
    assert_eq!(parse_ssh_config_dump(""), None);
}
#[test]
fn a_machine_with_two_addresses_dials_the_one_that_answers_first() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let target = SshTarget {
        target: "me@nowhere.invalid".into(),
        port: Some(port),
        remote_port: 3774,
        alternate: Some("me@127.0.0.1".into()),
        host_key_alias: None,
        identity_file: None,
    };
    let order = dial_order(&target);
    assert_eq!(
        order
            .iter()
            .map(|dial| dial.target.as_str())
            .collect::<Vec<_>>(),
        ["me@127.0.0.1", "me@nowhere.invalid"]
    );
    // The other address checks the host key filed for the saved one.
    assert_eq!(
        order[0].host_key_alias.as_deref(),
        Some(format!("[nowhere.invalid]:{port}").as_str())
    );
    assert_eq!(order[1].host_key_alias, None);
    assert!(order.iter().all(|dial| dial.alternate.is_none()));

    drop(listener);
    let order = dial_order(&target);
    assert_eq!(order[0].target, "me@nowhere.invalid");

    let single = SshTarget {
        alternate: None,
        ..target.clone()
    };
    assert_eq!(dial_order(&single).len(), 1);
    let blank = SshTarget {
        alternate: Some("  ".into()),
        ..target
    };
    assert_eq!(dial_order(&blank).len(), 1);
}

#[test]
fn powershell_literals_double_every_single_quote_character() {
    assert_eq!(
        powershell_quote("Ana\u{2019}s Mac"),
        "'Ana\u{2019}\u{2019}s Mac'"
    );
    assert_eq!(powershell_quote("it's"), "'it''s'");
    assert!(pairing_script(
        HostPlatform::Windows,
        "bycoda on Ana\u{2019}s Mac",
        "key",
        None
    )
    .contains("'bycoda on Ana\u{2019}\u{2019}s Mac'"));
}

#[test]
fn the_known_host_name_follows_how_openssh_files_a_non_default_port() {
    assert_eq!(
        known_host_key_name_from_config("hostname box.example\nport 2222\n").as_deref(),
        Some("[box.example]:2222")
    );
    assert_eq!(
        known_host_key_name_from_config("hostname box.example\nport 22\n").as_deref(),
        Some("box.example")
    );
    assert_eq!(
        known_host_key_name_from_config("hostname box.example\nport 2222\nhostkeyalias home\n")
            .as_deref(),
        Some("home")
    );
}

#[test]
fn an_address_the_host_taught_is_dialed_when_the_saved_ones_are_silent() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let silent_port = silent.local_addr().unwrap().port();
    drop(silent);
    let target = SshTarget {
        target: "me@learned-route.invalid".into(),
        port: Some(silent_port),
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    crate::remote_routes::teach(
        &target,
        vec![
            crate::remote_routes::LearnedRoute {
                target: "me@learned-route.invalid".into(),
                port: None,
            },
            crate::remote_routes::LearnedRoute {
                target: "me@127.0.0.1".into(),
                port: Some(port),
            },
        ],
    );
    let order = dial_order(&target);
    // The saved address taught as a route again is not dialed twice.
    assert_eq!(
        order
            .iter()
            .map(|dial| (dial.target.as_str(), dial.port))
            .collect::<Vec<_>>(),
        [
            ("me@127.0.0.1", Some(port)),
            ("me@learned-route.invalid", Some(silent_port))
        ]
    );
    // It checks the host key filed for the saved address, which OpenSSH files
    // as `[host]:port` for a port other than 22.
    assert_eq!(
        order[0].host_key_alias.as_deref(),
        Some(format!("[learned-route.invalid]:{silent_port}").as_str())
    );
    drop(listener);
}

#[test]
fn the_other_address_is_checked_like_the_first() {
    assert_eq!(validate_alternate(None, None), Ok(None));
    assert_eq!(validate_alternate(Some("  "), None), Ok(None));
    assert_eq!(
        validate_alternate(Some(" me@100.64.0.5 "), None),
        Ok(Some("me@100.64.0.5".into()))
    );
    assert!(validate_alternate(Some("-oProxyCommand=x"), None).is_err());
}

#[test]
fn tcp_reachability_and_failure_tags() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    assert_eq!(
        tcp_reachable("127.0.0.1", port, Duration::from_secs(2), None),
        Some(true)
    );
    // A released ephemeral port can be reused by another parallel test.
    // Port zero never has a listener, so the negative dial is deterministic.
    assert_eq!(
        tcp_reachable("127.0.0.1", 0, Duration::from_secs(2), None),
        Some(false)
    );
    assert_eq!(
        failure_tag(Some(255), Some(true)),
        " (exit 255, host reachable)"
    );
    assert_eq!(
        failure_tag(Some(255), Some(false)),
        " (exit 255, host unreachable)"
    );
    assert_eq!(failure_tag(None, None), "");
}
#[test]
fn ssh_targets_cannot_inject_options_or_shell_commands() {
    for target in [
        "home",
        "me@mac-mini.local",
        "user@192.168.1.4",
        "user@[::1]",
    ] {
        assert!(validate_target(target, None).is_ok());
    }
    for target in [
        "",
        "-oProxyCommand=bad",
        "host;touch /tmp/x",
        "host\nname",
        "$(whoami)",
        "user@host command",
        "host/../../x",
        "ssh://user@host",
        "a@b@c",
    ] {
        assert!(validate_target(target, None).is_err(), "{target}");
    }
    assert!(validate_target("host", Some(0)).is_err());
    assert_eq!(shell_quote("a'b"), "'a'\\''b'");
}
#[test]
fn unix_bootstrap_accepts_windows_checkout_line_endings() {
    let lf_template = include_str!("remote_bootstrap.sh").replace("\r\n", "\n");
    let crlf_template = lf_template.replace('\n', "\r\n");
    let script = bootstrap_script_from_template(HostPlatform::Unix, &crlf_template);
    assert!(script.starts_with("set -eu\n"));
    assert!(!script.contains('\r'));
    assert_eq!(
        script,
        bootstrap_script_from_template(HostPlatform::Unix, &lf_template)
    );
}
#[test]
fn bootstrap_is_versioned_and_only_explicit_upgrade_restarts_the_host() {
    let script = bootstrap_script(HostPlatform::Unix);
    assert!(script.contains("BASE=\"$HOME/.bycoda-host\""));
    assert!(script.contains("ENTRY=\"$BASE/bin/bycoda-host\""));
    assert!(script.contains("BYCODA_HOST_PORT:-3776"));
    assert!(script.contains("bycoda host distribution is not configured"));
    assert!(!script.contains("github.com/bahadryalcn/bycoda"));
    assert!(!script.contains('\r'));
    assert!(!script.contains("@@"));
    assert!(script.contains("--proto '=https'"));
    assert!(script.contains("checksum mismatch"));
    assert!(script.contains("\"$FORCE_UPGRADE\" = 1"));
    assert!(script.contains("service uninstall"));
    assert!(upgrade_script(HostPlatform::Unix, 3774).starts_with("BYCODA_HOST_FORCE_UPGRADE=1"));
    assert!(!upgrade_script(HostPlatform::Unix, 3774).contains('\r'));
    assert!(upgrade_script(HostPlatform::Windows, 3774)
        .starts_with("$env:BYCODA_HOST_FORCE_UPGRADE = '1'"));
}

#[test]
fn app_bootstrap_prepares_the_runtime_without_starting_a_service() {
    let unix = bootstrap_script(HostPlatform::Unix);
    assert!(unix.contains("NO_SERVICE=${BYCODA_HOST_NO_SERVICE:-0}"));
    let app = unix
        .split("if [ \"$NO_SERVICE\" = 1 ]; then")
        .nth(1)
        .unwrap();
    let app = app.split("  fi\nfi\n").next().unwrap();
    assert!(app.contains("app-runtime-prepare"));
    assert!(app.contains("publish_runtime"));
    assert!(!app.contains("service install"));
    assert!(unix.contains("if [ \"$NO_SERVICE\" != 1 ]; then"));

    let windows = bootstrap_script(HostPlatform::Windows);
    assert!(windows.contains("$noService = $env:BYCODA_HOST_NO_SERVICE -eq '1'"));
    let app = windows.split("if ($noService) {").nth(1).unwrap();
    let app = app.split("    } else {").next().unwrap();
    assert!(app.contains("app-runtime-prepare"));
    assert!(!app.contains("'service', 'install'"));
}

#[test]
fn bootstrap_tracks_prior_service_removal_and_defers_unix_publication() {
    let unix = bootstrap_script(HostPlatform::Unix);
    assert!(unix.contains("PRIOR_SERVICE_REMOVED=1"));
    assert!(unix.contains("POINTER_PUBLISHED=1"));
    assert!(unix.contains("LAUNCHER_PUBLISHED=1"));
    assert!(unix.contains("SAME_RUNTIME_REGISTERED=1"));
    assert!(unix.contains("host_may_be_running"));
    assert!(unix.contains("timeout -k 2"));
    assert!(unix.contains("\"$CANDIDATE\" service install"));
    assert!(unix.contains("CONNECTION_INFO=$(\"$CANDIDATE\" connection-info"));
    let service_block = unix
        .split("if [ \"$NO_SERVICE\" != 1 ]; then")
        .nth(1)
        .unwrap();
    let rollback_pos = service_block.find("ROLLBACK=1").unwrap();
    let uninstall_pos = service_block.find("service uninstall").unwrap();
    let install_pos = service_block.find("service install").unwrap();
    let connect_pos = service_block.find("connection-info").unwrap();
    let publish_pos = service_block.find("publish_runtime").unwrap();
    assert!(rollback_pos < uninstall_pos);
    assert!(uninstall_pos < install_pos);
    assert!(install_pos < connect_pos && connect_pos < publish_pos);

    let windows = bootstrap_script(HostPlatform::Windows);
    assert!(windows.contains("$priorServiceRemoved = $true"));
    assert!(windows.contains("$sameRuntimeRegistered = $true"));
    assert!(windows.contains("-not $sameRuntimeRegistered"));
    assert!(windows.contains("Test-BycodaHostMayBeRunning"));
    assert!(windows.contains("Invoke-BycodaRecovery"));
    assert!(windows.contains("Host recovery failed:"));
    let try_pos = windows
        .find("try {\r\n    if (-not $noService -and -not $appMode -and $existed -and $repair)")
        .or_else(|| {
            windows.find(
                "try {\n    if (-not $noService -and -not $appMode -and $existed -and $repair)",
            )
        });
    assert!(
        try_pos.is_some(),
        "Windows repair uninstall must run inside try/catch"
    );
}

#[cfg(unix)]
#[test]
fn unix_bootstrap_repairs_and_rolls_back_same_runtime_and_preserves_app_mode_on_failed_ssh_upgrade()
{
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    let root = std::env::temp_dir().join(format!(
        "bycoda-unix-bootstrap-test-{}",
        uuid::Uuid::new_v4()
    ));
    let base = root.join(".bycoda-host");
    let old_runtime = base.join("runtime").join("0.9.0-fixture");
    let bin_dir = base.join("bin");
    std::fs::create_dir_all(&old_runtime).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    let state_file = root.join("registered.txt");
    let log_file = root.join("calls.log");
    let fail_once_flag = root.join("fail-install-once");
    let fail_second_install_flag = root.join("fail-second-install");

    let fake_host = r#"#!/bin/sh
set -eu
RUNTIME_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
printf '%s|%s\n' "$RUNTIME_DIR" "$*" >> "$BYCODA_TEST_LOG"
case "${1:-}" in
  --version)
    printf '%s\n' "$BYCODA_TEST_VERSION"
    ;;
  service)
    case "${2:-}" in
      uninstall)
        if [ "${BYCODA_TEST_KEEP_STATE_ON_UNINSTALL:-0}" != 1 ]; then
          rm -f "$BYCODA_TEST_STATE"
        fi
        if [ "${BYCODA_TEST_FAIL_UNINSTALL:-0}" = 1 ]; then
          exit 1
        fi
        ;;
      install)
        if [ "${BYCODA_TEST_FAIL_INSTALL:-0}" = 1 ]; then
          exit 1
        fi
        if [ -f "$BYCODA_TEST_FAIL_ONCE" ]; then
          rm -f "$BYCODA_TEST_FAIL_ONCE"
          exit 1
        fi
        if [ -n "${BYCODA_TEST_FAIL_SECOND_INSTALL:-}" ] && [ -f "$BYCODA_TEST_FAIL_SECOND_INSTALL" ]; then
          COUNT=$(cat "$BYCODA_TEST_FAIL_SECOND_INSTALL")
          COUNT=$((COUNT + 1))
          printf '%s\n' "$COUNT" > "$BYCODA_TEST_FAIL_SECOND_INSTALL"
          if [ "$COUNT" -ge 2 ]; then
            exit 1
          fi
        fi
        PORT=
        shift 2
        while [ $# -gt 0 ]; do
          if [ "$1" = "--port" ]; then
            PORT=$2
            shift 2
          else
            shift
          fi
        done
        printf '%s|%s\n' "$RUNTIME_DIR" "$PORT" > "$BYCODA_TEST_STATE"
        printf '{"port":%s}\n' "${PORT:-3776}"
        ;;
    esac
    ;;
  connection-info)
    if [ "${BYCODA_TEST_FAIL_CONN:-0}" = 1 ]; then
      exit 1
    fi
    printf '{"port":41234}\n'
    ;;
esac
"#;
    let old_bin = old_runtime.join("bycoda-host");
    std::fs::write(&old_bin, fake_host).unwrap();
    std::fs::set_permissions(&old_bin, std::fs::Permissions::from_mode(0o700)).unwrap();

    let launcher = bin_dir.join("bycoda-host");
    let original_launcher = "#!/bin/sh\nset -eu\n# original-launcher\nBASE=$(CDPATH= cd -- \"$(dirname -- \"$0\")/..\" && pwd)\nRUNTIME=$(cat \"$BASE/runtime-path\")\nexec \"$RUNTIME/bycoda-host\" \"$@\"\n";
    std::fs::write(&launcher, original_launcher).unwrap();
    std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(
        base.join("runtime-path"),
        format!("{}\n", old_runtime.display()),
    )
    .unwrap();
    std::fs::write(&state_file, format!("{}|41234\n", old_runtime.display())).unwrap();

    let script_path = root.join("bootstrap.sh");
    std::fs::write(&script_path, bootstrap_script(HostPlatform::Unix)).unwrap();

    // 1. Same-runtime repair fails install once -> restores prior registration and port.
    std::fs::write(&fail_once_flag, "1").unwrap();
    let status = Command::new("/bin/sh")
        .arg(&script_path)
        .env("HOME", &root)
        .env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
        .env("BYCODA_HOST_FORCE_UPGRADE", "0")
        .env("BYCODA_HOST_REPAIR", "1")
        .env("BYCODA_HOST_PORT", "41234")
        .env("BYCODA_TEST_STATE", &state_file)
        .env("BYCODA_TEST_LOG", &log_file)
        .env("BYCODA_TEST_FAIL_ONCE", &fail_once_flag)
        .env("BYCODA_TEST_VERSION", env!("CARGO_PKG_VERSION"))
        .output()
        .unwrap();
    assert!(!status.status.success());
    assert_eq!(
        std::fs::read_to_string(&state_file).unwrap().trim(),
        format!("{}|41234", old_runtime.display())
    );

    // 2. Same-runtime repair succeeds install then fails connection-info while a second install
    // would fail -> keep the working registration instead of tearing it down and reinstalling.
    std::fs::write(&fail_second_install_flag, "0\n").unwrap();
    let status = Command::new("/bin/sh")
        .arg(&script_path)
        .env("HOME", &root)
        .env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
        .env("BYCODA_HOST_FORCE_UPGRADE", "0")
        .env("BYCODA_HOST_REPAIR", "1")
        .env("BYCODA_HOST_PORT", "41234")
        .env("BYCODA_TEST_STATE", &state_file)
        .env("BYCODA_TEST_LOG", &log_file)
        .env("BYCODA_TEST_FAIL_ONCE", root.join("unused-flag"))
        .env("BYCODA_TEST_FAIL_SECOND_INSTALL", &fail_second_install_flag)
        .env("BYCODA_TEST_FAIL_CONN", "1")
        .env("BYCODA_TEST_VERSION", env!("CARGO_PKG_VERSION"))
        .output()
        .unwrap();
    assert!(!status.status.success());
    assert_eq!(
        std::fs::read_to_string(&state_file).unwrap().trim(),
        format!("{}|41234", old_runtime.display())
    );
    assert_eq!(
        std::fs::read_to_string(&fail_second_install_flag)
            .unwrap()
            .trim(),
        "1"
    );

    // 2b. Halfway uninstall failure (always exit 1, old host stopped) restores registration directly.
    let status = Command::new("/bin/sh")
        .arg(&script_path)
        .env("HOME", &root)
        .env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
        .env("BYCODA_HOST_FORCE_UPGRADE", "0")
        .env("BYCODA_HOST_REPAIR", "1")
        .env("BYCODA_HOST_PORT", "41234")
        .env("BYCODA_TEST_STATE", &state_file)
        .env("BYCODA_TEST_LOG", &log_file)
        .env("BYCODA_TEST_FAIL_ONCE", root.join("unused-flag"))
        .env("BYCODA_TEST_FAIL_UNINSTALL", "1")
        .env("BYCODA_TEST_FAIL_CONN", "1")
        .env("BYCODA_TEST_VERSION", env!("CARGO_PKG_VERSION"))
        .output()
        .unwrap();
    assert!(!status.status.success());
    assert_eq!(
        std::fs::read_to_string(&state_file).unwrap().trim(),
        format!("{}|41234", old_runtime.display())
    );

    // 2c. Uninstall stop failure (real exit 1 while old host still runs) skips reinstall.
    std::fs::write(&log_file, "").unwrap();
    let running_json = base.join("running.json");
    std::fs::write(
        &running_json,
        format!(r#"{{"pid":{}}}"#, std::process::id()),
    )
    .unwrap();
    let status = Command::new("/bin/sh")
        .arg(&script_path)
        .env("HOME", &root)
        .env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
        .env("BYCODA_HOST_FORCE_UPGRADE", "0")
        .env("BYCODA_HOST_REPAIR", "1")
        .env("BYCODA_HOST_PORT", "41234")
        .env("BYCODA_TEST_STATE", &state_file)
        .env("BYCODA_TEST_LOG", &log_file)
        .env("BYCODA_TEST_FAIL_ONCE", root.join("unused-flag"))
        .env("BYCODA_TEST_FAIL_UNINSTALL", "1")
        .env("BYCODA_TEST_KEEP_STATE_ON_UNINSTALL", "1")
        .env("BYCODA_TEST_FAIL_CONN", "1")
        .env("BYCODA_TEST_VERSION", env!("CARGO_PKG_VERSION"))
        .output()
        .unwrap();
    assert!(!status.status.success());
    let log_text = std::fs::read_to_string(&log_file).unwrap();
    assert!(
        !log_text.contains("service install"),
        "must not reinstall while old Host may still be running: {log_text}"
    );
    std::fs::remove_file(&running_json).unwrap();

    // 3. Failed Unix SSH upgrade from app mode leaves launcher and runtime-path unchanged.
    std::fs::remove_file(&state_file).unwrap();
    std::fs::write(base.join("lifecycle.json"), r#"{"mode":"app"}"#).unwrap();
    let pkg_src = root.join("pkg-src");
    std::fs::create_dir_all(&pkg_src).unwrap();
    let pkg_bin = pkg_src.join("bycoda-host");
    std::fs::write(&pkg_bin, fake_host).unwrap();
    std::fs::set_permissions(&pkg_bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let tarball = root.join("pkg.tar.gz");
    let tar_status = Command::new("tar")
        .args(["-czf"])
        .arg(&tarball)
        .args(["-C"])
        .arg(&pkg_src)
        .arg("bycoda-host")
        .status()
        .unwrap();
    assert!(tar_status.success());
    let archive_bytes = std::fs::read(&tarball).unwrap();
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(&archive_bytes));
    let checksum_file = root.join("pkg.tar.gz.sha256");
    std::fs::write(&checksum_file, format!("{digest}  pkg.tar.gz\n")).unwrap();

    let fake_bin = root.join("fake-bin");
    std::fs::create_dir_all(&fake_bin).unwrap();
    let fake_curl = fake_bin.join("curl");
    std::fs::write(
        &fake_curl,
        format!(
            "#!/bin/sh\nset -eu\nOUT=\nURL=\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = \"-o\" ]; then OUT=$2; shift 2; else URL=$1; shift; fi\ndone\ncase \"$URL\" in\n  *.sha256) cp '{}' \"$OUT\" ;;\n  *) cp '{}' \"$OUT\" ;;\nesac\n",
            checksum_file.display(),
            tarball.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake_curl, std::fs::Permissions::from_mode(0o700)).unwrap();

    let ssh_script = root.join("ssh-upgrade.sh");
    let template = include_str!("remote_bootstrap.sh")
        .replace("\r\n", "\n")
        .replace("@@VERSION@@", &shell_quote(env!("CARGO_PKG_VERSION")))
        .replace("@@RELEASE@@", "'https://fixture.invalid/releases'");
    std::fs::write(&ssh_script, template).unwrap();

    let path_env = format!(
        "{}:{}",
        fake_bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let status = Command::new("/bin/sh")
        .arg(&ssh_script)
        .env("HOME", &root)
        .env("PATH", &path_env)
        .env("BYCODA_HOST_FORCE_UPGRADE", "1")
        .env("BYCODA_HOST_PORT", "41234")
        .env("BYCODA_TEST_STATE", &state_file)
        .env("BYCODA_TEST_LOG", &log_file)
        .env("BYCODA_TEST_FAIL_ONCE", root.join("unused-flag"))
        .env("BYCODA_TEST_FAIL_INSTALL", "1")
        .env("BYCODA_TEST_VERSION", env!("CARGO_PKG_VERSION"))
        .output()
        .unwrap();
    assert!(!status.status.success());
    assert_eq!(
        std::fs::read_to_string(base.join("runtime-path"))
            .unwrap()
            .trim(),
        old_runtime.display().to_string()
    );
    assert_eq!(
        std::fs::read_to_string(&launcher).unwrap(),
        original_launcher
    );
    assert!(!state_file.exists());

    // 4. Failure after moving runtime-path (launcher write failure) restores runtime-path and prior service.
    let _ = std::fs::remove_file(base.join("lifecycle.json"));
    std::fs::write(&state_file, format!("{}|41234\n", old_runtime.display())).unwrap();
    std::fs::set_permissions(&bin_dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    let status = Command::new("/bin/sh")
        .arg(&ssh_script)
        .env("HOME", &root)
        .env("PATH", &path_env)
        .env("BYCODA_HOST_FORCE_UPGRADE", "1")
        .env("BYCODA_HOST_PORT", "41234")
        .env("BYCODA_TEST_STATE", &state_file)
        .env("BYCODA_TEST_LOG", &log_file)
        .env("BYCODA_TEST_FAIL_ONCE", root.join("unused-flag"))
        .env("BYCODA_TEST_VERSION", env!("CARGO_PKG_VERSION"))
        .output()
        .unwrap();
    std::fs::set_permissions(&bin_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(!status.status.success());
    assert_eq!(
        std::fs::read_to_string(base.join("runtime-path"))
            .unwrap()
            .trim(),
        old_runtime.display().to_string()
    );
    assert_eq!(
        std::fs::read_to_string(&state_file).unwrap().trim(),
        format!("{}|41234", old_runtime.display())
    );

    let _ = std::fs::remove_dir_all(&root);
}
#[test]
fn remote_platform_probe_handles_cmd_powershell_and_unix() {
    assert_eq!(
        parse_platform("BYCODA_PLATFORM $env:OS Windows_NT $OS\r\n").unwrap(),
        HostPlatform::Windows
    );
    assert_eq!(
        parse_platform("BYCODA_PLATFORM\r\nWindows_NT\r\n%OS%\r\n").unwrap(),
        HostPlatform::Windows
    );
    assert_eq!(
        parse_platform("BYCODA_PLATFORM :OS %OS%\n").unwrap(),
        HostPlatform::Unix
    );
    assert!(parse_platform("unrecognized shell").is_err());
    // A csh-family login shell refuses the cross-shell probe; the sh probe is its fallback.
    assert!(csh_rejected_probe(
        "SSH setup failed: Bad : modifier in $ ('O')."
    ));
    assert!(csh_rejected_probe(
        "SSH setup failed: Unknown variable modifier."
    ));
    assert!(csh_rejected_probe(
        "SSH setup failed: OS: Undefined variable."
    ));
    assert!(!csh_rejected_probe(
        "SSH setup failed: Permission denied (publickey)."
    ));
    assert_eq!(
        parse_platform("BYCODA_PLATFORM unix\n").unwrap(),
        HostPlatform::Unix
    );
    assert!(powershell_reader().len() < 4096);
    let script = bootstrap_script(HostPlatform::Windows);
    assert!(!script.contains("@@"));
    assert!(script.contains("checksum mismatch"));
    assert!(script.contains("Protect-BycodaDirectory"));
    assert!(
        pairing_script(HostPlatform::Windows, "bahadryalcn's $PC", "key", None)
            .contains("'bahadryalcn''s $PC'")
    );
}
#[cfg(windows)]
#[test]
fn windows_shells_detect_the_platform_and_accept_utf8_scripts() {
    for (program, args) in [
        ("cmd.exe", vec!["/D", "/C"]),
        (
            "powershell.exe",
            vec!["-NoProfile", "-NonInteractive", "-Command"],
        ),
    ] {
        let output = Command::new(program)
            .env_remove("PSModulePath")
            .args(args)
            .arg(PLATFORM_PROBE.join(" "))
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(
            parse_platform(&String::from_utf8_lossy(&output.stdout)).unwrap(),
            HostPlatform::Windows
        );
    }
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &powershell_reader(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all("Write-Output '日本語 🖥'\n".as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), "日本語 🖥");
}
#[test]
fn device_names_are_bounded_single_lines() {
    let name = device_name();
    assert!(name.starts_with("bycoda"));
    assert!(name.chars().count() <= 100);
    assert!(!name.chars().any(char::is_control));
}
#[test]
fn answers_must_match_the_current_prompt() {
    let job = Job::new();
    assert!(job.answer("old", "yes".into()).is_err());
    let waiter = job.clone();
    let thread = std::thread::spawn(move || waiter.prompt("Trust this host?".into(), true));
    while job.view().prompt.is_none() {
        std::thread::sleep(Duration::from_millis(5));
    }
    let prompt = job.view().prompt.unwrap();
    assert!(job.answer(&prompt.id, "arbitrary".into()).is_err());
    job.answer(&prompt.id, "yes".into()).unwrap();
    assert_eq!(thread.join().unwrap(), Some("yes".into()));
    assert!(job.answer(&prompt.id, "yes".into()).is_err());
}

#[test]
fn a_tunnel_on_a_later_address_moves_to_a_preferred_one_only_while_unchanged() {
    let tunnels = Tunnels::default();
    let saved = SshTarget {
        target: "me@preferred-route.invalid".into(),
        port: Some(22),
        remote_port: 3774,
        alternate: Some("me@later-route.invalid".into()),
        host_key_alias: None,
        identity_file: None,
    };
    let on = |dial: &str| {
        let mut tunnel = Tunnel::adopt(long_lived_child(), 4321);
        tunnel.target = Some(saved.clone());
        tunnel.dialed = Some(SshTarget {
            target: dial.into(),
            ..saved.clone()
        });
        tunnel
    };
    tunnels.insert("m".into(), "env", on("me@preferred-route.invalid"));
    assert!(tunnels.later_routes(Duration::ZERO).is_empty());

    tunnels.insert("m".into(), "env", on("me@later-route.invalid"));
    // A tunnel that only just came up is left alone.
    assert!(tunnels.later_routes(Duration::from_secs(60)).is_empty());
    let later = tunnels.later_routes(Duration::ZERO);
    assert_eq!(later.len(), 1);
    assert_eq!(
        later[0]
            .better
            .iter()
            .map(|dial| dial.target.as_str())
            .collect::<Vec<_>>(),
        ["me@preferred-route.invalid"]
    );
    let lease = tunnels.endpoint("m", "env", &saved, false).unwrap();
    assert!(tunnels.switch(&later[0], on("me@preferred-route.invalid")));
    assert!(
        !tunnels.is_current("m", &lease),
        "requests move to the new tunnel"
    );
    assert_eq!(
        tunnels.dialed("m").map(|dial| dial.target),
        Some("me@preferred-route.invalid".into())
    );
    // The tunnel it saw is gone, so a second switch from the same check is refused.
    assert!(!tunnels.switch(&later[0], on("me@preferred-route.invalid")));
}

/// A pipe that delivers its chunks and then stays open until `close` is dropped,
/// like a grandchild still holding ssh's stdout.
struct OpenPipe {
    chunks: std::collections::VecDeque<Vec<u8>>,
    close: std::sync::mpsc::Receiver<()>,
}
impl Read for OpenPipe {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        match self.chunks.pop_front() {
            Some(chunk) => {
                buffer[..chunk.len()].copy_from_slice(&chunk);
                Ok(chunk.len())
            }
            None => {
                let _ = self.close.recv();
                Ok(0)
            }
        }
    }
}
fn open_pipe(chunks: &[&[u8]]) -> (OpenPipe, std::sync::mpsc::Sender<()>) {
    let (close_send, close) = std::sync::mpsc::channel();
    let chunks = chunks.iter().map(|chunk| chunk.to_vec()).collect();
    (OpenPipe { chunks, close }, close_send)
}

#[test]
fn capture_keeps_partial_output_while_the_pipe_stays_open() {
    let (pipe, _held_open) = open_pipe(&[b"first line\n", b"Permission denied (publickey).\n"]);
    let started = Instant::now();
    let captured = capture(pipe);
    let text = captured.finish(Instant::now() + Duration::from_millis(300));
    assert_eq!(text, "first line\nPermission denied (publickey).\n");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "the grace period bounds the wait"
    );
}

#[test]
fn capture_returns_at_once_when_the_pipe_ends() {
    let (pipe, close) = open_pipe(&[b"{\"port\":3774}\n"]);
    let captured = capture(pipe);
    drop(close);
    let started = Instant::now();
    let text = captured.finish(Instant::now() + Duration::from_secs(30));
    assert_eq!(text, "{\"port\":3774}\n");
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn capture_keeps_only_the_newest_bytes() {
    let mut output = Vec::new();
    for _ in 0..40 {
        append_capped(&mut output, &[b'a'; 4096]);
    }
    append_capped(&mut output, b"last line\n");
    assert_eq!(output.len(), CAPTURE_LIMIT);
    assert!(output.ends_with(b"last line\n"));
    // A pipe that keeps writing after the snapshot never grows the buffer.
    let chunk = [b'x'; 4096];
    let chunks: Vec<&[u8]> = vec![&chunk[..]; 40];
    let (pipe, _held_open) = open_pipe(&chunks);
    let text = capture(pipe).finish(Instant::now() + Duration::from_millis(300));
    assert_eq!(text.len(), CAPTURE_LIMIT);
}

#[test]
fn setup_failure_never_shows_credentials_or_an_empty_reason() {
    let failure = setup_failure(
        Some(1),
        "me@host: Permission denied (publickey).\npassword=hunter2\nBearer abc\n",
    );
    assert_eq!(
        failure,
        "SSH setup failed: me@host: Permission denied (publickey)."
    );
    for secret in ["hunter2", "Bearer"] {
        assert!(!failure.contains(secret));
    }
    for empty in ["", "  \n", "token=abc\n"] {
        let failure = setup_failure(Some(255), empty);
        assert!(
            failure.contains("exit") && failure.contains("code 255"),
            "{failure}"
        );
        assert!(!failure.trim_end().ends_with(':'));
    }
    assert!(setup_failure(None, "").contains("stopped"));
}

#[test]
fn timeout_keeps_what_ssh_said_without_credentials() {
    let message = "SSH setup timed out. Check the host's network connection and try again.";
    assert_eq!(timeout_failure(message, ""), message);
    let failure = timeout_failure(message, "Installing host…\ntoken=abc\nwaiting for lock\n");
    assert_eq!(
        failure,
        format!("{message}\nInstalling host…\nwaiting for lock")
    );
}

#[test]
fn ssh_exit_255_with_unreachable_stderr_skips_extra_probe_wait() {
    // A probe would find this address reachable; ssh said otherwise, so none is made.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let primary = SshTarget {
        target: "fixture@127.0.0.1".into(),
        port: Some(listener.local_addr().unwrap().port()),
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("cmd");
        command
            .args([
                "/C",
                "echo ssh: connect to host 192.0.2.1 port 22: Connection timed out 1>&2 & exit /B 255",
            ])
            .stderr(Stdio::piped());
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("sh");
        command
            .args([
                "-c",
                "echo 'ssh: connect to host 192.0.2.1 port 22: Connection timed out' >&2; exit 255",
            ])
            .stderr(Stdio::piped());
        command
    };
    crate::hide_window_console(&mut command);
    let error = Tunnel::start_with_command(
        &primary,
        None,
        None,
        command,
        Some(Instant::now() + Duration::from_secs(60)),
    )
    .err()
    .expect("expected ssh exit 255 failure");
    assert!(error.contains("exit 255, host unreachable"), "{error}");
    assert!(error.contains("Connection timed out"), "{error}");
}

#[test]
fn stderr_unreachable_classification_and_bounded_connect_timeout() {
    use std::cell::Cell;

    for line in [
        "ssh: connect to host mini port 22: Connection timed out",
        "ssh: connect to host mini port 22: Operation timed out",
        "ssh: connect to host mini port 22: Connection refused",
        "ssh: Could not resolve hostname mini.local: No such host is known.",
        "ssh: connect to host 10.0.0.2 port 22: Network is unreachable",
    ] {
        assert_eq!(stderr_implies_unreachable(line), Some(false), "{line}");
        let probed = Cell::new(false);
        assert_eq!(
            resolve_exit_255_reachability(
                line,
                None,
                Some(Instant::now() + Duration::from_secs(10)),
                |_| {
                    probed.set(true);
                    Some(true)
                },
            ),
            Some(false)
        );
        assert!(
            !probed.get(),
            "unreachable stderr must skip extra reachability probe"
        );
    }
    for auth_or_other in [
        "me@mini: Permission denied (publickey).",
        "Host key verification failed.",
        "",
    ] {
        assert_eq!(
            stderr_implies_unreachable(auth_or_other),
            None,
            "{auth_or_other}"
        );
    }

    // Reusing an earlier dial probe result avoids a duplicate probe on auth refusal.
    let probed = Cell::new(false);
    assert_eq!(
        resolve_exit_255_reachability(
            "me@mini: Permission denied (publickey).",
            Some(true),
            Some(Instant::now() + Duration::from_secs(10)),
            |_| {
                probed.set(true);
                Some(false)
            },
        ),
        Some(true)
    );
    assert!(!probed.get());

    // Without stderr/dial evidence, auth refusal still probes while budget remains,
    // and skips once the reconnect deadline has elapsed.
    let probed = Cell::new(false);
    assert_eq!(
        resolve_exit_255_reachability(
            "me@mini: Permission denied (publickey).",
            None,
            Some(Instant::now() + Duration::from_secs(10)),
            |_| {
                probed.set(true);
                Some(true)
            },
        ),
        Some(true)
    );
    assert!(probed.get());

    let probed = Cell::new(false);
    assert_eq!(
        resolve_exit_255_reachability(
            "me@mini: Permission denied (publickey).",
            None,
            Some(Instant::now() - Duration::from_millis(1)),
            |_| {
                probed.set(true);
                Some(true)
            },
        ),
        None
    );
    assert!(!probed.get());

    assert_eq!(connect_timeout_secs_from(Duration::ZERO), 1);
    assert_eq!(connect_timeout_secs_from(Duration::from_millis(250)), 1);
    assert_eq!(connect_timeout_secs_from(Duration::from_millis(4200)), 5);
    assert_eq!(connect_timeout_secs_from(Duration::from_secs(15)), 15);
    assert_eq!(connect_timeout_secs_from(Duration::from_secs(30)), 15);

    let target = SshTarget {
        target: "me@host".into(),
        port: None,
        remote_port: 3774,
        alternate: None,
        host_key_alias: None,
        identity_file: None,
    };
    let args: Vec<String> = command_with_keepalive_and_timeout(&target, false, 15, 6)
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert!(args.contains(&"ConnectTimeout=6".to_string()), "{args:?}");
}
