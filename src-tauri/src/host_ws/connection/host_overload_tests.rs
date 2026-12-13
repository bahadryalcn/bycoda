//! A Host that refuses a request for capacity did not run it: the failure is a
//! retryable overload, not a definitive refusal, so the views keep their last
//! data and retry instead of reporting the request as rejected.
use crate::host_ws::tests::{accept, hello, next, result, Server};
use crate::host_ws::{HostWsBroker, NativeEvent, RequestOptions};
use futures_util::SinkExt;
use serde_json::json;
use std::{
    sync::{mpsc, Arc},
    thread,
    time::Duration,
};
use tokio_tungstenite::tungstenite::Message;

fn not_sent_overload(id: &serde_json::Value) -> Message {
    Message::Text(
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32004,
                "message": "Connection message rate limit exceeded; retry later.",
                "data": {
                    "category": "overload",
                    "retryable": true,
                    "delivery": "not-sent"
                }
            }
        })
        .to_string()
        .into(),
    )
}

#[test]
fn host_capacity_refusal_is_a_retryable_overload() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let read = next(&mut socket).await;
        socket.send(not_sent_overload(&read["id"])).await.unwrap();
    });
    let broker = HostWsBroker::default();
    let error = broker
        .request(
            &server.route(),
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(error.code, "RPC_WS_OVERLOAD");
    assert!(!error.uncertain);
    broker.shutdown();
}

#[test]
fn typed_not_sent_overload_on_subscription_ack_retries_without_disconnecting_or_dropping_reads() {
    let (ack_done_tx, ack_done_rx) = mpsc::sync_channel(1);
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["subscriptions.open", "subscriptions.ack", "projects.list"],
            "host.1",
        )
        .await;
        let open = next(&mut socket).await;
        assert_eq!(open["method"], "subscriptions.open");
        let wire_sub = open["params"]["subscriptionId"]
            .as_str()
            .unwrap()
            .to_owned();
        result(
            &mut socket,
            &open,
            json!({"subscriptionId": wire_sub, "streamId": "stream.1"}),
        )
        .await;
        socket
            .send(Message::Text(
                json!({
                    "jsonrpc": "2.0",
                    "method": "subscription.event",
                    "params": {
                        "subscriptionId": wire_sub,
                        "streamId": "stream.1",
                        "cursor": {"epoch": "epoch.1", "sequence": 1},
                        "kind": "snapshot",
                        "data": {"projects": []}
                    }
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        let mut first_ack_id: Option<String> = None;
        let mut read_req: Option<serde_json::Value> = None;
        let mut ack_retried = false;
        while !(ack_retried && read_req.is_some()) {
            let frame = next(&mut socket).await;
            match frame["method"].as_str() {
                Some("subscriptions.ack") => {
                    let id = frame["id"].as_str().unwrap().to_owned();
                    if let Some(first) = &first_ack_id {
                        assert_ne!(&id, first, "retried ack must use a fresh wire request id");
                        result(&mut socket, &frame, json!({"accepted": true})).await;
                        ack_retried = true;
                        let _ = ack_done_tx.send(());
                    } else {
                        first_ack_id = Some(id);
                        socket.send(not_sent_overload(&frame["id"])).await.unwrap();
                    }
                }
                Some("projects.list") => {
                    read_req = Some(frame);
                }
                other => panic!("unexpected method {other:?}"),
            }
        }
        let read = read_req.unwrap();
        result(&mut socket, &read, json!([])).await;
        tokio::task::spawn_blocking(move || done_rx.recv().unwrap())
            .await
            .unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let (event_tx, event_rx) = mpsc::sync_channel(4);
    broker
        .attach(
            &route,
            "window.a",
            Arc::new(move |event| {
                if let NativeEvent::Subscription { event, .. } = event {
                    let _ = event_tx.send(event);
                }
            }),
        )
        .unwrap();
    let opened = broker
        .request(
            &route,
            "window.a",
            "subscriptions.open",
            json!({"subscriptionId": "logical.1", "target": {"kind": "environment"}}),
            RequestOptions::default(),
        )
        .unwrap();
    let generation = opened.generation;
    let snapshot = event_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(snapshot["params"]["kind"], "snapshot");
    let ack = broker
        .request(
            &route,
            "window.a",
            "subscriptions.ack",
            json!({"subscriptionId": "logical.1", "cursor": {"epoch": "epoch.1", "sequence": 1}}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(ack.generation, generation);
    let read = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(
        read.generation, generation,
        "typed not-sent overload must retry on the same socket without disconnecting reads"
    );
    ack_done_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    done_tx.send(()).unwrap();
    broker.shutdown();
}

#[test]
fn typed_not_sent_overload_on_subscription_open_retries_with_fresh_id_on_same_socket() {
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["subscriptions.open"], "host.1").await;
        let first = next(&mut socket).await;
        assert_eq!(first["method"], "subscriptions.open");
        socket.send(not_sent_overload(&first["id"])).await.unwrap();
        let retry = next(&mut socket).await;
        assert_eq!(retry["method"], "subscriptions.open");
        assert_ne!(retry["id"], first["id"]);
        result(
            &mut socket,
            &retry,
            json!({"subscriptionId": retry["params"]["subscriptionId"], "streamId": "stream.retried"}),
        )
        .await;
        tokio::task::spawn_blocking(move || done_rx.recv().unwrap())
            .await
            .unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let reply = broker
        .request(
            &route,
            "window.a",
            "subscriptions.open",
            json!({"subscriptionId": "logical.open", "target": {"kind": "environment"}}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(reply.result["streamId"], "stream.retried");
    done_tx.send(()).unwrap();
    broker.shutdown();
}

#[test]
fn exhausted_not_sent_overload_retries_reconnect_without_blocking_lane() {
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut first = accept(&listener).await;
        hello(
            &mut first,
            &["subscriptions.open", "subscriptions.close"],
            "host.1",
        )
        .await;
        // Initial attempt plus 3 retries all receive typed not-sent overload.
        for _ in 0..4 {
            let open = next(&mut first).await;
            assert_eq!(open["method"], "subscriptions.open");
            first.send(not_sent_overload(&open["id"])).await.unwrap();
        }
        drop(first);
        let mut second = accept(&listener).await;
        hello(
            &mut second,
            &["subscriptions.open", "subscriptions.close"],
            "host.1",
        )
        .await;
        ready_tx.send(()).unwrap();
        let open = next(&mut second).await;
        assert_eq!(open["method"], "subscriptions.open");
        result(
            &mut second,
            &open,
            json!({"subscriptionId": open["params"]["subscriptionId"], "streamId": "stream.recovered"}),
        )
        .await;
        tokio::task::spawn_blocking(move || done_rx.recv().unwrap())
            .await
            .unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let failed = broker.request(
        &route,
        "window.a",
        "subscriptions.open",
        json!({"subscriptionId": "first", "target": {"kind": "environment"}}),
        RequestOptions::default(),
    );
    assert!(failed.is_err());
    ready_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let recovered = broker
        .request(
            &route,
            "window.a",
            "subscriptions.open",
            json!({"subscriptionId": "second", "target": {"kind": "environment"}}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(recovered.result["streamId"], "stream.recovered");
    done_tx.send(()).unwrap();
    broker.shutdown();
}

#[test]
fn subscription_control_burst_does_not_starve_ordinary_controls() {
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["subscriptions.open", "connection.probe"],
            "host.1",
        )
        .await;
        let mut opens = Vec::new();
        let mut probe_answered = false;
        while opens.len() < 10 || !probe_answered {
            let frame = next(&mut socket).await;
            match frame["method"].as_str() {
                Some("subscriptions.open") => opens.push(frame),
                Some("connection.probe") => {
                    result(
                        &mut socket,
                        &frame,
                        json!({"environmentId": "host.1", "connectionId": "conn.1"}),
                    )
                    .await;
                    probe_answered = true;
                }
                other => panic!("unexpected method {other:?}"),
            }
        }
        for (index, open) in opens.into_iter().enumerate() {
            result(
                &mut socket,
                &open,
                json!({
                    "subscriptionId": open["params"]["subscriptionId"],
                    "streamId": format!("stream.{index}")
                }),
            )
            .await;
        }
        tokio::task::spawn_blocking(move || done_rx.recv().unwrap())
            .await
            .unwrap();
    });
    let broker = Arc::new(HostWsBroker::default());
    let route = server.route();
    broker.attach(&route, "window.a", Arc::new(|_| {})).unwrap();
    // Hold 10 concurrent subscription opens (past maxControlJobsPerDevice = 8).
    let opens: Vec<_> = (0..10)
        .map(|index| {
            let broker = broker.clone();
            let route = route.clone();
            thread::spawn(move || {
                broker
                    .request(
                        &route,
                        "window.a",
                        "subscriptions.open",
                        json!({
                            "subscriptionId": format!("sub.{index}"),
                            "target": {"kind": "project", "projectId": format!("project.{index}")}
                        }),
                        RequestOptions::default(),
                    )
                    .unwrap()
            })
        })
        .collect();
    // Ordinary control must not fail with RPC_WS_OVERLOAD or stall behind subscription opens.
    let probe = broker
        .request(
            &route,
            "window.a",
            "connection.probe",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(probe.result["environmentId"], "host.1");
    for handle in opens {
        handle.join().unwrap();
    }
    done_tx.send(()).unwrap();
    broker.shutdown();
}
