#[test]
fn social_peer_authority_requires_a_stable_host_reachable_endpoint_before_enrollment() {
    for endpoint in [
        "ssh://fixture@host:3774",
        "http://remote-host:3774",
        "https://user:secret@host",
        "https://host/path",
        "https://host?key=secret",
    ] {
        assert!(super::social_peer_endpoint(endpoint).is_err());
    }
    for endpoint in [
        "https://host.example",
        "http://127.0.0.1:3774",
        "http://localhost:3774",
    ] {
        assert_eq!(super::social_peer_endpoint(endpoint).unwrap(), endpoint);
    }
}
#[test]
fn window_rpc_outlives_stream_detach_and_closes_with_its_window() {
    use crate::host_ws::tests::{accept, hello, next, result, Server};
    let (seen, received) = std::sync::mpsc::sync_channel(1);
    let (respond, response) = tokio::sync::oneshot::channel();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["models.list", "sessions.list"], "host.1").await;
        let first = next(&mut socket).await;
        assert_eq!(first["method"], "models.list");
        seen.send(()).unwrap();
        response.await.unwrap();
        result(
            &mut socket,
            &first,
            serde_json::json!({"models": {}, "errors": {}}),
        )
        .await;
        let _second = next(&mut socket).await;
        seen.send(()).unwrap();
        // Allow the real window-close path to cancel this pending read.
        use futures_util::StreamExt;
        while socket.next().await.is_some() {}
    });
    let state = super::RemoteConnections::default();
    let route = server.route();
    let label = "main";
    let hold = || state.window_requests.begin(&state.ws, "machine.1", label);
    let first_hold = hold();
    let second_hold = hold();
    let owner = first_hold.owner.clone();
    assert_eq!(owner, second_hold.owner);
    state
        .ws
        .attach(&route, label, std::sync::Arc::new(|_| {}))
        .unwrap();
    let request = |method, params| {
        state
            .ws
            .begin_request(&route, &owner, method, params, Default::default())
            .unwrap()
    };
    let one = request("models.list", serde_json::json!({}));
    received
        .recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
    state
        .window_requests
        .detach_stream(&state.ws, "machine.1", label);
    respond.send(()).unwrap();
    assert_eq!(
        one.wait().unwrap().result,
        serde_json::json!({"models": {}, "errors": {}})
    );
    drop(first_hold);
    let two = request("sessions.list", serde_json::json!({"projectId":"p"}));
    received
        .recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
    state.detach_window(label);
    assert!(two.wait().is_err());
}

#[test]
fn window_rpc_retires_its_socket_after_detach_and_last_request() {
    use crate::host_ws::tests::{accept, hello, next, result, Server};
    use futures_util::StreamExt;
    let (closed, received) = std::sync::mpsc::channel();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["sessions.list"], "host.1").await;
        let request = next(&mut socket).await;
        result(&mut socket, &request, serde_json::json!([])).await;
        while matches!(socket.next().await, Some(Ok(frame)) if !frame.is_close()) {}
        let _ = closed.send(());
    });
    let state = super::RemoteConnections::default();
    let hold = || state.window_requests.begin(&state.ws, "machine.1", "main");
    let one = hold();
    let two = hold();
    let route = server.route();
    state
        .ws
        .attach(&route, "main", std::sync::Arc::new(|_| {}))
        .unwrap();
    let reply = state
        .ws
        .request(
            &route,
            &one.owner,
            "sessions.list",
            serde_json::json!({"projectId":"p"}),
            Default::default(),
        )
        .unwrap();
    state
        .window_requests
        .detach_stream(&state.ws, "machine.1", "main");
    drop(one);
    assert!(reply.disclose().is_ok());
    assert!(received.try_recv().is_err());
    drop(two);
    received
        .recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
}

#[test]
fn search_replace_rpc_deadline_outlasts_per_file_publication() {
    assert_eq!(
        super::rpc_timeout(
            "workspace.run",
            &serde_json::json!({"command":"replace_project"})
        ),
        std::time::Duration::from_secs(1800),
    );
    assert_eq!(
        super::rpc_operation(
            "workspace.run",
            &serde_json::json!({"command":"replace_project"})
        ),
        "workspace.run:replace_project",
    );
}

#[test]
fn public_device_reply_retirement_preserves_post_effect_unknown_classification() {
    use crate::host_ws::tests::{accept, hello, next, result, Server};
    for (method, params, value, effect) in [
        (
            "devices.action",
            serde_json::json!({"deviceId":"device","leaseId":"original-lease","requestId":"original-action","action":{"type":"home"}}),
            serde_json::json!("accepted"),
            true,
        ),
        (
            "devices.capture",
            serde_json::json!({"deviceId":"device"}),
            serde_json::json!({"mime":"image/png","base64":"AAAA","capturedAt":"now"}),
            true,
        ),
        (
            "devices.setup",
            serde_json::json!({"agentAccess":false}),
            serde_json::json!({"running":false,"installed":true,"agentInstalled":false,"platform":"win32","platforms":[]}),
            true,
        ),
        (
            "devices.stop",
            serde_json::json!({}),
            serde_json::json!({"running":false,"installed":true,"agentInstalled":false,"platform":"win32","platforms":[]}),
            true,
        ),
        (
            "devices.preview.mobile.start",
            serde_json::json!({"projectId":"project","requestId":"preview-request","deviceId":"device","url":"exp://127.0.0.1:8081"}),
            serde_json::json!({"id":"preview","requestId":"preview-request","deviceId":"device","state":"ready","stages":[],"verification":"launch-only","updatedAt":"now"}),
            true,
        ),
        (
            "devices.preview.mobile.status",
            serde_json::json!({"projectId":"project","requestId":"preview-request"}),
            serde_json::json!({"id":"preview","requestId":"preview-request","deviceId":"device","state":"ready","stages":[],"verification":"launch-only","updatedAt":"now"}),
            false,
        ),
        (
            "devices.preview.impact",
            serde_json::json!({"projectId":"project"}),
            serde_json::json!({"activeCount":0,"owned":[],"otherActiveCount":0}),
            false,
        ),
        (
            "devices.list",
            serde_json::json!({}),
            serde_json::json!({"devices":[],"errors":[]}),
            false,
        ),
    ] {
        let server = Server::spawn(move |listener| async move {
            let mut socket = accept(&listener).await;
            hello(&mut socket, &[method], "host.1").await;
            let request = next(&mut socket).await;
            result(&mut socket, &request, value).await;
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        });
        let route = super::NativeRoute::new(
            "machine.1",
            "host.1",
            &server.endpoint,
            "secret-native-token",
            "principal",
        )
        .unwrap();
        let broker = super::HostWsBroker::default();
        let reply = broker
            .request(
                &route,
                "device-panel",
                method,
                params,
                super::RequestOptions {
                    request_id: Some("device-panel.request".into()),
                    ..super::RequestOptions::default()
                },
            )
            .unwrap();
        let generation = reply.generation;
        let ipc_reply = reply.clone();
        let route_reply = reply.clone();
        let (_value, guard) = reply.into_guarded_result();
        broker.detach("device-panel");
        let error = super::check_remote_reply(&guard, method).unwrap_err();
        assert_eq!(
            error.contains("operation outcome is unknown"),
            effect,
            "{method}: {error}"
        );
        // Exercise the typed IPC path too. A real resource failure retains
        // its original identity; a final saved-route failure receives only
        // the known envelope identity, never a fabricated command receipt.
        for (reply, route_changed) in [(ipc_reply, false), (route_reply, true)] {
            let error = super::disclose_public_reply(
                reply,
                method,
                Some("device-panel.request".into()),
                None,
                |reply| {
                    if route_changed {
                        Err(super::WsFailure::local(
                            "RPC_WS_ROUTE_CHANGED",
                            "Saved route changed after the Host accepted the request",
                        ))
                    } else {
                        reply.disclose()
                    }
                },
            )
            .unwrap_err();
            assert_eq!(error.uncertain, effect, "{method}: {error}");
            assert!(!error.unsupported, "{method}: {error}");
            assert_eq!(error.generation, Some(generation));
            assert_eq!(error.request_id.as_deref(), Some("device-panel.request"));
            assert!(error.command_id.is_none());
        }
        broker.shutdown();
    }
}
#[test]
fn device_http_outcomes_preserve_admitted_uncertainty_without_reclassifying_denials() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::{net::TcpListener, sync::mpsc, thread, time::Duration};

    let unknown = br#"{"error":"authority expired","code":"HOST_DEVICE_OPERATION_UNCONFIRMED","delivery":"unknown"}"#;
    let denied = br#"{"error":"authorization denied"}"#;
    let malformed = b"{broken";
    let mut cases = vec![
        ("devices.setup", 400, unknown.to_vec(), 0, "unknown"),
        ("devices.stop", 401, unknown.to_vec(), 0, "unknown"),
        (
            "devices.preview.mobile.start",
            403,
            unknown.to_vec(),
            0,
            "unknown",
        ),
        ("devices.capture", 400, unknown.to_vec(), 0, "unknown"),
        ("devices.setup", 401, denied.to_vec(), 0, "auth"),
        ("devices.stop", 403, denied.to_vec(), 0, "auth"),
        (
            "devices.setup",
            400,
            br#"{"error":"choose agentAccess"}"#.to_vec(),
            0,
            "rejected",
        ),
        (
            "devices.preview.mobile.start",
            400,
            br#"{"error":"preview busy","delivery":"not-sent"}"#.to_vec(),
            0,
            "rejected",
        ),
        ("devices.status", 401, unknown.to_vec(), 0, "auth"),
        (
            "projects.list",
            401,
            br#"{"error":"Device credential is invalid or revoked"}"#.to_vec(),
            0,
            "auth",
        ),
        (
            "sessions.queue.get",
            403,
            br#"{"error":"Unsupported request origin or route"}"#.to_vec(),
            0,
            "route",
        ),
        (
            "devices.setup",
            403,
            br#"{"error":"Unsupported request origin or route"}"#.to_vec(),
            0,
            "route",
        ),
        (
            "devices.preview.mobile.status",
            400,
            unknown.to_vec(),
            0,
            "rejected",
        ),
        (
            "devices.preview.impact",
            400,
            unknown.to_vec(),
            0,
            "rejected",
        ),
        (
            "devices.setup",
            400,
            br#"{"error":"unconfirmed","code":"HOST_DEVICE_OPERATION_UNCONFIRMED"}"#.to_vec(),
            0,
            "rejected",
        ),
        (
            "devices.setup",
            400,
            br#"{"error":"unconfirmed","delivery":"unknown"}"#.to_vec(),
            0,
            "rejected",
        ),
        ("devices.capture", 200, malformed.to_vec(), 0, "unknown"),
        ("devices.setup", 401, malformed.to_vec(), 0, "unknown"),
        (
            "devices.stop",
            200,
            br#"{"result":true}"#.to_vec(),
            8,
            "unknown",
        ),
        ("devices.status", 200, malformed.to_vec(), 0, "invalid"),
    ];
    cases.push((
        "devices.setup",
        400,
        vec![b'x'; super::MAX_RESPONSE_BYTES as usize + 1],
        0,
        "unknown",
    ));

    for (method, status, body, extra_length, expected) in cases {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let (finished, wait_finished) = mpsc::channel();
        let server = thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            let (mut stream, _) = loop {
                match listener.accept() {
                    Ok(connection) => break connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(std::time::Instant::now() < deadline, "No HTTP request");
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(error) => panic!("HTTP fixture failed: {error}"),
                }
            };
            // BSD/macOS accept() inherits O_NONBLOCK from the listener; the
            // timeouts below only apply to a blocking stream.
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            stream
                .set_write_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert_eq!(first.trim_end(), "POST /rpc HTTP/1.1");
            let mut size = None;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(length) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    size = Some(length.trim().parse::<usize>().unwrap());
                }
            }
            let mut request = vec![0; size.unwrap()];
            reader.read_exact(&mut request).unwrap();
            let request: serde_json::Value = serde_json::from_slice(&request).unwrap();
            assert_eq!(request["method"], method);
            assert_eq!(request["environmentId"], "fixture-env");
            write!(
                stream,
                "HTTP/1.1 {status} Fixture\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len() + extra_length
            )
            .unwrap();
            // An oversized body may legitimately close at the bounded read.
            let _ = stream.write_all(&body);
            let _ = stream.flush();
            drop(reader);
            drop(stream);
            wait_finished.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(
                listener.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock,
                "A device HTTP request was replayed"
            );
        });
        let error = super::rpc_timed(
            &endpoint,
            None,
            "fixture-token",
            Some("fixture-env"),
            method,
            serde_json::json!({}),
            Duration::from_secs(4),
        )
        .unwrap_err();
        finished.send(()).unwrap();
        server.join().unwrap();
        assert_eq!(
            error.contains("[RPC_DEVICE_OUTCOME_UNKNOWN]"),
            expected == "unknown",
            "{method}/{status}: {error}"
        );
        assert_eq!(
            error.contains("[RPC_AUTHORIZATION]"),
            expected == "auth",
            "{method}/{status}: {error}"
        );
        assert_eq!(
            error.contains("[RPC_ROUTE_REJECTED]"),
            expected == "route",
            "{method}/{status}: {error}"
        );
        if expected == "auth" {
            assert!(
                error.contains("pair it again") && !error.contains("access scope"),
                "{error}"
            );
        }
        if expected == "rejected" {
            assert!(error.starts_with("Host rejected request:"), "{error}");
        }
        if expected == "invalid" {
            assert_eq!(error, "Invalid host response");
        }
        if expected == "unknown" {
            assert!(error.contains("Do not repeat the request"));
        }
    }
}

#[test]
fn compatibility_deadline_expiry_rejects_before_any_http_connection() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let error = super::rpc_until(
        &endpoint,
        None,
        "fixture",
        Some("env"),
        "projects.list",
        serde_json::json!({}),
        std::time::Instant::now() - std::time::Duration::from_secs(1),
    )
    .unwrap_err();
    assert!(error.contains("deadline"));
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn oversized_canonical_writes_select_http_before_dispatch_and_keep_body_identities() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::{
        net::TcpListener,
        thread,
        time::{Duration, Instant},
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let machine = super::StoredMachine {
        id: "large-write.host".into(),
        name: "Host".into(),
        endpoint: format!("http://{}", listener.local_addr().unwrap()),
        environment_id: "large-write.env".into(),
        token: "paired-owner".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    let requests = [
        (
            "files.write",
            serde_json::json!({"projectId":"project.1", "path":"file.txt",
                "expected":"a".repeat(600 * 1024), "content":"b".repeat(600 * 1024)}),
        ),
        (
            "commands.dispatch",
            serde_json::json!({"type":"send", "commandId":"original.command.1",
                "sessionId":"session.1", "text":"a".repeat(1024 * 1024)}),
        ),
    ];
    let state = super::RemoteConnections::default();
    state.observe_ws_capability(
        &machine,
        &serde_json::json!({
            "environmentId":machine.environment_id, "capabilities":["transport.ws.v2"],
        }),
    );
    assert!(state.ws_enabled(&machine));
    for (method, params) in &requests {
        assert!(crate::host_ws::HostWsBroker::supports_method(method));
        assert!(!state.ws_request_compatible(&machine, method, params));
    }
    let expected = requests.clone();
    let server = thread::spawn(move || {
        for (method, params) in expected {
            let until = Instant::now() + Duration::from_secs(5);
            let (mut stream, _) = loop {
                match listener.accept() {
                    Ok(stream) => break stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(
                            Instant::now() < until,
                            "HTTP compatibility request was not sent"
                        );
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(error) => panic!("fixture accept failed: {error}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert_eq!(first.trim_end(), "POST /rpc HTTP/1.1");
            let mut size = None;
            let mut authorized = false;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if let Some(value) = lower.strip_prefix("content-length:") {
                    size = Some(value.trim().parse::<usize>().unwrap());
                }
                if lower.starts_with("authorization:") {
                    authorized = line.trim_end().ends_with("Bearer paired-owner");
                }
            }
            assert!(authorized);
            let size = size.unwrap();
            assert!(size > 1024 * 1024 && size < 16 * 1024 * 1024);
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                payload,
                serde_json::json!({"version":1,"environmentId":"large-write.env","method":method,"params":params})
            );
            let body = r#"{"result":{"saved":true}}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            stream.flush().unwrap();
        }
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    });
    for (method, params) in requests {
        // This is the same untouched HTTP arm used after compatibility
        // preflight rejects a frame, with no synthetic new request identity.
        assert_eq!(
            super::machine_rpc(&state, &machine, method, params, false).unwrap(),
            serde_json::json!({"saved":true})
        );
    }
    server.join().unwrap();
}

#[test]
fn ws_capability_is_bound_to_authenticated_identity_and_native_route() {
    let state = super::RemoteConnections::default();
    let machine = super::StoredMachine {
        id: "machine.ws".into(),
        name: "Host".into(),
        endpoint: "https://example.org".into(),
        environment_id: "host.ws".into(),
        token: "native-token".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    assert!(!state.ws_enabled(&machine));
    state.observe_ws_capability(
        &machine,
        &serde_json::json!({"environmentId":"wrong.host","capabilities":["transport.ws.v2"]}),
    );
    assert!(!state.ws_enabled(&machine));
    state.observe_ws_capability(
        &machine,
        &serde_json::json!({"environmentId":"host.ws","capabilities":["transport.ws.read.v2"]}),
    );
    assert!(state.ws_enabled(&machine));
    let mut renamed = machine.clone();
    renamed.name = "Renamed".into();
    assert!(state.ws_enabled(&renamed));
    let mut new_principal = machine.clone();
    new_principal.token = "replacement-token".into();
    assert!(!state.ws_enabled(&new_principal));
    assert!(!state.ws_enabled(&machine));
}

#[test]
fn old_http_host_without_ws_capability_stays_on_compatibility_transport() {
    let state = super::RemoteConnections::default();
    let machine = super::StoredMachine {
        id: "old.host".into(),
        name: "Old Host".into(),
        endpoint: "http://127.0.0.1:9".into(),
        environment_id: "old.env".into(),
        token: "native-token".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    state.observe_ws_capability(
        &machine,
        &serde_json::json!({"environmentId":"old.env","capabilities":["rpc.v1"]}),
    );
    assert!(!state.ws_enabled(&machine));
    assert!(super::HostWsBroker::supports_method("projects.list"));
    assert!(!super::HostWsBroker::supports_method("arbitrary.unknown"));
}

#[test]
fn authenticated_subset_ws_capabilities_are_recognized_from_the_native_registry() {
    let machine = super::StoredMachine {
        id: "subset.host".into(),
        name: "Subset Host".into(),
        endpoint: "https://example.org".into(),
        environment_id: "subset.env".into(),
        token: "native-token".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    for capability in [
        "transport.ws.sessions.v2",
        "transport.ws.health.v2",
        "transport.ws.terminals.v2",
        "transport.ws.git.v2",
        "transport.ws.notes.v2",
        "transport.ws.files.v2",
        "transport.ws.queue.v2",
        "transport.ws.streams.v2",
        "transport.ws.stewards.v2",
        "transport.ws.crews.v2",
        "transport.ws.read.v2",
        "transport.ws.v2",
    ] {
        let state = super::RemoteConnections::default();
        state.observe_ws_capability(
            &machine,
            &serde_json::json!({"environmentId":"subset.env","capabilities":[capability]}),
        );
        assert!(state.ws_enabled(&machine), "{capability}");
        let mut changed = machine.clone();
        changed.token = "other-principal".into();
        assert!(!state.ws_enabled(&changed), "{capability}");
    }
}

#[test]
fn unknown_subset_discovery_keeps_http_without_opening_or_reconnecting_a_socket() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let machine = super::StoredMachine {
        id: "unknown.host".into(),
        name: "Unknown Host".into(),
        endpoint: format!("http://{}", listener.local_addr().unwrap()),
        environment_id: "unknown.env".into(),
        token: "native-token".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    let state = super::RemoteConnections::default();
    for capabilities in [
        serde_json::json!(["transport.ws.unregistered.v2"]),
        serde_json::json!(["transport.ws.sessions.v999"]),
        serde_json::json!(["sessions.list"]),
        serde_json::json!(["rpc.v1"]),
        serde_json::json!([]),
        serde_json::Value::Null,
    ] {
        state.observe_ws_capability(&machine,&serde_json::json!({"environmentId":"unknown.env","capabilities":capabilities,"methods":["sessions.list","projects.list"]}));
        assert!(!state.ws_enabled(&machine));
    }
    // A later descriptor removing all known families also retires the old
    // discovery decision; it cannot schedule a replacement connection.
    state.observe_ws_capability(&machine,&serde_json::json!({"environmentId":"unknown.env","capabilities":["transport.ws.sessions.v2"]}));
    assert!(state.ws_enabled(&machine));
    state.observe_ws_capability(&machine,&serde_json::json!({"environmentId":"unknown.env","capabilities":["transport.ws.future.v2"]}));
    assert!(!state.ws_enabled(&machine));
    let until = std::time::Instant::now() + std::time::Duration::from_millis(100);
    while std::time::Instant::now() < until {
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[test]
fn refused_tunnel_recovery_preserves_the_original_command() {
    let command = serde_json::json!({
        "type": "send", "commandId": "original", "sessionId": "remote", "text": "hello"
    });
    let mut attempts = Vec::new();
    let mut deliveries = Vec::new();
    let receipt = super::with_refused_tunnel_retry(true, || {
        attempts.push(command.clone());
        if attempts.len() == 1 {
            return Err(super::CONNECTION_REFUSED.to_owned());
        }
        deliveries.push(command.clone());
        Ok(serde_json::json!({"commandId": command["commandId"]}))
    })
    .unwrap();
    assert_eq!(receipt["commandId"], "original");
    assert_eq!(attempts, vec![command.clone(), command.clone()]);
    assert_eq!(deliveries, vec![command]);
}

#[test]
fn refused_tunnel_recovery_is_bounded_and_respects_reconnect_policy() {
    for (allow, expected) in [(true, 2), (false, 1)] {
        let mut attempts = 0;
        let result: Result<(), String> = super::with_refused_tunnel_retry(allow, || {
            attempts += 1;
            Err(super::CONNECTION_REFUSED.to_owned())
        });
        assert_eq!(result.unwrap_err(), super::CONNECTION_REFUSED);
        assert_eq!(attempts, expected);
    }
}

#[test]
fn ambiguous_or_authorization_failures_never_replay_a_command() {
    for error in [
        "The host request did not complete [RPC_HOST_UNAVAILABLE] (commands.dispatch).",
        "The host request did not complete [RPC_TIMEOUT] (commands.dispatch).",
        "Host rejected request [RPC_AUTHORIZATION] (commands.dispatch).",
        "Machine is unreachable. No active SSH tunnel.",
        "Host is not running on the machine. Start bycoda Host there, then reconnect.",
    ] {
        let mut deliveries = 0;
        let result: Result<(), String> = super::with_refused_tunnel_retry(true, || {
            deliveries += 1;
            Err(error.to_owned())
        });
        assert_eq!(result.unwrap_err(), error);
        assert_eq!(deliveries, 1, "{error}");
    }
}

#[test]
fn a_tunnel_host_refusal_keeps_an_ambiguous_request_outcome_unknown() {
    let reset = "The host request did not complete [RPC_HOST_UNAVAILABLE] (commands.dispatch). Reconnect before retrying an action; its outcome is unknown.";
    for ambiguous in [
        reset,
        "The host request did not complete [RPC_TIMEOUT] (commands.dispatch).",
        "The host request did not complete [RPC_PROTOCOL] (commands.dispatch).",
        "The host request did not complete [RPC_CONNECTION_INTERRUPTED] (commands.dispatch).",
    ] {
        let message = super::host_not_running_failure(ambiguous);
        assert!(
            message.starts_with("Host is not running on the machine."),
            "{message}"
        );
        assert!(message.contains("its outcome is unknown"), "{message}");
    }
    for unsent in [
        "The host request did not complete [RPC_DNS] (commands.dispatch).",
        "The host request did not complete [RPC_PROXY] (commands.dispatch).",
    ] {
        assert_eq!(
            super::host_not_running_failure(unsent),
            "Host is not running on the machine. Start bycoda Host there, then reconnect."
        );
    }
}

// Regression for #1853: a live but silent tunnel times out or cuts requests instead of
// refusing them, and only "Machine is unreachable" used to probe it.
#[test]
fn timed_out_or_cut_requests_probe_the_tunnel() {
    for silent in [
        "RPC_TIMEOUT",
        "RPC_HOST_UNAVAILABLE",
        "RPC_CONNECTION_INTERRUPTED",
    ] {
        let error = format!("The host request did not complete [{silent}] (projects.list).");
        assert!(super::tunnel_may_be_silent(&error), "{error}");
    }
    for other in [
        "The host request did not complete [RPC_DNS] (projects.list).",
        "The host request did not complete [RPC_PROTOCOL] (projects.list).",
        "Host is not running on the machine. Start bycoda Host there, then reconnect.",
    ] {
        assert!(!super::tunnel_may_be_silent(other), "{other}");
    }
}

#[test]
fn a_host_that_accepts_a_command_then_disconnects_is_not_sent_it_again() {
    use std::io::{BufRead, BufReader};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::{net::TcpListener, thread, time::Duration};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let done = Arc::new(AtomicBool::new(false));
    let server_done = done.clone();
    let server = thread::spawn(move || {
        let mut delivered = Vec::new();
        while !server_done.load(Ordering::SeqCst) {
            let (stream, _) = match listener.accept() {
                Ok(pair) => pair,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                }
                Err(error) => panic!("{error}"),
            };
            // Accepted sockets can inherit the listener's nonblocking mode
            // on macOS; the fixture parses its HTTP request synchronously.
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream);
            let mut size = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    size = value.trim().parse::<usize>().unwrap();
                }
            }
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            delivered.push(serde_json::from_slice::<Value>(&body).unwrap());
            // The host accepted the body, but its acknowledgement is lost.
            // Closing this stream must leave the command for receipt recovery.
        }
        delivered
    });
    let command = json!({"type": "send", "commandId": "lost-receipt", "sessionId": "remote"});
    let result = super::with_refused_tunnel_retry(true, || {
        super::rpc(
            &endpoint,
            "fixture",
            Some("env"),
            "commands.dispatch",
            command.clone(),
        )
    });
    done.store(true, Ordering::SeqCst);
    let delivered = server.join().unwrap();
    assert!(result.unwrap_err().contains("RPC_HOST_UNAVAILABLE"));
    assert_eq!(delivered.len(), 1);
    assert_eq!(delivered[0]["params"], command);
}

// #1845: a request sent over HTTP first because the WS lane keeps failing goes back to the
// lane only when HTTP proves it never ran: a refused connection (Host restarting) or a
// WS-only method such as `work.compose` that has no HTTP owner route.
#[test]
fn http_failures_that_prove_the_host_never_ran_the_request_go_back_to_the_ws_lane() {
    use std::io::{BufRead, BufReader};
    use std::{net::TcpListener, thread};

    let refused = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", listener.local_addr().unwrap())
    };
    let error =
        super::rpc(&refused, "fixture", Some("env"), "work.compose", json!({})).unwrap_err();
    assert!(super::http_never_reached_owner(&error), "{error}");

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        for answer in ["Unsupported host method", "Workspace is busy"] {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let mut size = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    size = value.trim().parse::<usize>().unwrap();
                }
            }
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let body = json!({ "error": answer }).to_string();
            write!(
                reader.get_mut(),
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let unsupported =
        super::rpc(&endpoint, "fixture", Some("env"), "work.compose", json!({})).unwrap_err();
    assert!(
        super::http_never_reached_owner(&unsupported),
        "{unsupported}"
    );
    // A Host that ran the method and refused it is a definitive answer, not a miss.
    let refusal =
        super::rpc(&endpoint, "fixture", Some("env"), "work.compose", json!({})).unwrap_err();
    assert!(!super::http_never_reached_owner(&refusal), "{refusal}");
    server.join().unwrap();
}

#[test]
fn request_results_belong_to_the_original_saved_route() {
    let started = saved("route", "me@original");
    let mut current = started.clone();
    current.name = "Renamed".into();
    assert!(same_request_route(&started, &current));
    current.endpoint = "https://replacement.test".into();
    assert!(!same_request_route(&started, &current));
    let mut current = started.clone();
    current.token.push_str("-rotated");
    assert!(!same_request_route(&started, &current));
    let mut current = started.clone();
    current.ssh.as_mut().unwrap().target = "me@replacement".into();
    assert!(!same_request_route(&started, &current));
    let mut current = started.clone();
    current.environment_id.push_str("-replacement");
    assert!(!same_request_route(&started, &current));
}
#[test]
fn conversation_machine_requests_do_not_use_a_stale_saved_ssh_endpoint() {
    let state = super::RemoteConnections::default();
    let mut machine = saved("mac", "me@192.168.1.20");
    machine.endpoint = "http://127.0.0.1:1".to_owned();
    let error = super::machine_rpc(
        &state,
        &machine,
        "devices.status",
        serde_json::json!({}),
        false,
    )
    .unwrap_err();
    assert_eq!(error, "Machine is unreachable. No active SSH tunnel.");
}
#[test]
fn transport_diagnostics_identify_timeouts_without_echoing_secrets() {
    let error = ureq::Error::from(std::io::Error::new(
        std::io::ErrorKind::TimedOut,
        "https://user:secret@host/?token=secret",
    ));
    let ureq::Error::Transport(error) = error else {
        panic!("Expected transport error")
    };
    let message = super::rpc_transport_failure(&error, "devices.status");
    assert!(message.contains("RPC_TIMEOUT"));
    assert!(message.contains("devices.status"));
    assert!(!message.contains("secret"));
    for method in [
        "devices.preflight",
        "devices.preview",
        "devices.preview.status",
    ] {
        assert!(super::supported_remote_method(method));
    }
}
#[test]
fn interrupted_diagnostics_include_only_known_actions_and_no_credentials() {
    let params =
        serde_json::json!({"command":"read_text_file","path":"secret-path","token":"secret"});
    let operation = super::rpc_operation("workspace.run", &params);
    assert_eq!(operation, "workspace.run:read_text_file");
    assert_eq!(
        super::rpc_operation("workspace.run", &serde_json::json!({"command":"secret"})),
        "workspace.run"
    );
    let error = ureq::Error::from(std::io::Error::new(
        std::io::ErrorKind::ConnectionReset,
        "https://user:secret@host",
    ));
    let ureq::Error::Transport(error) = error else {
        panic!("Expected transport error")
    };
    let message = super::rpc_transport_failure(&error, &operation);
    assert!(message.contains("RPC_HOST_UNAVAILABLE"));
    assert!(message.contains("read_text_file"));
    assert!(!message.contains("secret"));
}
#[test]
fn shared_session_queue_methods_reach_the_host() {
    // Hosts advertise sessions.queue, so the native bridge must pass through
    // every operation used to restore, edit, claim and acknowledge the queue.
    for method in [
        "sessions.queue.get",
        "sessions.queue.change",
        "sessions.queue.claim",
        "sessions.queue.finish",
        "sessions.queue.lease",
        "sessions.queue.release",
        "sessions.runLease",
    ] {
        assert!(super::supported_remote_method(method), "{method}");
    }
    assert!(!super::supported_remote_method("sessions.queue"));
    assert!(!super::supported_remote_method("sessions.queue.delete"));
    assert!(!super::supported_remote_method("sessions.queue.clear"));
}

#[test]
fn crew_work_operations_are_forwarded() {
    for method in [
        "crews.start",
        "crews.pause",
        "crews.resume",
        "crews.stop",
        "crews.deleteRun",
    ] {
        assert!(super::supported_remote_method(method), "{method}");
    }
    assert!(!super::supported_remote_method("crews.deleteAll"));
}
#[test]
fn host_tools_methods_are_allowed_but_unknown_methods_are_not() {
    for method in [
        "mcp.config.call",
        "mcp.projectCredentials.status",
        "mcp.projectCredentials.set",
        "mcp.projectCredentials.clear",
        "mcp.hub.loading.get",
        "mcp.hub.servers",
        "mcp.hub.probe",
        "mcp.hub.loading.set",
        "mcp.oauth.start",
        "mcp.oauth.complete",
        "mcp.oauth.cancel",
        "mcp.oauth.status",
        "mcp.oauth.signOut",
        "mcp.tokens.create",
        "mcp.tokens.list",
        "mcp.tokens.revoke",
        "browser.claim",
        "browser.close",
        "browser.frame",
        "browser.input",
        "browser.open",
        "browser.resize",
        "browser.release",
        "browser.status",
        "browser.setup",
        "browser.annotation.start",
        "browser.annotation.hover",
        "browser.annotation.select",
        "browser.annotation.clear",
        "browser.annotation.read",
        "browser.annotation.cancel",
        "devServers.list",
        "automations.preview",
        "devServers.details",
        "devServers.start",
        "devServers.stop",
        "devServers.kill",
        "devServers.restart",
        "devServers.logs",
        "devServers.openExternal",
        "devServers.linkTarget",
        "devServers.tunnelAccess",
        "devServers.setTunnelAccess",
        "terminals.list",
        "terminals.create",
        "terminals.read",
        "terminals.write",
        "terminals.resize",
        "terminals.interrupt",
        "terminals.close",
        "runtimeLogs.read",
        "runtimeLogs.sources",
        "runtimeLogs.monitors.list",
        "runtimeLogs.monitors.start",
        "runtimeLogs.monitors.stop",
        "resources.read",
        "devices.status",
        "devices.setup",
        "devices.start",
        "devices.stop",
        "devices.list",
        "devices.paired",
        "devices.revokeOther",
        "devices.setManagement",
        "devices.setFileAccess",
        "host.access.read",
        "devices.boot",
        "devices.capture",
        "devices.action",
        "mobile.access.status",
        "mobile.access.enable",
        "mobile.access.disable",
        "desktop.access.status",
        "desktop.access.setEnabled",
        "desktop.nearby.list",
        "desktop.nearby.answer",
        "tunnels.status",
        "tunnels.start",
        "tunnels.stop",
        "tunnels.credential",
        "tunnels.phones",
        "devices.bindProofKey",
        "mobile.pairing.create",
        "mobile.pairing.status",
        "mobile.pairing.cancel",
    ] {
        assert!(super::supported_remote_method(method), "{method}");
    }
    assert!(!super::supported_remote_method("browser.execute"));
    assert!(!super::supported_remote_method("mcp.tokens.update"));
    assert!(!super::supported_remote_method("mcp.tokens.read"));
    assert!(!super::supported_remote_method("removed.feature"));
    assert!(!super::supported_remote_method("devices.exec"));
    assert!(!super::supported_remote_method("terminals.exec"));
    assert!(!super::supported_remote_method("removed.pr-feature"));
    assert!(!super::supported_remote_method("resources.delete"));
    assert!(!super::supported_remote_method("mobile.pairing.redeem"));
}

#[test]
fn ignored_file_search_shares_reads_without_logging_the_file_hint() {
    let params = serde_json::json!({
        "command": "find_ignored_file",
        "args": {"cwd": "/private", "hint": "nested/private.txt"}
    });
    assert!(super::shareable_remote_read("workspace.run", &params));
    assert_eq!(
        super::rpc_operation("workspace.run", &params),
        "workspace.run:find_ignored_file"
    );
}

#[test]
fn sharing_never_serializes_writes_behind_a_read() {
    for method in [
        "mobile.access.enable",
        "mobile.pairing.create",
        "mobile.pairing.cancel",
    ] {
        assert!(!super::shareable_remote_read(
            method,
            &serde_json::json!({})
        ));
    }
    assert!(super::shareable_remote_read(
        "git.index",
        &serde_json::json!({"projectId":"p"})
    ));
    assert!(super::shareable_remote_read(
        "git.fileDiff",
        &serde_json::json!({"projectId":"p","path":"a.txt"})
    ));
    assert!(!super::shareable_remote_read(
        "git.action",
        &serde_json::json!({"action":"commit"})
    ));
    assert!(super::shareable_remote_read(
        "workspace.run",
        &serde_json::json!({"command":"stat_files"})
    ));
    assert!(!super::shareable_remote_read(
        "workspace.run",
        &serde_json::json!({"command":"git_commit"})
    ));
    assert!(!super::shareable_remote_read(
        "commands.dispatch",
        &serde_json::json!({"type":"cancel"})
    ));
}
use super::*;

#[test]
fn task_preparation_and_review_methods_preserve_read_and_mutation_boundaries() {
    assert!(supported_remote_method("tasks.preflight"));
    assert!(shareable_remote_read("tasks.preflight", &json!({})));
    for method in ["tasks.evaluation.save", "epics.final-review.recheck"] {
        assert!(supported_remote_method(method));
        assert!(!shareable_remote_read(method, &json!({})));
    }
    assert!(!supported_remote_method("tasks.preflight.install"));
    assert!(!supported_remote_method("tasks.evaluation.delete"));
}

#[test]
fn review_note_commands_are_supported_without_allowing_arbitrary_note_methods() {
    assert!(supported_remote_method("tasks.notes.read"));
    assert!(supported_remote_method("tasks.notes.resolve"));
    assert!(supported_remote_method("tasks.review.recheck"));
    assert!(!supported_remote_method("tasks.notes.delete"));
}

#[test]
fn sprint_methods_are_bounded_and_preserve_existing_request_routing() {
    for method in [
        "tasks.snapshotWithCursor",
        "tasks.events",
        "sprints.list",
        "sprints.get",
        "sprints.create",
        "sprints.update",
        "sprints.start",
        "sprints.complete",
        "sprints.archive",
        "sprints.plan",
        "sprints.report",
        "sprints.ingest",
        "sprints.epicContext",
        "work.compose",
        "work.forSession",
        "automations.stopRun",
    ] {
        assert!(supported_remote_method(method), "{method}");
        assert!(!shareable_remote_read(method, &json!({})), "{method}");
    }
    for method in ["tasks.events.delete", "sprints.delete", "sprints.execute"] {
        assert!(!supported_remote_method(method), "{method}");
    }
}

#[test]
fn assistant_and_desktop_owner_routes_are_finite_and_not_shared_reads() {
    for method in [
        "assistant.request",
        "desktop.request",
        "desktop.helper.request",
    ] {
        assert!(supported_remote_method(method), "{method}");
        assert!(!shareable_remote_read(method, &json!({})), "{method}");
    }
    for method in [
        "assistant.exec",
        "assistant.request.any",
        "desktop.control.request",
        "desktop.exec",
        "desktop.helper.install",
    ] {
        assert!(!supported_remote_method(method), "{method}");
    }
    assert_eq!(
        rpc_timeout("assistant.request", &json!({"op":"threads.send"})),
        std::time::Duration::from_secs(250)
    );
    // A provider update runs the updater up to six times at 300 s each; quick provider commands
    // keep the default (`provider.poll` holds its reply for at most 15 s).
    let command = |name: &str| json!({"command": name, "args": {}});
    assert!(
        rpc_timeout("harness.command", &command("update.run"))
            >= std::time::Duration::from_secs(1815)
    );
    for name in ["binary.inspect", "account.credentials.remove"] {
        assert!(
            rpc_timeout("harness.command", &command(name)) >= std::time::Duration::from_secs(45)
        );
    }
    for name in [
        "provider.poll",
        "auth.status",
        "binary.resolve",
        "update.cancel",
    ] {
        assert_eq!(
            rpc_timeout("harness.command", &command(name)),
            DEFAULT_RPC_TIMEOUT,
            "{name}"
        );
    }
    assert!(rpc_timeout("generic_acp_install", &json!({})) > std::time::Duration::from_secs(320));
    assert_eq!(
        rpc_timeout("generic_acp_list", &json!({})),
        DEFAULT_RPC_TIMEOUT
    );
    assert_eq!(
        rpc_timeout("assistant.request", &json!({"op":"snapshot"})),
        DEFAULT_RPC_TIMEOUT
    );
    // A whole preview file travels in one reply, so it outlasts a slow link.
    assert!(
        rpc_timeout("workspace.run", &json!({"command": "read_binary_file"}))
            > std::time::Duration::from_secs(100)
    );
    assert_eq!(
        rpc_timeout("workspace.run", &json!({"command": "read_file_info"})),
        DEFAULT_RPC_TIMEOUT
    );
}

#[test]
fn run_lease_acquire_outlasts_host_writer_retirement() {
    // The Host waits up to 20 s for retirement; the renderer gives up at 25 s.
    assert!(
        rpc_timeout("sessions.runLease", &json!({"action":"acquire"}))
            > std::time::Duration::from_secs(25)
    );
    assert_eq!(
        rpc_timeout("sessions.runLease", &json!({"action":"release"})),
        INTERACTIVE_LEASE_RPC_TIMEOUT
    );
}

#[test]
fn voice_rpc_methods_are_bounded_and_model_loading_has_time_to_finish() {
    use std::time::Duration;
    for method in [
        "voice.local.inspect",
        "voice.local.setup",
        "voice.local.setupStatus",
        "voice.local.start",
        "voice.local.transcribe",
        "voice.local.keepAlive",
        "voice.local.release",
        "voice.local.speak",
        "voice.local.speechNext",
        "voice.local.speechCancel",
        "voice.realtime.secret",
        "voice.call.desktopDefault",
        "voice.tools.list",
        "voice.tools.call",
        "voice.tools.cancelDesktop",
        "voice.cloud.status",
        "voice.cloud.setKey",
    ] {
        assert!(supported_remote_method(method), "{method}");
    }
    assert!(!supported_remote_method("voice.local.install"));
    assert!(!supported_remote_method("voice.local.exec"));
    assert!(!supported_remote_method("voice.tools.exec"));
    assert!(rpc_timeout("voice.tools.call", &json!({})) >= Duration::from_secs(250));
    // A held desktop take waits up to 25 s on the Host; the client must outlast that hold.
    assert!(
        rpc_timeout("conversation.desktop.take", &json!({"waitMs": 25000}))
            > Duration::from_secs(25)
    );
    assert!(rpc_timeout("assistant.builder.avatarGenerate", &json!({})) > Duration::from_secs(240));
    assert!(rpc_timeout("assistant.builder.interview", &json!({})) > Duration::from_secs(100));
    assert!(rpc_timeout("voice.local.start", &json!({})) >= Duration::from_secs(180));
    assert!(rpc_timeout("voice.local.inspect", &json!({})) >= Duration::from_secs(60));
    assert!(rpc_timeout("voice.local.transcribe", &json!({})) >= Duration::from_secs(40));
    assert_eq!(
        rpc_timeout("voice.local.speechNext", &json!({})),
        DEFAULT_RPC_TIMEOUT
    );
}

#[test]
fn git_actions_outlast_the_hosts_network_limit_and_others_keep_the_default() {
    assert!(rpc_timeout("git.generateText", &json!({})) > Duration::from_secs(120));
    use std::time::Duration;
    // Allow queue admission, safety reads, and both 120 s sync commands.
    let none = json!({});
    assert!(rpc_timeout("git.action", &none) >= Duration::from_secs(135));
    for command in [
        "git_push",
        "git_pull",
        "git_sync",
        "git_fetch",
        "git_commit",
        "git_stage_files",
        "git_unstage_files",
        "git_discard_files",
        "git_stage_contents",
        "git_checkout",
    ] {
        let run = json!({ "command": command });
        assert!(rpc_timeout("workspace.run", &run) >= Duration::from_secs(450));
    }
    for method in [
        "git.switch",
        "git.createBranch",
        "git.worktreeCreate",
        "workspaces.close",
        "workspaces.finish",
        "workspaces.cleanup.plan",
        "workspaces.cleanup.status",
        "workspaces.cleanup.apply",
    ] {
        assert!(rpc_timeout(method, &none) >= Duration::from_secs(450));
    }
    for command in ["git_file_diff", "git_pr_status", "git_blame"] {
        assert_eq!(
            rpc_timeout("workspace.run", &json!({"command": command})),
            DEFAULT_RPC_TIMEOUT
        );
    }
    for command in ["git_diff_index", "git_operation_status"] {
        assert_eq!(
            rpc_timeout("workspace.run", &json!({"command": command})),
            GIT_STATUS_READ_RPC_TIMEOUT
        );
    }
    let read = json!({ "command": "read_text_file" });
    assert_eq!(rpc_timeout("workspace.run", &read), DEFAULT_RPC_TIMEOUT);
    assert_eq!(rpc_timeout("workspace.run", &none), DEFAULT_RPC_TIMEOUT);
    assert_eq!(rpc_timeout("git.index", &none), DEFAULT_RPC_TIMEOUT);
    assert_eq!(
        rpc_timeout("environment.describe", &none),
        DEFAULT_RPC_TIMEOUT
    );
}

/// Over HTTP the desktop must wait at least as long as the contract lets the Host work, or it
/// reports a timeout for a call the Host completes. Every method whose contract deadline
/// exceeds the default is checked against the generated manifest.
#[test]
fn http_deadlines_outlast_every_long_contract_deadline() {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../src/shared/model/host-contracts/generated/manifest.json"
    ))
    .unwrap();
    let methods = manifest["methods"].as_object().unwrap();
    let mut checked = 0;
    for (method, entry) in methods {
        let contract =
            std::time::Duration::from_millis(entry["responseTimeoutMs"].as_u64().unwrap());
        if contract <= DEFAULT_RPC_TIMEOUT {
            continue;
        }
        checked += 1;
        // Only an assistant thread send waits for a reply; its other operations answer at once
        // and keep the default so a hung Host cannot hold a native worker.
        let params = if method == "assistant.request" {
            json!({"op": "threads.send"})
        } else {
            json!({})
        };
        let http = rpc_timeout(method, &params);
        assert!(
            http >= contract,
            "{method}: HTTP {http:?} < contract {contract:?}"
        );
    }
    assert!(checked >= 20, "{checked}");
}

#[test]
fn model_catalog_outlasts_provider_discovery() {
    assert!(rpc_timeout("models.list", &json!({})) > std::time::Duration::from_secs(45));
}

#[test]
fn decision_rpc_deadlines_outlast_assist_and_caller_timeout() {
    use std::time::Duration;
    assert!(rpc_timeout("decision.assist", &json!({})) >= Duration::from_secs(35));
    assert_eq!(
        rpc_timeout("decisionModels.decide", &json!({})),
        DEFAULT_RPC_TIMEOUT
    );
    assert!(
        rpc_timeout("decisionModels.decide", &json!({"timeoutMs": 60_000}))
            >= Duration::from_secs(70)
    );
    // Out-of-range caller timeoutMs stays clamped to the contract maximum.
    assert_eq!(
        rpc_timeout("decisionModels.decide", &json!({"timeoutMs": 999_999})),
        Duration::from_secs(70)
    );
}

#[test]
fn conversation_tools_outlast_host_setup_and_device_operations() {
    use std::time::Duration;
    let params = json!({});
    // npm + Chromium/hub/agent installation each have a 600 s deadline.
    for method in ["browser.setup", "devices.setup"] {
        assert!(rpc_timeout(method, &params) >= Duration::from_secs(1230));
    }
    // Hub readiness takes 30 s; boot can take 180 s plus device listing;
    // control can chain session list (30 s), open (60 s) and input (30 s).
    assert!(rpc_timeout("devices.start", &params) >= Duration::from_secs(60));
    assert!(rpc_timeout("devices.boot", &params) >= Duration::from_secs(240));
    assert!(rpc_timeout("devices.action", &params) >= Duration::from_secs(180));
    for method in [
        "devices.status",
        "devices.list",
        "devices.stop",
        "resources.read",
        "devices.exec",
    ] {
        assert_eq!(
            rpc_timeout(method, &params),
            DEFAULT_RPC_TIMEOUT,
            "{method}"
        );
    }
    // The Host bounds a frame capture to 5 s; the pane must not wait 30 s.
    for method in ["browser.status", "browser.frame", "browser.input"] {
        assert_eq!(
            rpc_timeout(method, &params),
            INTERACTIVE_ACTION_RPC_TIMEOUT,
            "{method}"
        );
    }
}

#[test]
fn rpc_reuses_a_connection_without_reusing_request_credentials() {
    use std::io::{BufRead, BufReader};
    use std::{net::TcpListener, thread, time::Duration};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut authorizations = Vec::new();
        for _ in 0..2 {
            let mut size = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if lower.starts_with("content-length:") {
                    size = line
                        .split(':')
                        .nth(1)
                        .unwrap()
                        .trim()
                        .parse::<usize>()
                        .unwrap();
                }
                if lower.starts_with("authorization:") {
                    authorizations.push(line.trim().to_string());
                }
            }
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let body = r#"{"result":{"ok":true}}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            stream.flush().unwrap();
        }
        authorizations
    });
    assert_eq!(
        rpc(
            &url,
            "first",
            Some("env"),
            "environment.describe",
            json!({})
        )
        .unwrap(),
        json!({"ok": true})
    );
    assert_eq!(
        rpc(
            &url,
            "second",
            Some("env"),
            "environment.describe",
            json!({})
        )
        .unwrap(),
        json!({"ok": true})
    );
    let headers = server.join().unwrap();
    assert!(headers[0].ends_with("Bearer first"));
    assert!(headers[1].ends_with("Bearer second"));
}
#[test]
fn rpc_body_read_failures_retain_transport_diagnostics() {
    use std::io::{BufRead, BufReader};
    use std::{net::TcpListener, thread, time::Duration};

    for (method, stall, expected) in [
        ("environment.describe", false, "RPC_HOST_UNAVAILABLE"),
        ("environment.describe", true, "RPC_TIMEOUT"),
        ("devices.action", false, "RPC_DEVICE_OUTCOME_UNKNOWN"),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut size = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if line.to_ascii_lowercase().starts_with("content-length:") {
                    size = line.split(':').nth(1).unwrap().trim().parse().unwrap();
                }
            }
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            // A partial response after valid headers must retain the same
            // transport classification as a failure before those headers.
            write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: 128\r\nConnection: close\r\n\r\n{{\"result\":\"response-secret"
                )
                .unwrap();
            stream.flush().unwrap();
            if stall {
                thread::sleep(Duration::from_millis(500));
            }
        });
        let error = super::rpc_timed(
            &endpoint,
            None,
            "request-secret",
            Some("env"),
            method,
            json!({}),
            Duration::from_millis(250),
        )
        .unwrap_err();
        server.join().unwrap();
        assert!(error.contains(expected), "{method}: {error}");
        assert!(error.contains(method), "{error}");
        assert!(!error.contains("secret"), "{error}");
        assert_ne!(error, super::CONNECTION_REFUSED);
    }
}

#[test]
fn a_slow_host_does_not_look_like_a_dead_tunnel() {
    use std::{net::TcpListener, thread, time::Duration};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (_stream, _) = listener.accept().unwrap();
        thread::sleep(Duration::from_millis(200));
    });
    let error = ureq::get(&url)
        .timeout(Duration::from_millis(50))
        .call()
        .unwrap_err();
    let ureq::Error::Transport(error) = error else {
        panic!("Expected a timeout")
    };
    assert!(!connection_refused(&error));
    server.join().unwrap();
    // A freed ephemeral port can be claimed by another parallel fixture.
    // Exercise ureq's actual wrapped I/O source without that port race.
    let error = ureq::Error::from(std::io::Error::from(std::io::ErrorKind::ConnectionRefused));
    let ureq::Error::Transport(error) = error else {
        panic!("Expected a refused connection")
    };
    assert!(connection_refused(&error));
}

#[test]
fn session_managed_owner_rpc_allowlist_excludes_trusted_native_protocol() {
    for method in [
        "modelRouting.catalogFacts",
        "modelRouting.get",
        "modelRouting.resolve",
        "modelRouting.save",
        "modelRouting.status",
        "providerDefaults.get",
        "providerDefaults.save",
        "workspaces.prepare",
        "workspaces.prepare.status",
        "workspaces.prepare.cancel",
        "workspaces.renameBranch",
        "workspaces.get",
        "workspaces.list",
        "workspaces.resume",
        "workspaces.finish",
        "workspaces.close",
        "projects.workspacePolicy.get",
        "projects.workspacePolicy.update",
        "workspaces.featureClaims.list",
        "workspaces.featureClaims.acquire",
        "workspaces.featureClaims.release",
        "sessions.rewind.plan",
        "sessions.rewind.apply",
        "sessions.rewind.undo",
        "workspaces.delivery.review",
        "workspaces.delivery.merge",
        "workspaces.delivery.publish",
        "workspaces.delivery.publish.abandon",
        "workspaces.cleanup.plan",
        "workspaces.cleanup.apply",
        "workspaces.cleanup.status",
        "workspaces.storage.status",
        "workspaces.pin",
    ] {
        assert!(
            supported_remote_method(method),
            "missing managed owner RPC {method}"
        );
    }
    for method in [
        "native.turn.begin",
        "native.turn.end",
        "native.activity.start",
        "native.activity.end",
        "native.buffers.update",
        "native.buffers.heartbeat",
        "native.buffers.retire",
        "native.buffers.reconcile",
        "native.buffers.recovery.list",
        "native.buffers.recovery.read",
        "native.buffers.recovery.status",
        "native.rewind.plan",
        "native.rewind.prepare",
        "native.rewind.apply",
        "native.rewind.status",
        "native.rewind.lookup",
        "native.rewind.cancelPreparation",
        "native.rewind.ack",
    ] {
        assert!(
            !supported_remote_method(method),
            "renderer must not call trusted transport {method}"
        );
    }
}

#[test]
fn edit_from_here_rpc_methods_preserve_authenticated_transport_and_write_isolation() {
    use std::io::{BufRead, BufReader};
    use std::{net::TcpListener, thread, time::Duration};
    let requests = [
        ("workspaces.exactGitRewind.get", json!({})),
        ("workspaces.exactGitRewind.set", json!({"enabled": false})),
        (
            "sessions.files.revertPlan",
            json!({"sessionId": "session", "userBlockId": "message"}),
        ),
        (
            "sessions.files.revert",
            json!({"sessionId": "session", "userBlockId": "message", "planToken": "reviewed"}),
        ),
    ];
    for (method, params) in &requests {
        assert!(supported_remote_method(method), "{method}");
        // Neither writes nor revision-sensitive plans share an in-flight request.
        assert!(!shareable_remote_read(method, params), "{method}");
    }
    for method in [
        "workspaces.exactGitRewind.reset",
        "sessions.files.delete",
        "sessions.files.revertAll",
        "sessions.files.revertplan",
    ] {
        assert!(!supported_remote_method(method), "{method}");
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let expected = requests.clone();
    let server = thread::spawn(move || {
        for (method, params) in expected {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut size = 0;
            let mut authorization = String::new();
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if lower.starts_with("content-length:") {
                    size = line
                        .split(':')
                        .nth(1)
                        .unwrap()
                        .trim()
                        .parse::<usize>()
                        .unwrap();
                }
                if lower.starts_with("authorization:") {
                    authorization = line;
                }
            }
            assert!(authorization.trim().ends_with("Bearer paired-owner"));
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let payload: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                payload,
                json!({"version": 1, "environmentId": "execution-host", "method": method, "params": params})
            );
            let body = json!({"result": {"method": method}}).to_string();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            stream.flush().unwrap();
        }
    });
    for (method, params) in requests {
        assert_eq!(
            rpc(
                &endpoint,
                "paired-owner",
                Some("execution-host"),
                method,
                params
            )
            .unwrap(),
            json!({"method": method})
        );
    }
    server.join().unwrap();
}

#[test]
fn desktop_social_client_methods_cross_the_native_allowlist_without_privileged_wildcards() {
    // This is the actual renderer client, not a second manually maintained RPC catalog.
    let client = include_str!("../../../src/features/social/model/socialClient.ts");
    let methods: Vec<_> = client
        .split('"')
        .enumerate()
        .filter(|(index, _)| index % 2 == 1)
        .map(|(_, value)| value)
        .filter(|value| {
            value.starts_with("social.")
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.')
        })
        .collect();
    assert!(
        methods.len() >= 20,
        "the renderer RPC extraction must not pass vacuously"
    );
    for method in methods {
        assert!(
            supported_remote_method(method),
            "renderer RPC blocked by native bridge: {method}"
        );
    }
    for method in [
        "social.tools.call",
        "social.native.register",
        "social.native.authority",
        "social.browser.cookies",
        "social.browser.profile.delete",
        "social.browser.registration.force",
        "social.browser.registration.submit.admin",
    ] {
        assert!(
            !supported_remote_method(method),
            "unreviewed privilege or wildcard: {method}"
        );
    }
}

#[test]
fn desktop_forwards_supported_host_operations() {
    for method in [
        "projects.createDirectory",
        "git.branches",
        "git.switch",
        "git.createBranch",
        "git.worktrees",
        "git.worktreeCreate",
        "attachments.upload",
        "attachments.read",
        "attachments.claim",
        "attachments.claims",
        "attachments.release",
        "sync.pull",
        "sync.push",
        "social.browser.availability",
        "social.browser.begin",
        "social.browser.status",
        "social.browser.linkedin.analytics.profile",
        "social.browser.linkedin.manage",
        "social.token.connect",
        "social.tiktok.creator",
        "social.browser.facebook.monetization",
        "social.facebook.live.encoder",
    ] {
        assert!(supported_remote_method(method), "{method}");
    }
    assert!(!supported_remote_method("git.arbitrary"));
    assert!(!supported_remote_method("social.browser.cookies"));
    for method in [
        "attachments.claim",
        "attachments.release",
        "social.browser.facebook.monetization",
        "social.facebook.live.encoder",
    ] {
        assert!(!super::shareable_remote_read(
            method,
            &serde_json::json!({})
        ));
    }
}
#[test]
fn endpoints_require_an_encrypted_route_and_no_embedded_secrets() {
    assert_eq!(
        endpoint("http://127.0.0.1:3774/").unwrap(),
        "http://127.0.0.1:3774"
    );
    assert!(endpoint("http://[::1]:3774").is_ok());
    assert!(endpoint("https://host.example").is_ok());
    for url in [
        "http://192.168.1.5:3774",
        "file:///tmp/socket",
        "https://user:secret@host.example",
        "https://host.example/rpc",
        "https://host.example?token=secret",
        "https://host.example#secret",
    ] {
        assert!(endpoint(url).is_err(), "{url}");
    }
}
#[test]
fn re_adding_a_reinstalled_host_replaces_its_dead_entry() {
    let mut old = saved("old-id", "me@192.168.1.20");
    old.environment_id = "env-old".into();
    let other = saved("other", "me@192.168.1.30");
    let mut new = saved("new-id", "ME@192.168.1.20");
    new.environment_id = "env-new".into();
    let machines = vec![old, other];
    assert_eq!(
        replaced_machine(&machines, &new).map(|m| m.id.as_str()),
        Some("old-id")
    );

    // Reached through its other address, it is still the same machine.
    let mut by_alternate = saved("new-id", "me@100.64.0.20");
    by_alternate.environment_id = "env-new".into();
    let mut known = saved("old-id", "me@192.168.1.20");
    known.ssh.as_mut().unwrap().alternate = Some("me@100.64.0.20".into());
    assert!(replaced_machine(&[known], &by_alternate).is_some());

    // A different address or SSH port is a different machine.
    let mut elsewhere = saved("new-id", "me@192.168.1.99");
    elsewhere.environment_id = "env-new".into();
    assert!(replaced_machine(&machines, &elsewhere).is_none());
    let mut other_port = new.clone();
    other_port.ssh.as_mut().unwrap().port = Some(2222);
    assert!(replaced_machine(&machines, &other_port).is_none());
}

#[test]
fn retries_on_another_port_only_for_unreachable_hosts() {
    assert!(port_may_have_moved(
        "Machine is unreachable. Check the host and SSH tunnel, then reconnect."
    ));
    assert!(port_may_have_moved(
        "The host request did not complete. Retry to confirm its result."
    ));
    assert!(!port_may_have_moved("Host rejected request: Unauthorized"));
    assert!(!port_may_have_moved(
        "Host identity changed: this address answers as a different machine."
    ));
    assert!(!port_may_have_moved(
        crate::remote::protocol::OLDER_HOST_MESSAGE
    ));
    assert!(!port_may_have_moved(
        crate::remote::protocol::NEWER_HOST_MESSAGE
    ));
}

#[test]
fn reads_the_port_from_connection_info() {
    assert_eq!(
        reported_port("Starting\n{\"port\":3776,\"pid\":12}\n"),
        Some(3776)
    );
    assert_eq!(reported_port("{\"port\":0}"), None);
    assert_eq!(reported_port("not json"), None);
    assert_eq!(reported_port(""), None);
}

#[test]
fn only_automatic_loopback_links_count_as_local_sync() {
    let local = |endpoint: &str| StoredMachine {
        id: endpoint.into(),
        name: "This computer (local sync)".into(),
        endpoint: endpoint.into(),
        environment_id: "env".into(),
        token: "secret-token".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    let name = "This computer (local sync)";
    assert!(is_local_sync(&local("http://127.0.0.1:3774"), name));
    assert!(is_local_sync(&local("http://localhost:3776"), name));
    assert!(!is_local_sync(&local("http://192.168.1.5:3776"), name));
    assert!(!is_local_sync(&saved("mac", "me@192.168.1.5"), name));
    let mut renamed = local("http://127.0.0.1:3774");
    renamed.name = "Build box".into();
    assert!(!is_local_sync(&renamed, name));
    mark_local_host_record(&mut renamed, "http://127.0.0.1:3774").unwrap();
    assert!(is_local_sync(&renamed, name));
    assert_eq!(renamed.name, "Build box");
    let stored = serde_json::to_value(&renamed).unwrap();
    assert_eq!(stored["localHost"], true);
    let restored: StoredMachine = serde_json::from_value(stored).unwrap();
    assert!(is_local_sync(&restored, name));
    assert_eq!(
        serde_json::to_value(restored.public()).unwrap()["localHost"],
        true
    );
}

#[test]
fn marking_local_host_rejects_ssh_and_other_endpoints() {
    let mut tunnel = saved("tunnel", "me@server");
    tunnel.endpoint = "http://127.0.0.1:3774".into();
    tunnel.name = "This computer (local sync)".into();
    assert!(mark_local_host_record(&mut tunnel, "http://127.0.0.1:3774").is_err());
    tunnel.local_host = true;
    assert!(!is_local_sync(&tunnel, "This computer (local sync)"));

    let mut direct = saved("direct", "me@server");
    direct.ssh = None;
    direct.endpoint = "http://127.0.0.1:3775".into();
    assert!(mark_local_host_record(&mut direct, "http://127.0.0.1:3774").is_err());
    assert!(!direct.local_host);
    direct.endpoint = "https://host.example".into();
    assert!(mark_local_host_record(&mut direct, "https://host.example").is_err());
    assert!(!direct.local_host);
}

#[test]
fn older_connection_stores_default_to_no_local_host_marker() {
    let machine: StoredMachine = serde_json::from_value(json!({
        "id": "legacy", "name": "This computer (local sync)",
        "endpoint": "http://127.0.0.1:3774", "environmentId": "env",
        "token": "secret-token", "ssh": null
    }))
    .unwrap();
    assert!(!machine.local_host);
    assert!(is_local_sync(&machine, "This computer (local sync)"));
    assert!(serde_json::to_value(machine.public())
        .unwrap()
        .get("localHost")
        .is_none());
}

fn saved(id: &str, target: &str) -> StoredMachine {
    StoredMachine {
        id: id.into(),
        name: "Home Mac".into(),
        endpoint: format!("ssh://{target}"),
        environment_id: format!("env-{id}"),
        token: "secret-token".into(),
        local_host: false,
        ssh: Some(SshTarget {
            target: target.into(),
            port: None,
            remote_port: 3999,
            alternate: None,
            host_key_alias: None,
            identity_file: None,
        }),
        proof_seed: None,
        tls_ca_pin: None,
    }
}

#[test]
fn editing_the_address_keeps_identity_and_credentials() {
    let mut machines = vec![saved("a", "me@192.168.1.5"), saved("b", "me@other")];
    machines[0].ssh.as_mut().unwrap().identity_file = Some("C:/keys/mac".into());
    let edited = apply_edit(
        &mut machines,
        "a",
        " Mac ",
        "me@new.local".into(),
        Some(2222),
        Some("me@100.64.0.5".into()),
        None,
    )
    .unwrap();
    assert_eq!(edited.id, "a");
    assert_eq!(edited.environment_id, "env-a");
    assert_eq!(edited.token, "secret-token");
    assert_eq!(edited.name, "Mac");
    assert_eq!(edited.endpoint, "ssh://me@new.local");
    let ssh = edited.ssh.unwrap();
    assert_eq!(ssh.identity_file.as_deref(), Some("C:/keys/mac"));
    assert_eq!(
        (ssh.target.as_str(), ssh.port, ssh.remote_port),
        ("me@new.local", Some(2222), 3999)
    );
    assert_eq!(ssh.alternate.as_deref(), Some("me@100.64.0.5"));
    // Only the edited machine changed, and a blank name keeps the old one.
    assert_eq!(machines[1].ssh.as_ref().unwrap().target, "me@other");
    let again = apply_edit(
        &mut machines,
        "a",
        "  ",
        "me@new.local".into(),
        Some(2222),
        None,
        None,
    )
    .unwrap();
    assert_eq!(again.name, "Mac");
}

#[test]
fn adding_a_known_machine_from_another_address_keeps_both() {
    let old = StoredMachine {
        name: "llm".into(),
        ..saved("a", "me@192.168.1.20")
    };
    let mut added = StoredMachine {
        name: "Alex's MacBook Pro".into(),
        token: "new-token".into(),
        ..saved("fresh-id", "me@100.64.0.20")
    };
    merge_known_machine(&mut added, &old, true, false);
    assert_eq!(added.id, "a");
    assert_eq!(added.name, "llm");
    assert_eq!(added.token, "new-token");
    assert_eq!(added.endpoint, "ssh://me@192.168.1.20");
    let ssh = added.ssh.unwrap();
    assert_eq!(ssh.target, "me@192.168.1.20");
    assert_eq!(ssh.alternate.as_deref(), Some("me@100.64.0.20"));
}

#[test]
fn adding_a_known_machine_again_keeps_its_other_address_and_a_new_name() {
    let mut old = saved("a", "me@home");
    old.ssh.as_mut().unwrap().alternate = Some("me@tailnet".into());
    let mut added = StoredMachine {
        name: "Studio".into(),
        ..saved("fresh-id", "me@home")
    };
    merge_known_machine(&mut added, &old, true, true);
    assert_eq!(added.name, "Studio");
    assert_eq!(added.ssh.unwrap().alternate.as_deref(), Some("me@tailnet"));
}

#[test]
fn reconnecting_a_machine_keeps_its_identity_and_latest_saved_key() {
    let mut old = saved("a", "me@home");
    old.ssh.as_mut().unwrap().identity_file = Some("C:/keys/latest".into());
    let mut again = saved("fresh-id", "me@moved");
    again.ssh.as_mut().unwrap().identity_file = Some("C:/keys/outdated".into());
    merge_known_machine(&mut again, &old, false, false);
    assert_eq!(again.id, "a");
    let ssh = again.ssh.unwrap();
    assert_eq!(ssh.target, "me@moved");
    assert_eq!(ssh.identity_file.as_deref(), Some("C:/keys/latest"));
}

#[test]
fn a_third_address_joins_the_two_already_saved() {
    let mut old = saved("a", "me@home");
    old.ssh.as_mut().unwrap().alternate = Some("me@tailnet".into());
    let mut added = saved("fresh-id", "me@office");
    let kept = merge_known_machine(&mut added, &old, true, false);
    let ssh = added.ssh.unwrap();
    assert_eq!(ssh.target, "me@home");
    assert_eq!(ssh.alternate.as_deref(), Some("me@tailnet"));
    assert_eq!(kept.addresses, [("me@office".to_string(), None)]);
}

const PIN: &str = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const OTHER_PIN: &str = "sha256/AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

fn paired(id: &str, endpoint: &str, pin: Option<&str>) -> StoredMachine {
    StoredMachine {
        endpoint: endpoint.into(),
        ssh: None,
        tls_ca_pin: pin.map(str::to_owned),
        ..saved(id, "unused")
    }
}

#[test]
fn ssh_after_link_keeps_the_pin_the_name_and_the_direct_address() {
    let old = StoredMachine {
        name: "Studio".into(),
        ..paired("a", "https://192.168.1.10:3778", Some(PIN))
    };
    let mut added = saved("fresh-id", "me@100.64.0.20");
    let kept = merge_known_machine(&mut added, &old, true, false);
    assert_eq!(added.id, "a");
    assert_eq!(added.name, "Studio");
    assert_eq!(added.tls_ca_pin.as_deref(), Some(PIN));
    assert_eq!(added.ssh.unwrap().target, "me@100.64.0.20");
    assert_eq!(kept.endpoint.as_deref(), Some("https://192.168.1.10:3778"));
}

#[test]
fn link_after_ssh_keeps_ssh() {
    let old = saved("a", "me@home");
    let mut added = paired("a", "https://192.168.1.10:3778", Some(PIN));
    let kept = merge_paired_host(&mut added, &old, true);
    assert_eq!(added.ssh, old.ssh);
    assert_eq!(added.endpoint, "ssh://me@home");
    assert_eq!(added.tls_ca_pin.as_deref(), Some(PIN));
    assert_eq!(kept, KeptRoutes::default());
}

#[test]
fn a_second_link_keeps_the_first_address_unless_its_certificate_was_replaced() {
    let old = paired("a", "https://192.168.1.10:3778", Some(PIN));
    // A public link brings no pin of its own.
    let mut public = paired("a", "https://box.example", None);
    let kept = merge_paired_host(&mut public, &old, true);
    assert_eq!(public.tls_ca_pin.as_deref(), Some(PIN));
    assert_eq!(kept.endpoint.as_deref(), Some("https://192.168.1.10:3778"));
    let mut reinstalled = paired("a", "https://100.64.0.20:3778", Some(OTHER_PIN));
    let kept = merge_paired_host(&mut reinstalled, &old, true);
    assert_eq!(reinstalled.tls_ca_pin.as_deref(), Some(OTHER_PIN));
    assert_eq!(kept.endpoint, None);
    assert!(kept.new_authority);
}

#[test]
fn learning_a_pin_does_not_end_the_ssh_route_it_was_learned_over() {
    let started = saved("a", "me@home");
    let mut learned = started.clone();
    learned.tls_ca_pin = Some(PIN.into());
    assert!(same_request_route(&started, &learned));
    assert_eq!(ws_fingerprint(&started), ws_fingerprint(&learned));
    // A replaced pin, or any change of a pinned machine without SSH, is another route.
    let mut replaced = learned.clone();
    replaced.tls_ca_pin = Some(OTHER_PIN.into());
    assert!(!same_request_route(&learned, &replaced));
    let direct = paired("b", "https://192.168.1.10:3778", None);
    let mut pinned = direct.clone();
    pinned.tls_ca_pin = Some(PIN.into());
    assert!(!same_request_route(&direct, &pinned));
    assert_ne!(ws_fingerprint(&direct), ws_fingerprint(&pinned));
}

#[test]
fn adding_with_an_explicit_alternate_keeps_it() {
    let old = saved("a", "me@home");
    let mut added = saved("fresh-id", "me@home");
    added.ssh.as_mut().unwrap().alternate = Some("me@tailnet".into());
    merge_known_machine(&mut added, &old, true, false);
    assert_eq!(added.id, "a");
    assert_eq!(added.ssh.unwrap().alternate.as_deref(), Some("me@tailnet"));
}

#[test]
fn only_a_saved_ssh_machine_can_be_edited() {
    let mut machines = vec![saved("a", "me@home")];
    machines[0].ssh = None;
    assert!(apply_edit(&mut machines, "a", "", "me@x".into(), None, None, None).is_err());
    assert!(apply_edit(
        &mut machines,
        "missing",
        "",
        "me@x".into(),
        None,
        None,
        None
    )
    .is_err());
}

#[test]
fn editing_host_port_keeps_ssh_port_identity_and_credentials() {
    let mut machines = vec![saved("a", "me@home")];
    let edited = apply_edit(
        &mut machines,
        "a",
        "",
        "me@home".into(),
        Some(2222),
        None,
        Some(3776),
    )
    .unwrap();
    assert_eq!(edited.ssh.as_ref().unwrap().remote_port, 3776);
    assert_eq!(edited.ssh.as_ref().unwrap().port, Some(2222));
    assert_eq!(edited.id, "a");
    assert_eq!(edited.environment_id, "env-a");
    assert_eq!(edited.token, "secret-token");
    let unchanged = apply_edit(
        &mut machines,
        "a",
        "Renamed",
        "me@home".into(),
        Some(2222),
        None,
        None,
    )
    .unwrap();
    assert_eq!(unchanged.ssh.as_ref().unwrap().remote_port, 3776);
    assert!(apply_edit(
        &mut machines,
        "a",
        "",
        "me@home".into(),
        None,
        None,
        Some(0)
    )
    .is_err());
    assert_eq!(machines[0].ssh.as_ref().unwrap().remote_port, 3776);
}

#[test]
fn legacy_host_writes_preserve_ssh_only_records_and_organization() {
    let path = std::env::temp_dir().join(format!("bycoda-inventory-{}.json", uuid::Uuid::new_v4()));
    let ssh = json!({"kind":"ssh","id":"ssh-only","name":"Standalone","sshEndpoint":{"host":"example.invalid","port":22},"metadata":{"tags":["a"],"favorite":true}});
    let mut host = serde_json::to_value(saved("host", "owner@host")).unwrap();
    host["metadata"] =
        json!({"group":"Work","tags":[],"favorite":false,"forwards":[{"id":"rule"}]});
    write_store_values_inner(&path, &[host, ssh.clone()]).unwrap();
    assert!(credential_store::has_legacy_tokens(
        &read_store_values(&path).unwrap()
    ));
    write_protected_store(&path, None).unwrap();
    let mut hosts = read(&path).unwrap();
    assert_eq!(hosts.len(), 1);
    assert_eq!(hosts[0].id, "host");
    assert_eq!(hosts[0].token, "secret-token");
    hosts[0].name = "Renamed".into();
    write(&path, &hosts).unwrap();
    let records = read_store_values(&path).unwrap();
    assert!(records.contains(&ssh));
    let host = records
        .iter()
        .find(|record| record["id"] == "host")
        .unwrap();
    assert_eq!(host["metadata"]["group"], "Work");
    assert_eq!(host["metadata"]["forwards"][0]["id"], "rule");
    assert_eq!(host["environmentId"], "env-host");
    assert!(credential_store::has_sealed_tokens(std::slice::from_ref(
        host
    )));
    assert_eq!(read(&path).unwrap()[0].token, "secret-token");
    write(&path, &[]).unwrap();
    assert_eq!(read_store_values(&path).unwrap(), vec![ssh]);
    let _ = std::fs::remove_file(path);
}

#[test]
fn an_edited_store_round_trips_with_the_token_intact() {
    let path = std::env::temp_dir().join(format!("bycoda-edit-{}.json", uuid::Uuid::new_v4()));
    let mut machines = vec![saved("a", "me@192.168.1.5")];
    write(&path, &machines).unwrap();
    apply_edit(
        &mut machines,
        "a",
        "",
        "me@new.local".into(),
        None,
        None,
        None,
    )
    .unwrap();
    write(&path, &machines).unwrap();
    let loaded = read(&path).unwrap();
    let _ = std::fs::remove_file(&path);
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].token, "secret-token");
    assert_eq!(loaded[0].ssh.as_ref().unwrap().target, "me@new.local");
}

#[test]
fn public_machine_metadata_never_contains_the_token() {
    let stored = StoredMachine {
        id: "id".into(),
        name: "server".into(),
        endpoint: "https://host.example".into(),
        environment_id: "env".into(),
        token: "secret".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    let value = serde_json::to_string(&stored.public()).unwrap();
    assert!(!value.contains("secret"));
    assert!(!value.contains("token"));
}

#[test]
fn host_refusal_over_ws_settles_like_the_http_refusal() {
    let mut refusal = WsFailure::local("RPC_WS_REMOTE", "LEASE_HELD: busy");
    refusal.uncertain = false;
    assert_eq!(
        super::native_ws_failure(refusal),
        "Host rejected request: LEASE_HELD: busy"
    );
}

#[test]
fn retryable_read_replies_keep_their_retry_marker() {
    let mut refusal = WsFailure::local("RPC_WS_REMOTE", "Request cancelled.");
    refusal.retryable = true;
    assert_eq!(
        super::native_ws_failure(refusal),
        "Host rejected request: [RPC_WS_RETRYABLE] Request cancelled."
    );
}

#[test]
fn uncertain_host_error_over_ws_keeps_unknown_outcome_text() {
    let mut unknown = WsFailure::local(
        "RPC_WS_REMOTE",
        "The Host operation could not be confirmed.",
    );
    unknown.uncertain = true;
    let text = super::native_ws_failure(unknown);
    assert!(text.starts_with("RPC_WS_REMOTE: "), "{text}");
    assert!(!text.contains(".."), "{text}");
    assert!(!text.starts_with("Host rejected request:"), "{text}");
    assert!(
        text.ends_with(". The operation outcome is unknown; refresh state before retrying."),
        "{text}"
    );

    let mut command_unknown = WsFailure::local("RPC_WS_DEADLINE", "Host request deadline elapsed");
    command_unknown.uncertain = true;
    command_unknown.command_id = Some("cmd-1".into());
    assert_eq!(
        super::native_ws_failure(command_unknown),
        "RPC_WS_DEADLINE: Host request deadline elapsed. The operation outcome is unknown; reconcile its command receipt before retrying."
    );
}

#[test]
fn non_refusal_ws_failures_keep_their_code_text() {
    let interrupted = WsFailure::local("RPC_WS_INTERRUPTED", "Connection lost");
    assert_eq!(
        super::native_ws_failure(interrupted),
        "RPC_WS_INTERRUPTED: Connection lost"
    );
}

#[test]
fn http_fallback_is_allowed_only_when_the_request_was_not_sent() {
    let not_sent = |code: &str| WsFailure::local(code, "fixture");
    for code in [
        "RPC_WS_DEADLINE",
        "RPC_WS_UNAVAILABLE",
        "RPC_WS_BLOCKED",
        "RPC_WS_INTERRUPTED",
    ] {
        assert!(
            super::ws_failure_allows_http_fallback(&not_sent(code)),
            "{code}"
        );
    }
    assert!(super::ws_failure_allows_http_fallback(
        &WsFailure::unsupported()
    ));

    // A possibly-sent mutating request is uncertain and must never be replayed.
    for code in [
        "RPC_WS_DEADLINE",
        "RPC_WS_UNAVAILABLE",
        "RPC_WS_BLOCKED",
        "RPC_WS_INTERRUPTED",
    ] {
        let mut sent = not_sent(code);
        sent.uncertain = true;
        assert!(!super::ws_failure_allows_http_fallback(&sent), "{code}");
    }
    // A definitive Host answer is not a transport miss.
    for code in [
        "RPC_WS_REMOTE",
        "RPC_WS_RESULT",
        "RPC_WS_SCHEMA",
        "RPC_WS_OVERLOAD",
    ] {
        assert!(
            !super::ws_failure_allows_http_fallback(&not_sent(code)),
            "{code}"
        );
    }
}

fn local_link_record(id: &str, environment_id: &str, token: &str) -> StoredMachine {
    StoredMachine {
        id: id.into(),
        name: "This computer (local sync)".into(),
        endpoint: "http://127.0.0.1:3774".into(),
        environment_id: environment_id.into(),
        token: token.into(),
        ssh: None,
        local_host: true,
        proof_seed: None,
        tls_ca_pin: None,
    }
}

const LOCAL_NAME: &str = "This computer (local sync)";

#[test]
fn a_repaired_local_pairing_replaces_the_token_and_keeps_the_machine_id() {
    let mut machines = vec![
        saved("mac", "me@192.168.1.5"),
        local_link_record("local", "env-1", "old-token"),
    ];
    let repaired = apply_local_repair(
        &mut machines,
        "local",
        "env-1",
        "new-token",
        None,
        LOCAL_NAME,
    )
    .unwrap();
    assert_eq!(repaired.id, "local");
    assert_eq!(repaired.token, "new-token");
    assert_eq!(machines.len(), 2);
    assert_eq!(
        machines.iter().find(|m| m.id == "local").unwrap().token,
        "new-token"
    );
}

#[test]
fn a_repair_that_reaches_another_host_replaces_the_record() {
    let mut machines = vec![local_link_record("local", "env-1", "old-token")];
    let repaired = apply_local_repair(
        &mut machines,
        "local",
        "env-2",
        "new-token",
        None,
        LOCAL_NAME,
    )
    .unwrap();
    assert_ne!(repaired.id, "local");
    assert_eq!(repaired.environment_id, "env-2");
    assert!(repaired.local_host);
    assert_eq!(machines.len(), 1);
    assert_eq!(machines[0].id, repaired.id);
}

#[test]
fn non_local_and_ssh_machines_are_never_repaired() {
    let mut remote = local_link_record("remote", "env-r", "old-token");
    remote.name = "Office".into();
    remote.local_host = false;
    remote.endpoint = "http://192.168.1.5:3774".into();
    let mut machines = vec![saved("mac", "me@127.0.0.1"), remote];
    let before = serde_json::to_value(&machines).unwrap();
    for id in ["mac", "remote", "missing"] {
        assert!(
            apply_local_repair(&mut machines, id, "env-r", "new-token", None, LOCAL_NAME).is_err()
        );
    }
    assert_eq!(serde_json::to_value(&machines).unwrap(), before);
}

fn http_reply(status: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}
{headers}Content-Type: application/json
Content-Length: {}

{body}",
        body.len()
    )
}

/// One HTTP exchange: the raw request head is sent back to the test, then `reply` is written.
fn serve_once(reply: String) -> (String, std::sync::mpsc::Receiver<String>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (sent, received) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buffer = vec![0u8; 8192];
        let mut length = 0;
        // Read the whole request: closing with an unread body resets the connection, and the
        // client may then lose the reply.
        let complete = |received: &[u8]| {
            let Some(head) = received.windows(4).position(|window| window == b"\r\n\r\n") else {
                return false;
            };
            let body = String::from_utf8_lossy(&received[..head])
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())?
                })
                .unwrap_or(0);
            received.len() >= head + 4 + body
        };
        while !complete(&buffer[..length]) {
            let read = stream.read(&mut buffer[length..]).unwrap();
            if read == 0 {
                break;
            }
            length += read;
        }
        sent.send(String::from_utf8_lossy(&buffer[..length]).into_owned())
            .unwrap();
        stream.write_all(reply.as_bytes()).unwrap();
    });
    (endpoint, received)
}

#[test]
fn provider_binary_unavailable_keeps_its_http_error_code() {
    let (endpoint, _received) = serve_once(http_reply(
        "400 Bad Request",
        "",
        r#"{"error":"Provider CLI is missing","code":"PROVIDER_BINARY_UNAVAILABLE"}"#,
    ));
    let error = super::rpc(
        &endpoint,
        "fixture-token",
        Some("fixture-env"),
        "harness.command",
        serde_json::json!({"command":"binary.resolve","args":{"provider":"codex"}}),
    )
    .unwrap_err();
    assert_eq!(
        error,
        "Host rejected request: [PROVIDER_BINARY_UNAVAILABLE] Provider CLI is missing"
    );
}

#[test]
fn a_credential_with_a_key_signs_its_http_request_for_that_machine() {
    let (endpoint, received) = serve_once(http_reply("200 OK", "", "{\"result\":{}}"));
    let token = "signed-http-fixture-token";
    let _signing = super::device_proof::PendingProof::new(token, "env-signed", [7u8; 32]);
    super::rpc(
        &endpoint,
        token,
        Some("env-signed"),
        "projects.list",
        serde_json::json!({}),
    )
    .unwrap();
    let head = received.recv().unwrap();
    let proof = head
        .lines()
        .find_map(|line| {
            line.strip_prefix("dpop: ")
                .or_else(|| line.strip_prefix("DPoP: "))
        })
        .expect("the request carries a proof");
    assert_eq!(proof.split('.').count(), 3);
    use base64::Engine as _;
    let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(proof.split('.').nth(1).unwrap())
        .unwrap();
    let claims: serde_json::Value = serde_json::from_slice(&claims).unwrap();
    assert_eq!(claims["htm"], "POST");
    assert_eq!(claims["htu"], "/rpc");
    assert_eq!(claims["eid"], "env-signed");
}

#[test]
fn an_unbound_credential_sends_no_proof_and_a_proof_refusal_asks_for_a_private_re_pair() {
    let (endpoint, received) = serve_once(http_reply(
        "401 Unauthorized",
        "X-Bycoda-Auth-Stage: proof
",
        "{\"error\":\"Device proof is missing or invalid\",\"reason\":\"proof-required\"}",
    ));
    let error = super::rpc(
        &endpoint,
        "unbound-http-fixture-token",
        Some("env-unbound"),
        "environment.describe",
        serde_json::json!({}),
    )
    .unwrap_err();
    assert!(!received.recv().unwrap().to_lowercase().contains("dpop:"));
    assert!(
        error.contains("[RPC_AUTHORIZATION] [RPC_PROOF_REQUIRED]"),
        "{error}"
    );
    assert!(error.contains("private connection"), "{error}");
}

#[test]
fn missing_credential_key_recovers_metadata_and_allows_disconnect_and_re_pairing() {
    let dir = std::env::temp_dir().join(format!("bycoda-missing-key-{}", uuid::Uuid::new_v4()));
    let path = dir.join("remote-machines.json");
    let state = RemoteConnections::default();
    let old_key = vec![0x41; 32];
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(old_key)),
    );

    let seed = device_proof::encode_seed(&[9u8; 32]);
    let local = StoredMachine {
        id: "local".into(),
        name: "This computer (local sync)".into(),
        endpoint: "http://127.0.0.1:3776".into(),
        environment_id: "env-local".into(),
        token: "local-secret-token".into(),
        ssh: None,
        local_host: true,
        proof_seed: Some(seed.clone()),
        tls_ca_pin: None,
    };
    let mut remote_keep = saved("remote-keep", "owner@keep");
    remote_keep.proof_seed = Some(seed.clone());
    let mut remote_drop = saved("remote-drop", "owner@drop");
    remote_drop.proof_seed = Some(seed);
    let ssh_only = json!({
        "kind": "ssh",
        "id": "ssh-only",
        "name": "Standalone",
        "sshEndpoint": {"host": "example.invalid", "port": 22},
        "metadata": {"group": "Infra", "favorite": true}
    });

    let mut local_val = serde_json::to_value(&local).unwrap();
    local_val["metadata"] = json!({"group": "Local"});
    let mut keep_val = serde_json::to_value(&remote_keep).unwrap();
    keep_val["metadata"] = json!({"group": "Work"});
    let drop_val = serde_json::to_value(&remote_drop).unwrap();
    write_store_values(&path, &[local_val, keep_val, drop_val, ssh_only.clone()]).unwrap();
    assert!(credential_store::has_sealed_tokens(
        &read_store_values(&path).unwrap()
    ));

    // Simulate OS credential store reset (keyring::Error::NoEntry).
    credential_store::set_test_key_state(&path, Some(credential_store::TestKeyState::Missing));

    let recovered = read(&path).unwrap();
    assert_eq!(recovered.len(), 3);
    for machine in &recovered {
        assert!(machine.token.is_empty());
        assert!(machine.proof_seed.is_none());
    }
    let recovered_local = recovered.iter().find(|m| m.id == "local").unwrap();
    assert!(recovered_local.local_host);
    assert_eq!(recovered_local.endpoint, "http://127.0.0.1:3776");
    let recovered_keep = recovered.iter().find(|m| m.id == "remote-keep").unwrap();
    assert_eq!(recovered_keep.ssh.as_ref().unwrap().target, "owner@keep");

    // Cleared-token machines fail closed with [RPC_AUTHORIZATION] without dialing the network,
    // which also lets local_host startup checks trigger automatic local re-pairing.
    let rpc_err = machine_rpc(
        &state,
        recovered_local,
        "environment.describe",
        json!({}),
        true,
    )
    .unwrap_err();
    assert!(rpc_err.contains("[RPC_AUTHORIZATION]"), "{rpc_err}");
    let direct_err = super::rpc(
        &recovered_local.endpoint,
        &recovered_local.token,
        None,
        "environment.describe",
        json!({}),
    )
    .unwrap_err();
    assert!(direct_err.contains("[RPC_AUTHORIZATION]"), "{direct_err}");

    // Removing a paired machine works while the key is missing and keeps SSH records & metadata.
    disconnect_saved_machine(&state, &path, "remote-drop").unwrap();
    let after_disconnect = read(&path).unwrap();
    assert_eq!(after_disconnect.len(), 2);
    assert!(after_disconnect.iter().all(|m| m.id != "remote-drop"));
    assert!(read_store_values(&path).unwrap().contains(&ssh_only));

    // Re-pairing the local Host creates a fresh key in the OS credential store and seals the new
    // credential while keeping the remaining un-repaired remote machine and SSH record intact.
    let new_seed = device_proof::encode_seed(&[3u8; 32]);
    let mut machines = read(&path).unwrap();
    apply_local_repair(
        &mut machines,
        "local",
        "env-local",
        "fresh-local-token",
        Some(new_seed.clone()),
        "This computer (local sync)",
    )
    .unwrap();
    write(&path, &machines).unwrap();

    let raw = read_store_values(&path).unwrap();
    assert!(raw.contains(&ssh_only));
    let raw_local = raw.iter().find(|r| r["id"] == "local").unwrap();
    assert!(credential_store::has_sealed_tokens(std::slice::from_ref(
        raw_local
    )));
    assert_eq!(raw_local["metadata"]["group"], "Local");
    let raw_keep = raw.iter().find(|r| r["id"] == "remote-keep").unwrap();
    assert_eq!(raw_keep["metadata"]["group"], "Work");

    let reloaded = read(&path).unwrap();
    let reloaded_local = reloaded.iter().find(|m| m.id == "local").unwrap();
    assert_eq!(reloaded_local.token, "fresh-local-token");
    assert_eq!(
        reloaded_local.proof_seed.as_deref(),
        Some(new_seed.as_str())
    );
    let reloaded_keep = reloaded.iter().find(|m| m.id == "remote-keep").unwrap();
    assert!(reloaded_keep.token.is_empty());
    assert!(reloaded_keep.proof_seed.is_none());

    credential_store::set_test_key_state(&path, None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn unavailable_credential_store_fails_closed_and_preserves_sealed_tokens() {
    let dir = std::env::temp_dir().join(format!("bycoda-locked-key-{}", uuid::Uuid::new_v4()));
    let path = dir.join("remote-machines.json");
    let state = RemoteConnections::default();
    let old_key = vec![0x52; 32];
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(old_key.clone())),
    );

    let machine = saved("host-a", "owner@host-a");
    write(&path, &[machine]).unwrap();
    let before_bytes = std::fs::read(&path).unwrap();

    // Simulate temporarily locked/unavailable credential store (non-NoEntry).
    credential_store::set_test_key_state(&path, Some(credential_store::TestKeyState::Unavailable));
    assert!(read(&path).is_err());
    assert!(read_uncached(&path).is_err());
    assert!(disconnect_saved_machine(&state, &path, "host-a").is_err());
    assert!(write(&path, &[saved("host-b", "owner@host-b")]).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before_bytes);

    // Once the credential store unlocks, the original secrets open cleanly.
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(old_key)),
    );
    let loaded = read(&path).unwrap();
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].token, "secret-token");

    credential_store::set_test_key_state(&path, None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn tampered_ciphertext_with_existing_key_still_fails_decryption() {
    let dir = std::env::temp_dir().join(format!("bycoda-tampered-key-{}", uuid::Uuid::new_v4()));
    let path = dir.join("remote-machines.json");
    let key_a = vec![0x63; 32];
    let key_b = vec![0x74; 32];
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(key_a.clone())),
    );
    write(&path, &[saved("host-a", "owner@host-a")]).unwrap();

    // A different existing key must fail decryption, never silently clear tokens.
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(key_b)),
    );
    assert!(read(&path).is_err());
    assert!(read_uncached(&path).is_err());

    // Tampered ciphertext under the real key must fail decryption.
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(key_a)),
    );
    let mut records = read_store_values(&path).unwrap();
    records[0]["token"] = json!("sealed:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    write_store_values_inner(&path, &records).unwrap();
    assert!(read(&path).is_err());
    assert!(read_uncached(&path).is_err());

    credential_store::set_test_key_state(&path, None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn missing_key_recovery_does_not_cache_cleared_secrets_if_key_returns() {
    let dir = std::env::temp_dir().join(format!("bycoda-nocache-key-{}", uuid::Uuid::new_v4()));
    let path = dir.join("remote-machines.json");
    let old_key = vec![0x85; 32];
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(old_key.clone())),
    );
    write(&path, &[saved("host-a", "owner@host-a")]).unwrap();

    credential_store::set_test_key_state(&path, Some(credential_store::TestKeyState::Missing));
    let cleared = read_shared(&path).unwrap();
    assert!(cleared[0].token.is_empty());

    // Without touching the file on disk, restoring the key must immediately decrypt again.
    credential_store::set_test_key_state(
        &path,
        Some(credential_store::TestKeyState::Present(old_key)),
    );
    let restored = read_shared(&path).unwrap();
    assert_eq!(restored[0].token, "secret-token");

    credential_store::set_test_key_state(&path, None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn retrying_ws_and_http_fallback_share_one_deadline_and_skip_local_refusal_restack() {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    assert!(!super::http_fallback_to_retrying_ws(
        super::transport_health::LOCAL_HOST_REFUSED
    ));
    assert!(!super::http_fallback_to_retrying_ws(
        super::transport_health::LOCAL_HOST_UPDATING
    ));
    assert!(super::http_fallback_to_retrying_ws(
        "Host rejected request: Unsupported host method"
    ));
    assert!(super::http_fallback_to_retrying_ws(
        super::CONNECTION_REFUSED
    ));
    assert!(!super::http_fallback_to_retrying_ws(
        "Host rejected request: Workspace is busy"
    ));

    // When WS is already retrying and local HTTP returned LOCAL_HOST_REFUSED,
    // do not stack another retrying WS admission wait.
    let ws_called = Cell::new(false);
    let result = super::dispatch_ws_or_http(
        true,
        Instant::now() + Duration::from_secs(10),
        |_| {
            ws_called.set(true);
            Err(super::WsFailure::local("RPC_WS_DEADLINE", "deadline"))
        },
        |_| Ok(json!({})),
        |_| Err(super::transport_health::LOCAL_HOST_REFUSED.into()),
    );
    assert_eq!(
        result.unwrap_err(),
        super::transport_health::LOCAL_HOST_REFUSED
    );
    assert!(!ws_called.get());

    // WS-only method over retrying lane still falls back to WS while deadline remains.
    let ws_called = Cell::new(false);
    let ws_bound = Cell::new(None);
    let result = super::dispatch_ws_or_http(
        true,
        Instant::now() + Duration::from_secs(10),
        |bound| {
            ws_called.set(true);
            ws_bound.set(bound);
            Err(super::WsFailure::local("RPC_WS_REMOTE", "ws ran"))
        },
        |_| Ok(json!({})),
        |_| Err("Host rejected request: Unsupported host method".into()),
    );
    assert!(ws_called.get());
    assert!(ws_bound.get().is_none());
    assert_eq!(result.unwrap_err(), "Host rejected request: ws ran");

    // In WS-first mode, an elapsed shared deadline skips HTTP instead of stacking a fresh 30s/10s wait.
    let http_called = Cell::new(false);
    let expired = Instant::now() - Duration::from_millis(1);
    let result = super::dispatch_ws_or_http(
        false,
        expired,
        |_| {
            Err(super::WsFailure::local(
                "RPC_WS_DEADLINE",
                "admission elapsed",
            ))
        },
        |_| Ok(json!({})),
        |_| {
            http_called.set(true);
            Ok(json!({}))
        },
    );
    assert!(!http_called.get());
    assert!(result.unwrap_err().contains("RPC_WS_DEADLINE"));

    // When time remains after a WS failure, HTTP receives the exact shared deadline.
    let shared_deadline = Instant::now() + Duration::from_secs(20);
    let observed_http_deadline = Cell::new(None);
    let result = super::dispatch_ws_or_http(
        false,
        shared_deadline,
        |_| {
            Err(super::WsFailure::local(
                "RPC_WS_DEADLINE",
                "admission elapsed",
            ))
        },
        |_| Ok(json!({})),
        |deadline| {
            observed_http_deadline.set(Some(deadline));
            Ok(json!({"ok": true}))
        },
    );
    assert_eq!(result.unwrap(), json!({"ok": true}));
    assert_eq!(observed_http_deadline.get(), Some(shared_deadline));
}

#[test]
fn classify_discovery_failure_preserves_allowlisted_causes_without_leaking_secrets() {
    let cases = [
        (
            "Host rejected request [RPC_AUTHORIZATION] Bearer super-secret-token",
            "RPC_WS_IDENTITY",
            "[RPC_AUTHORIZATION]",
        ),
        (
            "Host rejected request [RPC_PROOF_REQUIRED] token=secret123",
            "RPC_WS_IDENTITY",
            "[RPC_PROOF_REQUIRED]",
        ),
        (
            "Host identity changed. Add this machine again before continuing.",
            "RPC_WS_IDENTITY",
            "Saved Host identity changed",
        ),
        (
            "Host rejected request [RPC_ROUTE_REJECTED] password=hunter2",
            "RPC_WS_BLOCKED",
            "[RPC_ROUTE_REJECTED]",
        ),
        (
            "Machine connection is disabled",
            "RPC_WS_DISABLED",
            "Machine connection is disabled",
        ),
        (
            "Host is not running on the machine (Bearer secret)",
            "RPC_WS_UNAVAILABLE",
            "Host is not running on the machine",
        ),
        (
            "SSH connection failed: ssh -i /secret/key user@host: Host key verification failed.",
            "RPC_WS_SSH",
            "Host key verification failed",
        ),
        (
            "SSH connection failed: user@host: Permission denied (publickey). token=xyz",
            "RPC_WS_SSH",
            "Permission denied",
        ),
        (
            "Machine is unreachable. [RPC_DNS] host.internal",
            "RPC_WS_UNAVAILABLE",
            "[RPC_DNS]",
        ),
        (
            "[RPC_TIMEOUT] timed out contacting Bearer abc",
            "RPC_WS_DEADLINE",
            "[RPC_TIMEOUT]",
        ),
        (
            "Unexpected native error containing Bearer top-secret-value and password=hunter2",
            "RPC_WS_DISCOVERY",
            "Authenticated Host discovery failed",
        ),
    ];
    for (raw, expected_code, expected_fragment) in cases {
        let failure = super::classify_discovery_failure(raw);
        assert_eq!(failure.code, expected_code, "raw={raw}");
        assert!(
            failure.message.contains(expected_fragment),
            "raw={raw}, message={}",
            failure.message
        );
        assert!(!failure.message.contains("super-secret-token"));
        assert!(!failure.message.contains("secret123"));
        assert!(!failure.message.contains("hunter2"));
        assert!(!failure.message.contains("top-secret-value"));
        assert!(!failure.message.contains("/secret/key"));
        assert!(!failure.uncertain);
    }
}
