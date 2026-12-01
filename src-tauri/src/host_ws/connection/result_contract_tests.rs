//! One result that drifts from its contract fails only that request; the lane
//! keeps serving later calls instead of blocking until restart.
use crate::host_ws::tests::{accept, hello, next, result, Server};
use crate::host_ws::{HostWsBroker, RequestOptions};
use serde_json::json;

#[test]
fn result_contract_drift_fails_only_that_request() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let drifted = next(&mut socket).await;
        result(&mut socket, &drifted, json!({"unexpected": true})).await;
        let healthy = next(&mut socket).await;
        result(
            &mut socket,
            &healthy,
            json!([{"id":"after","cwd":"/fixture","name":"fixture"}]),
        )
        .await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let list = || {
        broker.request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
    };
    let refused = list().unwrap_err();
    // A refused result is its own code: RPC_WS_SCHEMA means the lane itself was closed.
    assert_eq!(refused.code, "RPC_WS_RESULT");
    assert!(!refused.uncertain, "a read is safe to ask again");
    let reply = list().unwrap();
    // Same generation: the connection never closed or reopened for the refused result.
    assert_eq!(reply.generation, refused.generation.unwrap());
    assert_eq!(reply.result[0]["id"], "after");
    broker.shutdown();
}

/// The Host may have run the command before its result failed the contract, so the
/// refusal stays uncertain, keeps the durable identity and leaves the lane serving.
#[test]
fn refused_command_result_stays_uncertain_and_keeps_the_lane_ready() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["commands.dispatch", "projects.list"],
            "host.1",
        )
        .await;
        let command = next(&mut socket).await;
        result(&mut socket, &command, json!({"unexpected": true})).await;
        let healthy = next(&mut socket).await;
        assert_eq!(healthy["method"], "projects.list");
        result(&mut socket, &healthy, json!([])).await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let refused = broker
        .request(
            &route,
            "window.a",
            "commands.dispatch",
            json!({"type":"compact","commandId":"refused.command.1","sessionId":"session.1"}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(refused.code, "RPC_WS_RESULT");
    assert!(refused.uncertain && !refused.unsupported);
    assert_eq!(refused.command_id.as_deref(), Some("refused.command.1"));
    let reply = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(reply.generation, refused.generation.unwrap());
    broker.shutdown();
}

/// Room requests carry their thread scope instead of a session; refusing them lost each
/// already-claimed request until the Host's relay deadline.
#[test]
fn desktop_relay_take_accepts_session_and_room_requests() {
    let contracts = crate::host_ws::schema::Contracts::get().unwrap();
    let take = &contracts.methods["native.services.conversation.desktop.take"].result;
    let base = |extra: serde_json::Value| {
        let mut request = json!({"id":"r","action":"privacy.scope.capture","input":{},"environmentId":"host.1","deadline":1});
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        request
    };
    assert!(take.is_valid(&json!([
        base(json!({"cwd":"/p","sessionId":"s"})),
        base(json!({"threadId":"t","projectId":"p","targetProjectCwd":"/p"})),
        base(json!({"threadId":"t"})),
    ])));
    assert!(!take.is_valid(&json!([base(json!({}))])));
    assert!(!take.is_valid(&json!([base(json!({"threadId":"t","unexpected":true}))])));
}
