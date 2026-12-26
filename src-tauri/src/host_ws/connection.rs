//! One native pipe: handshake, reconnect scheduler, multiplexing and flow control.
use super::{
    bulk,
    demand::{DemandUnion, Effects, MemberId, Notice, Operation, OperationKind},
    local_endpoints,
    permits::ResourceScope,
    Contracts, NativeEvent, Request, Shared, WsFailure, WsReply,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{net::TcpStream, sync::mpsc as channel, time};
use tokio_tungstenite::{
    client_async_tls_with_config,
    tungstenite::{
        client::IntoClientRequest,
        error::UrlError,
        http::{header, HeaderValue},
        protocol::WebSocketConfig,
        Error, Message,
    },
    MaybeTlsStream, WebSocketStream,
};
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Budgets of one connection attempt, one per phase. A slow link spends its time in
/// round trips, so a single budget over the whole attempt fails a connection that is
/// progressing; each phase instead gets its own bound and the attempt as a whole is
/// bounded by their sum. A phase that exhausts its budget fails as `unavailable`
/// (temporary) and falls to the normal retry schedule.
struct HandshakePhases {
    /// TCP connect, including name resolution.
    transport: Duration,
    /// TLS (certificate verification) and the HTTP upgrade. The Host spends up to one
    /// handshake budget on authenticating the upgrade, so this gets two.
    upgrade: Duration,
    /// Authenticated `connection.hello` exchange; the Host allows one budget after open.
    hello: Duration,
}
impl HandshakePhases {
    fn new(contracts: &Contracts) -> Self {
        let base = contracts.duration("handshakeTimeoutMs");
        Self {
            transport: base,
            upgrade: base * 2,
            hello: base,
        }
    }
}

/// Runs one handshake phase under its own budget. Only a timeout is reported here;
/// the phase's own failure keeps its authentication/identity/schema classification.
async fn within<T>(
    shared: &Shared,
    generation: u64,
    phase: &'static str,
    budget: Duration,
    work: impl std::future::Future<Output = Result<T, (&'static str, bool)>>,
) -> Result<T, (&'static str, bool)> {
    let started = Instant::now();
    match time::timeout(budget, work).await {
        Ok(result) => result,
        Err(_) => {
            shared.timed_out(generation, phase, started.elapsed());
            Err(("unavailable", false))
        }
    }
}

/// Same address derivation as `connect_async`, so the TLS connector, the default
/// verification and the Nagle setting do not change; only the phases are separated.
async fn open_transport(
    request: &tokio_tungstenite::tungstenite::http::Request<()>,
) -> Result<TcpStream, (&'static str, bool)> {
    let uri = request.uri();
    let host = uri
        .host()
        .map(|host| host.trim_start_matches('[').trim_end_matches(']'))
        .ok_or(("identity", true))?;
    let port = uri
        .port_u16()
        .or_else(|| match uri.scheme_str() {
            Some("wss") => Some(443),
            Some("ws") => Some(80),
            _ => None,
        })
        .ok_or_else(|| upgrade_error(&Error::Url(UrlError::UnsupportedUrlScheme)))?;
    let socket = TcpStream::connect((host, port))
        .await
        .map_err(|error| upgrade_error(&Error::Io(error)))?;
    socket
        .set_nodelay(true)
        .map_err(|error| upgrade_error(&Error::Io(error)))?;
    Ok(socket)
}

struct Connected {
    socket: Socket,
    methods: HashSet<String>,
    capabilities: HashSet<String>,
}
impl Connected {
    fn supports(&self, contracts: &Contracts, method: &str) -> bool {
        self.methods.contains(method)
            && contracts.methods.get(method).is_some_and(|definition| {
                definition
                    .required_capability
                    .as_ref()
                    .is_none_or(|capability| self.capabilities.contains(capability))
            })
    }
}

fn socket_error(error: &Error) -> (&'static str, bool) {
    match error {
        Error::Http(response) if matches!(response.status().as_u16(), 401 | 403) => {
            ("authentication", true)
        }
        Error::Http(response) if matches!(response.status().as_u16(), 404 | 405 | 426) => {
            ("unsupported", true)
        }
        Error::Tls(_) => ("authentication", true),
        _ => ("unavailable", false),
    }
}

mod reauthentication;
use reauthentication::{unauthorized_disposition, upgrade_error};

// A well-formed error response is not itself a protocol error. Older Hosts may
// omit category; only explicit identity/authentication/schema evidence blocks.
pub(super) fn remote_error_class(value: &Value) -> (&'static str, bool) {
    match value["error"]["data"]["category"].as_str() {
        Some("authentication") => ("authentication", true),
        Some("identity") => ("identity", true),
        Some("schema") => ("schema", true),
        Some("unsupported") => ("unsupported", true),
        Some("overload") => ("overload", false),
        _ => match value["error"]["code"].as_i64() {
            Some(-32700 | -32600) => ("schema", true),
            Some(-32601) => ("unsupported", true),
            Some(-32001) => ("authentication", true),
            Some(-32002) => ("identity", true),
            Some(-32004) => ("overload", false),
            _ => ("unavailable", false),
        },
    }
}

async fn connect(
    shared: &Shared,
    contracts: &Contracts,
    generation: u64,
) -> Result<Connected, (&'static str, bool)> {
    let mut request = shared
        .route
        .endpoint
        .as_str()
        .into_client_request()
        .map_err(|_| ("identity", true))?;
    let mut authorization =
        HeaderValue::from_str(&format!("Bearer {}", shared.route.token.as_str()))
            .map_err(|_| ("authentication", true))?;
    authorization.set_sensitive(true);
    request
        .headers_mut()
        .insert(header::AUTHORIZATION, authorization);
    // The proof of a bound credential is checked once, on the upgrade.
    let path = request.uri().path().to_owned();
    if let Some(proof) =
        crate::remote::device_proof::header_for(shared.route.token.as_str(), "GET", &path)
    {
        let mut proof = HeaderValue::from_str(&proof).map_err(|_| ("authentication", true))?;
        proof.set_sensitive(true);
        request
            .headers_mut()
            .insert(crate::remote::device_proof::HEADER, proof);
    }
    request.headers_mut().insert(
        header::SEC_WEBSOCKET_PROTOCOL,
        HeaderValue::from_str(contracts.protocol()).map_err(|_| ("schema", true))?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(contracts.limit("maxMessageBytes")))
        .max_frame_size(Some(contracts.limit("maxMessageBytes")))
        .max_write_buffer_size(contracts.limit("maxSocketQueuedBytes"));
    let phases = HandshakePhases::new(contracts);
    let connector = crate::remote::pinned_tls::ws_connector(shared.route.tls_ca_pin())
        .map_err(|_| ("authentication", true))?;
    let stream = within(
        shared,
        generation,
        "handshake transport",
        phases.transport,
        open_transport(&request),
    )
    .await?;
    let socket = within(
        shared,
        generation,
        "handshake upgrade",
        phases.upgrade,
        async {
            let (mut socket, response) =
                client_async_tls_with_config(request, stream, Some(config), connector)
                    .await
                    .map_err(|error| upgrade_error(&error))?;
            if response
                .headers()
                .get(header::SEC_WEBSOCKET_PROTOCOL)
                .and_then(|v| v.to_str().ok())
                != Some(contracts.protocol())
            {
                let _ = socket.close(None).await;
                // A Host that speaks another subprotocol still serves HTTP.
                return Err(("unsupported", true));
            }
            Ok(socket)
        },
    )
    .await?;
    within(
        shared,
        generation,
        "handshake hello",
        phases.hello,
        negotiate(shared, contracts, generation, socket),
    )
    .await
}

/// The authenticated hello: the Host identity, wire/schema versions and method set.
async fn negotiate(
    shared: &Shared,
    contracts: &Contracts,
    generation: u64,
    mut socket: Socket,
) -> Result<Connected, (&'static str, bool)> {
    let id = format!("hello.{generation}.{}", uuid::Uuid::new_v4());
    let hello = json!({"jsonrpc":"2.0","id":id,"method":"connection.hello","params":{
        "environmentId":shared.route.environment_id,"clientId":format!("desktop.{}", uuid::Uuid::new_v4()),
        "clientKind":"desktop", "supportedWireVersions":[contracts.manifest["wireVersion"]],
        "supportedSchemaVersions":[contracts.manifest["schemaVersion"]]}});
    if !contracts.methods["connection.hello"]
        .params
        .is_valid(&hello["params"])
    {
        return Err(("identity", true));
    }
    socket
        .send(Message::Text(hello.to_string().into()))
        .await
        .map_err(|error| socket_error(&error))?;
    while let Some(message) = socket.next().await {
        match message.map_err(|error| socket_error(&error))? {
            Message::Text(text) => {
                let value: Value = serde_json::from_str(&text).map_err(|_| ("schema", true))?;
                if !contracts.response.is_valid(&value) || value["id"] != id {
                    return Err(("schema", true));
                }
                if value.get("error").is_some() {
                    return Err(remote_error_class(&value));
                }
                let result = &value["result"];
                if !contracts.methods["connection.hello"]
                    .result
                    .is_valid(result)
                {
                    return Err(("schema", true));
                }
                if result["environmentId"] != shared.route.environment_id {
                    return Err(("identity", true));
                }
                if result["wireVersion"] != contracts.manifest["wireVersion"]
                    || result["schemaVersion"] != contracts.manifest["schemaVersion"]
                {
                    // App/Host version skew: the WebSocket lane is unusable, HTTP is not.
                    return Err(("unsupported", true));
                }
                let methods = result["methods"]
                    .as_array()
                    .ok_or(("schema", true))?
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|name| contracts.methods.contains_key(*name))
                    .map(str::to_owned)
                    .collect();
                let capabilities = result["capabilities"]
                    .as_array()
                    .ok_or(("schema", true))?
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect();
                return Ok(Connected {
                    socket,
                    methods,
                    capabilities,
                });
            }
            Message::Ping(data) => socket
                .send(Message::Pong(data))
                .await
                .map_err(|error| socket_error(&error))?,
            Message::Pong(_) => {}
            _ => return Err(("schema", true)),
        }
    }
    Err(("unavailable", false))
}

#[derive(Clone, Copy)]
enum ExpiryPhase {
    Pending,
    LateResult,
    LateBulkResult,
    SubscriptionWaiter,
}

fn expiry_failure(
    shared: &Shared,
    request: &Request,
    now: Instant,
    phase: ExpiryPhase,
) -> Option<(&'static str, &'static str)> {
    if !shared.active_epoch(&request.consumer, request.consumer_epoch) {
        return Some((
            "RPC_WS_DETACHED",
            match phase {
                ExpiryPhase::Pending => "Native consumer detached before host replied",
                ExpiryPhase::LateResult => "Host result arrived after native consumer detached",
                ExpiryPhase::LateBulkResult => {
                    "Host bulk result arrived after native consumer detached"
                }
                ExpiryPhase::SubscriptionWaiter => {
                    "Native consumer detached before subscription registered"
                }
            },
        ));
    }
    if shared.cancelled(&request.id) {
        return Some((
            "RPC_WS_CANCELLED",
            match phase {
                ExpiryPhase::Pending => "Host request was cancelled while awaiting reply",
                ExpiryPhase::LateResult => "Host result arrived after request cancellation",
                ExpiryPhase::LateBulkResult => {
                    "Host bulk result arrived after request cancellation"
                }
                ExpiryPhase::SubscriptionWaiter => "Subscription registration was cancelled",
            },
        ));
    }
    if now >= request.deadline {
        return Some((
            "RPC_WS_DEADLINE",
            match phase {
                ExpiryPhase::Pending => "Host request deadline elapsed",
                ExpiryPhase::LateResult => "Host result arrived after request deadline",
                ExpiryPhase::LateBulkResult => "Host bulk result arrived after request deadline",
                ExpiryPhase::SubscriptionWaiter => "Subscription registration deadline elapsed",
            },
        ));
    }
    None
}

fn settle(request: Request, generation: u64, sent: bool, code: &str, message: &str) {
    let error = WsFailure::local(code, message).for_request(&request, generation, sent);
    deliver(request, Err(error));
}

fn deliver(mut request: Request, mut response: Result<WsReply, WsFailure>) -> bool {
    if let Ok(output) = &mut response {
        output.disclosure = Some(Arc::new(super::ReplyDisclosure {
            resource: request.resource_scope.clone(),
            failure: WsFailure::local(
                "RPC_WS_RESOURCE_RETIRED",
                "Host resource changed before native IPC disclosure",
            )
            .for_request(&request, output.generation, true),
        }));
        if output.bulk.is_some() {
            request.download_grant.take();
        }
    }
    let reply = request.reply.clone();
    // Release the ID and both byte/slot credits before waking a native caller.
    // Otherwise an immediate next attempt can race the previous Request's Drop.
    drop(request);
    reply.send(response).is_ok()
}

pub(super) fn prune_reconnect_queue(
    shared: &Shared,
    queue: &mut VecDeque<Request>,
    generation: u64,
    now: Instant,
) {
    for _ in 0..queue.len() {
        let request = queue.pop_front().expect("queue length checked");
        let reason = if !shared.active_epoch(&request.consumer, request.consumer_epoch)
            || shared.cancelled(&request.id)
            || request
                .issuer
                .as_ref()
                .is_some_and(|issuer| !issuer.is_live())
        {
            Some((
                "RPC_WS_CANCELLED",
                "Host request was cancelled before dispatch",
            ))
        } else if !request.resource_scope.live() {
            Some((
                "RPC_WS_RESOURCE_RETIRED",
                "Host resource changed before request dispatch",
            ))
        } else if now >= request.admission_deadline || now >= request.deadline {
            Some((
                "RPC_WS_DEADLINE",
                "Host request deadline elapsed before dispatch",
            ))
        } else {
            None
        };
        if let Some((code, message)) = reason {
            settle(request, generation, false, code, message);
        } else {
            queue.push_back(request);
        }
    }
}

fn reconnect_queue_wait(queue: &VecDeque<Request>, now: Instant) -> Duration {
    queue
        .iter()
        .map(|request| request.admission_deadline.min(request.deadline))
        .min()
        .map(|deadline| deadline.saturating_duration_since(now))
        .unwrap_or(Duration::from_secs(60))
}

pub(super) async fn worker(
    shared: Arc<Shared>,
    contracts: Arc<Contracts>,
    mut rx: channel::Receiver<Request>,
) {
    let mut generation = 0u64;
    let mut attempts = 0u32;
    let mut authenticated = false;
    let mut unauthorized_streak = 0u32;
    let mut blocked: Option<(&str, bool)> = None;
    let mut queued = VecDeque::<Request>::new();
    'worker: while !shared.stopped() {
        if let Some((category, unsupported)) = blocked {
            tokio::select! {
                _ = shared.changed.notified() => {},
                request = rx.recv() => match request {
                    Some(request) => {
                        let mut error = if unsupported { WsFailure::unsupported() }
                            else { WsFailure::local("RPC_WS_BLOCKED", "Native Host connection requires updated authentication, identity or protocol") };
                        error = error.for_request(&request, generation, false);
                        deliver(request, Err(error));
                    }, None => break,
                },
            }
            shared.state(generation, "blocked", Some(category));
            continue;
        }
        generation = match super::generation(&shared.next_generation) {
            Some(value) => value,
            None => break,
        };
        shared.state(generation, "connecting", None);
        // Bounded by its phase budgets inside `connect`, not by one deadline over all of it.
        let handshake = connect(&shared, &contracts, generation);
        tokio::pin!(handshake);
        let result = loop {
            prune_reconnect_queue(&shared, &mut queued, generation, Instant::now());
            let wait = reconnect_queue_wait(&queued, Instant::now());
            tokio::select! {
                _ = shared.changed.notified() => { if shared.stopped() { break 'worker; } },
                _ = time::sleep(wait) => {},
                request = rx.recv() => match request { Some(request) => queued.push_back(request), None => break 'worker },
                result = &mut handshake => break result,
            }
        };
        let (category, permanent) = match result {
            Ok(connection) => {
                authenticated = true;
                unauthorized_streak = 0;
                shared.state(generation, "ready", None);
                let ready_at = Instant::now();
                let failure = serve(
                    &shared,
                    &contracts,
                    generation,
                    connection,
                    &mut rx,
                    &mut queued,
                )
                .await;
                if ready_at.elapsed()
                    >= Duration::from_millis(
                        contracts.manifest["retryPolicy"]["stableReadyMs"]
                            .as_u64()
                            .unwrap_or(30_000),
                    )
                {
                    attempts = 0;
                }
                failure
            }
            Err(("unauthorized", _)) => {
                unauthorized_streak = unauthorized_streak.saturating_add(1);
                unauthorized_disposition(authenticated, unauthorized_streak)
            }
            Err(failure) => {
                unauthorized_streak = 0;
                failure
            }
        };
        if permanent {
            while let Some(request) = queued.pop_front().or_else(|| rx.try_recv().ok()) {
                let error = if category == "unsupported" {
                    WsFailure::unsupported()
                } else if permanent {
                    WsFailure::local(
                        "RPC_WS_BLOCKED",
                        "Native Host authentication, identity or protocol is invalid",
                    )
                } else {
                    WsFailure::local(
                        "RPC_WS_UNAVAILABLE",
                        "Host connection is unavailable before dispatch",
                    )
                };
                let error = error.for_request(&request, generation, false);
                deliver(request, Err(error));
            }
        }
        if shared.stopped() {
            break;
        }
        if permanent {
            blocked = Some((category, category == "unsupported"));
            shared.state(generation, "blocked", Some(category));
            continue;
        }
        let delay = local_endpoints::retry_delay(
            &contracts.manifest["retryPolicy"],
            attempts,
            uuid::Uuid::new_v4().as_u128() as u64,
            local_endpoints::contains(&shared.route.endpoint),
        );
        attempts = attempts.saturating_add(1);
        shared.retry_wait(generation, category, delay, attempts);
        let delay = time::sleep(delay);
        tokio::pin!(delay);
        loop {
            prune_reconnect_queue(&shared, &mut queued, generation, Instant::now());
            let wait = reconnect_queue_wait(&queued, Instant::now());
            tokio::select! {
                _ = &mut delay => break,
                _ = shared.changed.notified() => { if shared.stopped() { break; } },
                _ = time::sleep(wait) => {},
                request = rx.recv() => match request {
                    Some(request) => queued.push_back(request),
                    None => break 'worker,
                }
            }
            if shared.stopped() {
                break;
            }
        }
    }
    while let Some(request) = queued.pop_front() {
        settle(
            request,
            generation,
            false,
            "RPC_WS_DETACHED",
            "Native consumer detached before dispatch",
        );
    }
    while let Ok(request) = rx.try_recv() {
        settle(
            request,
            generation,
            false,
            "RPC_WS_DETACHED",
            "Native consumer detached before dispatch",
        );
    }
    shared.state(generation, "closed", None);
}

async fn send(socket: &mut Socket, contracts: &Contracts, value: Value) -> bool {
    let text = value.to_string();
    if text.len() > contracts.limit("maxMessageBytes") {
        return false;
    }
    matches!(
        time::timeout(
            contracts.duration("handshakeTimeoutMs"),
            socket.send(Message::Text(text.into()))
        )
        .await,
        Ok(Ok(()))
    )
}

fn complete_result(
    shared: &Shared,
    contracts: &Contracts,
    generation: u64,
    request: Request,
    result: Value,
    held: Option<Arc<bulk::Held>>,
) -> Result<(), (&'static str, bool)> {
    if request.method == "connection.probe"
        && result["environmentId"] != shared.route.environment_id
    {
        settle(
            request,
            generation,
            true,
            "RPC_WS_IDENTITY",
            "Host probe identity changed",
        );
        return Err(("identity", true));
    }
    // A newer Host can add a field to one method's result. Refuse that result only;
    // blocking the lane would fail every later call until the app restarts. The distinct
    // code tells callers the connection is fine (RPC_WS_SCHEMA means the lane itself closed);
    // the command may already have run, so a mutating request stays uncertain.
    if !contracts.methods[&request.method].result.is_valid(&result) {
        settle(
            request,
            generation,
            true,
            "RPC_WS_RESULT",
            "Host result does not match its canonical contract",
        );
        return Ok(());
    }
    if !request.resource_scope.live() {
        settle(
            request,
            generation,
            true,
            "RPC_WS_RESOURCE_RETIRED",
            "Host resource changed before native result disclosure",
        );
        return Ok(());
    }
    let mut reply = WsReply::new(generation, result);
    reply.bulk = held;
    deliver(request, Ok(reply));
    Ok(())
}

const MAX_SUBSCRIPTION_OVERLOAD_RETRIES: u8 = 3;
const SUBSCRIPTION_OVERLOAD_RETRY_BASE: Duration = Duration::from_millis(100);

fn retryable_not_sent_overload(value: &Value) -> bool {
    let data = &value["error"]["data"];
    data["category"].as_str() == Some("overload")
        && data["retryable"].as_bool() == Some(true)
        && data["delivery"].as_str() == Some("not-sent")
}

struct InternalOperation {
    operation: Operation,
    deadline: Instant,
    overload_retries: u8,
}
struct DelayedOperation {
    operation: Operation,
    deadline: Instant,
    retry_at: Instant,
    overload_retries: u8,
}
struct SubscriptionBinding {
    consumer_epoch: u64,
    token: String,
    target: Value,
    resource: Arc<ResourceScope>,
    issuer: Option<Arc<crate::control::receipts::WindowIssuer>>,
}
struct SubscriptionWork {
    union: DemandUnion,
    waiters: HashMap<MemberId, Request>,
    pending: HashMap<String, InternalOperation>,
    queued: VecDeque<Operation>,
    delayed: Vec<DelayedOperation>,
    retired_opens: HashMap<String, String>,
    cohort_witnesses: HashMap<MemberId, super::ResumeProof>,
    bindings: HashMap<MemberId, SubscriptionBinding>,
}
impl SubscriptionWork {
    fn new(contracts: &Contracts) -> Self {
        Self {
            union: DemandUnion::new(
                contracts.limit("maxSubscriptionsPerSocket"),
                contracts.limit("maxSubscriptionsPerSocket"),
                contracts.limit("maxSubscriptionsPerHost"),
                contracts.limit("maxUnacknowledgedEvents"),
                contracts.limit("maxSubscriptionWindowBytes"),
                contracts.limit("maxSocketQueuedBytes"),
            ),
            waiters: HashMap::new(),
            pending: HashMap::new(),
            queued: VecDeque::new(),
            delayed: Vec::new(),
            retired_opens: HashMap::new(),
            cohort_witnesses: HashMap::new(),
            bindings: HashMap::new(),
        }
    }
    fn next_wake(&self, contracts: &Contracts) -> Option<Instant> {
        let has_slot = self.pending.len() < contracts.limit("maxSubscriptionControlsPerSocket");
        self.pending
            .values()
            .map(|operation| operation.deadline)
            .chain(self.delayed.iter().map(|entry| {
                if has_slot {
                    entry.retry_at.min(entry.deadline)
                } else {
                    entry.deadline
                }
            }))
            .min()
    }
    fn effects(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
        effects: Effects,
    ) -> Result<(), (&'static str, bool)> {
        self.union.prune_missing();
        self.cohort_witnesses
            .retain(|id, _| self.union.is_ghost(id));
        let mut batches = VecDeque::from([effects]);
        while let Some(effects) = batches.pop_front() {
            for id in effects.retired {
                if let Some(retired) = self.pending.remove(&id) {
                    if retired.operation.kind == OperationKind::Open {
                        if self.retired_opens.len() >= contracts.limit("maxPendingRpc") {
                            return Err(("schema", true));
                        }
                        self.retired_opens.insert(
                            id,
                            retired.operation.params["subscriptionId"]
                                .as_str()
                                .unwrap_or("")
                                .into(),
                        );
                    }
                }
            }
            self.queued
                .retain(|operation| self.union.operation_current(operation));
            self.delayed
                .retain(|entry| self.union.operation_current(&entry.operation));
            self.queued.extend(effects.operations);
            if self.queued.len() > contracts.limit("maxSubscriptionsPerSocket") {
                return Err(("schema", true));
            }
            for notice in effects.notices {
                match notice {
                    Notice::Opened { member, stream } => {
                        if let Some(request) = self.waiters.remove(&member) {
                            if !shared.active_epoch(&member.owner, request.consumer_epoch)
                                || shared.cancelled(&request.id)
                                || request
                                    .issuer
                                    .as_ref()
                                    .is_some_and(|issuer| !issuer.is_live())
                                || Instant::now() >= request.deadline
                                || !request.resource_scope.live()
                                || !request.subscription_epoch.as_deref().is_some_and(|token| {
                                    shared.permits.opened(
                                        &member.owner,
                                        &member.logical_id,
                                        token,
                                        &stream,
                                    )
                                })
                            {
                                settle(
                                    request,
                                    generation,
                                    false,
                                    "RPC_WS_CANCELLED",
                                    "Native subscription consumer detached before registration",
                                );
                                if let Ok(effects) = self.union.close(&member) {
                                    self.bindings.remove(&member);
                                    batches.push_back(effects);
                                }
                            } else if !deliver(
                                request,
                                Ok(WsReply::new(
                                    generation,
                                    json!({"subscriptionId":member.logical_id,"streamId":stream}),
                                )),
                            ) {
                                // The caller stopped waiting before `Opened` arrived (timeout or
                                // cancellation dropped `rx`); close the member instead of leaking
                                // its slot in `DemandUnion`.
                                shared.remove_resume(&member);
                                if let Some(binding) = self.bindings.remove(&member) {
                                    shared.permits.revoke_attempt(
                                        &member.owner,
                                        &member.logical_id,
                                        &binding.token,
                                    );
                                }
                                if let Ok(effects) = self.union.close(&member) {
                                    batches.push_back(effects);
                                }
                            }
                        }
                    }
                    notice @ (Notice::Event { .. } | Notice::Evicted { .. }) => {
                        let (member, event, isolated) = match notice {
                            Notice::Event { member, event } => (member, event, false),
                            Notice::Evicted { member, event } => (member, event, true),
                            _ => unreachable!("only event notices reach this arm"),
                        };
                        let Some(binding) = self.bindings.get(&member) else {
                            continue;
                        };
                        if !shared.active_epoch(&member.owner, binding.consumer_epoch) {
                            continue;
                        }
                        if shared
                            .stream_grant(
                                contracts,
                                generation,
                                &member.owner,
                                &event,
                                &binding.token,
                                &binding.target,
                                isolated,
                            )
                            .map_err(|category| (category, category != "overload"))?
                        {
                            let emit = || {
                                shared.emit(
                                    NativeEvent::Subscription {
                                        environment_id: shared.route.environment_id.clone(),
                                        generation,
                                        event,
                                    },
                                    Some(&member.owner),
                                );
                                Ok(())
                            };
                            if let Some(issuer) = &binding.issuer {
                                let _ = issuer.with_live(emit);
                            } else {
                                let _ = emit();
                            }
                        }
                    }
                    Notice::Rejected { member } => {
                        shared.remove_resume(&member);
                        if let Some(binding) = self.bindings.remove(&member) {
                            shared.permits.revoke_attempt(
                                &member.owner,
                                &member.logical_id,
                                &binding.token,
                            );
                        }
                        if let Some(request) = self.waiters.remove(&member) {
                            settle(
                                request,
                                generation,
                                false,
                                "RPC_WS_SUBSCRIPTION",
                                "Host subscription resource is unavailable",
                            );
                        }
                    }
                }
            }
        }
        Ok(())
    }
    fn detach_stale(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
    ) -> Result<(), (&'static str, bool)> {
        let stale_waiters: Vec<_> = self
            .waiters
            .iter()
            .filter(|(_, request)| !shared.active_epoch(&request.consumer, request.consumer_epoch))
            .map(|(member, _)| member.clone())
            .collect();
        for member in stale_waiters {
            if let Some(request) = self.waiters.remove(&member) {
                settle(
                    request,
                    generation,
                    false,
                    "RPC_WS_DETACHED",
                    "Native consumer detached before subscription registered",
                );
            }
        }
        // Decide once: a window can detach and re-attach between two reads. A binding dropped by
        // the second read alone would leave its member in the union, and reopening it would fail.
        let retired: Vec<_> = self
            .bindings
            .iter()
            .filter(|(member, binding)| !shared.active_epoch(&member.owner, binding.consumer_epoch))
            .map(|(member, _)| member.clone())
            .collect();
        let bindings = &self.bindings;
        let detached = self.union.detach_members(|member| {
            if bindings.contains_key(member) {
                !retired.contains(member)
            } else {
                shared.active(&member.owner)
            }
        });
        for member in &retired {
            self.bindings.remove(member);
        }
        self.effects(shared, contracts, generation, detached)
    }
    fn request(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
        mut request: Request,
    ) -> Result<Option<Request>, (&'static str, bool)> {
        // Retire subscriptions from any detached attachment before admitting a fresh
        // request from a re-attached window with the same label.
        self.detach_stale(shared, contracts, generation)?;
        let logical_id = request.params["subscriptionId"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        let member = MemberId::new(&request.consumer, &logical_id);
        if request.method != "subscriptions.open" {
            if let Some(binding) = self.bindings.get(&member) {
                let current = request.issuer.as_ref();
                let same = binding.consumer_epoch == request.consumer_epoch
                    && match (binding.issuer.as_ref(), current) {
                        (Some(a), Some(b)) => Arc::ptr_eq(a, b) && a.is_live(),
                        (None, None) => true,
                        _ => false,
                    };
                if !same {
                    settle(
                        request,
                        generation,
                        false,
                        "RPC_WS_DETACHED",
                        "Subscription belongs to a retired page",
                    );
                    return Ok(None);
                }
            }
        }
        let effects = match request.method.as_str() {
            "subscriptions.open" => {
                let shape = DemandUnion::shape(&request.params);
                let witness_matches = |proof: &super::ResumeProof| {
                    proof.shape == shape
                        && proof.cursor.as_ref() == request.params.get("cursor")
                        && proof.cursor.is_some()
                        && proof.resource.as_ref().is_some_and(|scope| scope.live())
                        && proof
                            .issuer
                            .as_ref()
                            .zip(request.issuer.as_ref())
                            .is_some_and(|(old, current)| {
                                Arc::ptr_eq(old, current) && current.is_live()
                            })
                };
                let rejoin = self
                    .cohort_witnesses
                    .get(&member)
                    .filter(|proof| witness_matches(proof))
                    .cloned();
                let conflicts = self
                    .cohort_witnesses
                    .iter()
                    .any(|(id, proof)| proof.shape == shape && (id != &member || rejoin.is_none()));
                if rejoin.is_none() && conflicts {
                    let effects = self.union.expire_cohorts(Instant::now(), |id| {
                        self.cohort_witnesses
                            .get(id)
                            .is_none_or(|proof| proof.shape != shape)
                    });
                    self.cohort_witnesses
                        .retain(|_, proof| proof.shape != shape);
                    self.effects(shared, contracts, generation, effects)?;
                }
                let mut adopted = rejoin.clone();
                let raw_cut = if rejoin.is_none() {
                    shared.take_resume_cut(&shape)
                } else {
                    None
                };
                let safe_single = raw_cut.as_ref().is_some_and(|cut| {
                    cut.len() == 1
                        && cut[0].0 == member
                        && witness_matches(&cut[0].1)
                        && shared.active(&member.owner)
                });
                let cut = if rejoin.is_none() {
                    raw_cut.filter(|cut| {
                        cut.len() > 1
                            && cut.iter().all(|(id, proof)| {
                                shared.active(&id.owner)
                                    && proof.resource.as_ref().is_some_and(|scope| scope.live())
                                    && proof.issuer.as_ref().is_some_and(|issuer| issuer.is_live())
                            })
                            && cut
                                .iter()
                                .any(|(id, proof)| *id == member && witness_matches(proof))
                    })
                } else {
                    None
                };
                let resume = if rejoin.is_none() && cut.is_none() {
                    shared.register_resume(
                        &member,
                        shape.clone(),
                        if safe_single {
                            request.params.get("cursor")
                        } else {
                            None
                        },
                        generation,
                        request.issuer.as_ref(),
                    )
                } else {
                    None
                };
                let opened = if let Some(proof) = rejoin {
                    self.cohort_witnesses.remove(&member);
                    self.union
                        .rejoin_cohort(&member, &request.params, proof.cursor.as_ref().unwrap())
                        .map(|effects| (member.clone(), effects))
                } else if let Some(cut) = cut {
                    let members: Vec<_> = cut
                        .iter()
                        .map(|(id, proof)| (id.clone(), proof.cursor.clone().unwrap()))
                        .collect();
                    let result = self.union.open_cohort(
                        &request.consumer,
                        &request.params,
                        &members,
                        Instant::now() + Duration::from_secs(10),
                    );
                    if result.is_ok() {
                        for (id, proof) in cut {
                            if id == member {
                                adopted = Some(proof);
                            } else {
                                self.cohort_witnesses.insert(id, proof);
                            }
                        }
                    }
                    match result {
                        Ok(opened) => Ok(opened),
                        Err(_) => {
                            shared.register_resume(
                                &member,
                                shape.clone(),
                                None,
                                generation,
                                request.issuer.as_ref(),
                            );
                            self.union
                                .open_resumable(&request.consumer, &request.params, None)
                        }
                    }
                } else {
                    self.union
                        .open_resumable(&request.consumer, &request.params, resume.as_ref())
                };
                match opened {
                    Ok((member, effects)) => {
                        request.deadline = (Instant::now() + request.timeout).min(request.deadline);
                        if self.bindings.len() >= contracts.limit("maxSubscriptionsPerHost")
                            && !self.bindings.contains_key(&member)
                        {
                            settle(
                                request,
                                generation,
                                false,
                                "RPC_WS_OVERLOAD",
                                "Native logical subscription binding limit reached",
                            );
                            return Err(("overload", false));
                        }
                        self.bindings.insert(
                            member.clone(),
                            SubscriptionBinding {
                                consumer_epoch: request.consumer_epoch,
                                token: request.subscription_epoch.clone().unwrap_or_default(),
                                target: request.params["target"].clone(),
                                resource: request.resource_scope.clone(),
                                issuer: request.issuer.clone(),
                            },
                        );
                        if let Some(proof) = adopted {
                            shared.adopt_resume(
                                &member,
                                &proof,
                                generation,
                                request.resource_scope.clone(),
                            );
                        }
                        self.waiters.insert(member, request);
                        effects
                    }
                    Err(reason) => {
                        let (groups, members) = self.union.counts();
                        log::warn!(
                            "host subscription open rejected consumer={} subscription={} reason={} groups={} members={}",
                            member.owner,
                            member.logical_id,
                            reason,
                            groups,
                            members,
                        );
                        shared.remove_resume(&member);
                        settle(
                            request,
                            generation,
                            false,
                            "RPC_WS_SUBSCRIPTION",
                            "Subscription identity, ownership or capacity is unavailable",
                        );
                        return Ok(None);
                    }
                }
            }
            "subscriptions.ack" => {
                match self.union.acknowledge(&member, &request.params["cursor"]) {
                    Ok(effects) => {
                        if let Some(binding) = self.bindings.get(&member) {
                            let same_issuer = binding
                                .issuer
                                .as_ref()
                                .zip(request.issuer.as_ref())
                                .is_some_and(|(a, b)| Arc::ptr_eq(a, b));
                            if same_issuer {
                                shared.record_resume(
                                    &member,
                                    generation,
                                    request.params["cursor"].clone(),
                                    binding.resource.clone(),
                                    request.issuer.as_ref(),
                                );
                            }
                        }
                        deliver(
                            request,
                            Ok(WsReply::new(generation, json!({"accepted":true}))),
                        );
                        effects
                    }
                    Err(_) => {
                        settle(request, generation, false, "RPC_WS_SUBSCRIPTION", "Subscription acknowledgement is outside this consumer's applied window");
                        return Ok(None);
                    }
                }
            }
            "subscriptions.close" => match self.union.close(&member) {
                Ok(effects) => {
                    shared.remove_resume(&member);
                    self.bindings.remove(&member);
                    if let Some(waiting) = self.waiters.remove(&member) {
                        settle(
                            waiting,
                            generation,
                            false,
                            "RPC_WS_CANCELLED",
                            "Subscription consumer released its pending registration",
                        );
                    }
                    deliver(
                        request,
                        Ok(WsReply::new(generation, json!({"accepted":true}))),
                    );
                    effects
                }
                Err(_) => {
                    settle(
                        request,
                        generation,
                        false,
                        "RPC_WS_SUBSCRIPTION",
                        "Subscription belongs to a different consumer or generation",
                    );
                    return Ok(None);
                }
            },
            _ => return Ok(Some(request)),
        };
        self.effects(shared, contracts, generation, effects)?;
        Ok(None)
    }
    fn maintenance(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
    ) -> Result<(), ((&'static str, bool), String)> {
        let cohort_expiry = self.union.expire_cohorts(Instant::now(), |id| {
            self.cohort_witnesses.get(id).is_some_and(|proof| {
                shared.active(&id.owner)
                    && proof.resource.as_ref().is_some_and(|scope| scope.live())
                    && proof.issuer.as_ref().is_some_and(|issuer| issuer.is_live())
            })
        });
        self.effects(shared, contracts, generation, cohort_expiry)
            .map_err(|failure| (failure, "subscription cohort expiry".into()))?;
        let now = Instant::now();
        let expired: Vec<_> = self
            .waiters
            .iter()
            .filter_map(|(member, request)| {
                expiry_failure(shared, request, now, ExpiryPhase::SubscriptionWaiter)
                    .map(|reason| (member.clone(), reason))
            })
            .collect();
        for (member, (code, message)) in expired {
            self.bindings.remove(&member);
            if let Some(request) = self.waiters.remove(&member) {
                settle(request, generation, false, code, message);
                if let Ok(effects) = self.union.close(&member) {
                    self.effects(shared, contracts, generation, effects)
                        .map_err(|failure| (failure, "subscription waiter expiry".into()))?;
                }
            }
        }
        self.detach_stale(shared, contracts, generation)
            .map_err(|failure| (failure, "subscription detach".into()))?;
        let now = Instant::now();
        if let Some(id) = self
            .pending
            .iter()
            .find(|(_, operation)| now >= operation.deadline)
            .map(|(id, _)| id.clone())
        {
            let operation = self.pending.remove(&id).unwrap();
            let method = operation.operation.method;
            let effects = self.union.failed(&operation.operation);
            self.effects(shared, contracts, generation, effects)
                .map_err(|failure| (failure, format!("subscription {method} deadline effects")))?;
            // Never claim an upstream close or cumulative ACK that timed out;
            // reconnect to resynchronize upstream subscription state instead of
            // permanently blocking the route as a schema violation.
            return Err((
                ("unavailable", false),
                format!("subscription {method} deadline"),
            ));
        }
        if let Some(index) = self.delayed.iter().position(|entry| now >= entry.deadline) {
            let entry = self.delayed.swap_remove(index);
            let method = entry.operation.method;
            let effects = self.union.failed(&entry.operation);
            self.effects(shared, contracts, generation, effects)
                .map_err(|failure| (failure, format!("subscription {method} deadline effects")))?;
            return Err((
                ("unavailable", false),
                format!("subscription {method} deadline"),
            ));
        }
        Ok(())
    }
    async fn flush(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
        connection: &mut Connected,
    ) -> Result<(), (&'static str, bool)> {
        let limit = contracts.limit("maxSubscriptionControlsPerSocket");
        while self.pending.len() < limit {
            let now = Instant::now();
            let next =
                if let Some(index) = self.delayed.iter().position(|entry| now >= entry.retry_at) {
                    let entry = self.delayed.swap_remove(index);
                    (
                        entry.operation,
                        Some(entry.deadline),
                        entry.overload_retries,
                    )
                } else if let Some(operation) = self.queued.pop_front() {
                    (operation, None, 0)
                } else {
                    break;
                };
            let (operation, existing_deadline, overload_retries) = next;
            if !self.union.operation_current(&operation) {
                continue;
            }
            if !self.union.requires_wire(&operation) {
                let effects = self
                    .union
                    .complete(&operation, &json!({"accepted":true}))
                    .map_err(|_| ("schema", true))?;
                self.effects(shared, contracts, generation, effects)?;
                continue;
            }
            if !connection.supports(contracts, operation.method) {
                return Err(("schema", true));
            }
            let timeout = contracts.methods[operation.method].timeout;
            let deadline = existing_deadline.unwrap_or_else(|| Instant::now() + timeout);
            let Some(send_budget) = deadline
                .checked_duration_since(Instant::now())
                .filter(|budget| !budget.is_zero())
            else {
                let effects = self.union.failed(&operation);
                self.effects(shared, contracts, generation, effects)?;
                return Err(("unavailable", false));
            };
            let value = json!({"jsonrpc":"2.0","id":operation.id,"method":operation.method,"params":operation.params});
            if !time::timeout(send_budget, send(&mut connection.socket, contracts, value))
                .await
                .unwrap_or(false)
            {
                return Err(("unavailable", false));
            }
            self.union.sent(&operation);
            self.pending.insert(
                operation.id.clone(),
                InternalOperation {
                    operation,
                    deadline,
                    overload_retries,
                },
            );
        }
        // A window can close while a queued open is waiting for wire capacity.
        self.detach_stale(shared, contracts, generation)
    }
    fn response(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
        id: &str,
        value: &Value,
    ) -> Result<bool, (&'static str, bool)> {
        let Some(pending) = self.pending.remove(id) else {
            return Ok(false);
        };
        if !self.union.operation_current(&pending.operation) {
            return Ok(true);
        }
        if value.get("error").is_some() {
            if retryable_not_sent_overload(value)
                && pending.overload_retries < MAX_SUBSCRIPTION_OVERLOAD_RETRIES
            {
                let retry_at = Instant::now()
                    + SUBSCRIPTION_OVERLOAD_RETRY_BASE * (1u32 << pending.overload_retries);
                if retry_at < pending.deadline {
                    if let Some(operation) = self.union.retry_not_sent(&pending.operation) {
                        self.delayed.push(DelayedOperation {
                            operation,
                            deadline: pending.deadline,
                            retry_at,
                            overload_retries: pending.overload_retries + 1,
                        });
                        return Ok(true);
                    }
                }
            }
            let effects = self.union.failed(&pending.operation);
            self.effects(shared, contracts, generation, effects)?;
            return Err(remote_error_class(value));
        }
        if !contracts.methods[pending.operation.method]
            .result
            .is_valid(&value["result"])
        {
            let effects = self.union.failed(&pending.operation);
            self.effects(shared, contracts, generation, effects)?;
            return Err(("schema", true));
        }
        let effects = self
            .union
            .complete(&pending.operation, &value["result"])
            .map_err(|_| ("schema", true))?;
        self.effects(shared, contracts, generation, effects)?;
        Ok(true)
    }
    fn event(
        &mut self,
        shared: &Shared,
        contracts: &Contracts,
        generation: u64,
        value: &Value,
    ) -> Result<(), (&'static str, bool)> {
        let wire = value["params"]["subscriptionId"].as_str().unwrap_or("");
        if !self.union.knows_wire(wire) {
            return Ok(());
        }
        let effects = self.union.event(value).map_err(|_| ("schema", true))?;
        if matches!(
            value["params"]["kind"].as_str(),
            Some("closed" | "resync-required")
        ) {
            for notice in &effects.notices {
                let member = match notice {
                    Notice::Opened { member, .. }
                    | Notice::Event { member, .. }
                    | Notice::Evicted { member, .. }
                    | Notice::Rejected { member } => member,
                };
                if let Some(binding) = self.bindings.get(member) {
                    shared
                        .permits
                        .retire_resource(&binding.target, value["params"]["kind"] == "closed");
                }
            }
        }
        self.effects(shared, contracts, generation, effects)
    }
}

fn ordinary_control_count(contracts: &Contracts, pending: &HashMap<String, Request>) -> usize {
    pending
        .values()
        .filter(|request| contracts.methods[&request.method].control(&request.params))
        .count()
}

async fn serve(
    shared: &Shared,
    contracts: &Contracts,
    generation: u64,
    mut connection: Connected,
    rx: &mut channel::Receiver<Request>,
    queued: &mut VecDeque<Request>,
) -> (&'static str, bool) {
    let mut pending: HashMap<String, Request> = HashMap::new();
    let mut subscriptions = SubscriptionWork::new(contracts);
    let mut parked_controls = VecDeque::<Request>::new();
    let (bulk_tx, mut bulk_rx) =
        channel::channel::<(String, Result<bulk::Resolved, &'static str>)>(2);
    // At most two 32 MiB decoded transfers occupy memory concurrently. Waiting
    // references are bounded by the same 64 RPC slots as ordinary requests.
    let bulk_slots = Arc::new(tokio::sync::Semaphore::new(2));
    let mut heartbeat = Instant::now() + contracts.duration("heartbeatIntervalMs");
    let mut ping: Option<(Vec<u8>, Instant)> = None;
    // Why the socket stopped serving, for the `host connection ended` log line.
    let ready_at = Instant::now();
    let mut cause = String::new();
    let failure = 'serve: loop {
        // Run maintenance before waiting: subscription handling can continue the
        // loop after queuing an open, close or acknowledgement.
        if shared.stopped() {
            cause = "stopped".into();
            break ("unavailable", false);
        }
        let now = Instant::now();
        let expired: Vec<_> = pending
            .iter()
            .filter_map(|(id, request)| {
                expiry_failure(shared, request, now, ExpiryPhase::Pending)
                    .map(|reason| (id.clone(), reason))
            })
            .collect();
        for (id, (code, message)) in expired {
            if let Some(request) = pending.remove(&id) {
                // Best-effort query cancellation is a separate control attempt. No
                // mutation is undone and no durable command is replayed here.
                if !request.mutating
                    && request.method != "requests.cancel"
                    && connection.methods.contains("requests.cancel")
                {
                    let _ = send(
                        &mut connection.socket,
                        contracts,
                        json!({"jsonrpc":"2.0", "id":uuid::Uuid::new_v4().to_string(),
                        "method":"requests.cancel","params":{"requestId":id}}),
                    )
                    .await;
                }
                settle(request, generation, true, code, message);
            }
        }
        if let Err((failure, reason)) = subscriptions.maintenance(shared, contracts, generation) {
            cause = reason;
            break failure;
        }
        for _ in 0..parked_controls.len() {
            let request = parked_controls.pop_front().unwrap();
            if Instant::now() >= request.admission_deadline
                || !shared.active_epoch(&request.consumer, request.consumer_epoch)
                || shared.cancelled(&request.id)
                || request
                    .issuer
                    .as_ref()
                    .is_some_and(|issuer| !issuer.is_live())
            {
                settle(
                    request,
                    generation,
                    false,
                    "RPC_WS_CANCELLED",
                    "Native control request expired before wire admission",
                );
            } else {
                parked_controls.push_back(request);
            }
        }
        while ordinary_control_count(contracts, &pending)
            < contracts.limit("maxControlRequestsPerSocket")
        {
            let Some(mut request) = parked_controls.pop_front() else {
                break;
            };
            if !shared.active_epoch(&request.consumer, request.consumer_epoch)
                || shared.cancelled(&request.id)
                || request
                    .issuer
                    .as_ref()
                    .is_some_and(|issuer| !issuer.is_live())
                || Instant::now() >= request.admission_deadline
            {
                settle(
                    request,
                    generation,
                    false,
                    "RPC_WS_CANCELLED",
                    "Native control request expired before wire admission",
                );
                continue;
            }
            request.deadline = (Instant::now() + request.timeout).min(request.deadline);
            let envelope = json!({"jsonrpc":"2.0","id":request.wire_id,"method":request.method,"params":request.params});
            if !time::timeout(
                request.deadline.saturating_duration_since(Instant::now()),
                send(&mut connection.socket, contracts, envelope),
            )
            .await
            .unwrap_or(false)
            {
                cause = format!("control send failed {}", request.method);
                settle(
                    request,
                    generation,
                    true,
                    "RPC_WS_INTERRUPTED",
                    "Native control request could not be sent",
                );
                break 'serve ("unavailable", false);
            }
            pending.insert(request.wire_id.clone(), request);
        }
        if let Err(failure) = subscriptions
            .flush(shared, contracts, generation, &mut connection)
            .await
        {
            break failure;
        }
        if let Some((_, deadline)) = ping
            .as_ref()
            .filter(|(_, deadline)| Instant::now() >= *deadline)
        {
            shared.timed_out(
                generation,
                "heartbeat",
                contracts.duration("heartbeatResponseTimeoutMs") + deadline.elapsed(),
            );
            cause = "pong timeout".into();
            break ("unavailable", false);
        }
        if Instant::now() >= heartbeat && ping.is_none() {
            let payload = uuid::Uuid::new_v4().as_bytes().to_vec();
            if !matches!(
                time::timeout(
                    contracts.duration("heartbeatResponseTimeoutMs"),
                    connection
                        .socket
                        .send(Message::Ping(payload.clone().into()))
                )
                .await,
                Ok(Ok(()))
            ) {
                cause = "ping send failed".into();
                break ("unavailable", false);
            }
            ping = Some((
                payload,
                Instant::now() + contracts.duration("heartbeatResponseTimeoutMs"),
            ));
            heartbeat = Instant::now() + contracts.duration("heartbeatIntervalMs");
        }
        let wake = pending
            .values()
            .map(|request| request.deadline)
            .chain(
                subscriptions
                    .waiters
                    .values()
                    .map(|request| request.deadline),
            )
            .chain(subscriptions.next_wake(contracts))
            .chain(
                parked_controls
                    .iter()
                    .map(|request| request.admission_deadline),
            )
            .chain(subscriptions.union.next_cohort_deadline())
            .chain(std::iter::once(
                ping.as_ref()
                    .map(|(_, deadline)| *deadline)
                    .unwrap_or(heartbeat),
            ))
            .min()
            .unwrap_or(heartbeat);
        tokio::select! {
            _ = shared.changed.notified() => {},
            _ = time::sleep_until(wake.into()) => {},
            completion = bulk_rx.recv() => {
                let Some((id, result)) = completion else { continue; };
                let Some(request) = pending.remove(&id) else { continue; };
                if let Some((code, message)) =
                    expiry_failure(shared, &request, Instant::now(), ExpiryPhase::LateBulkResult)
                {
                    settle(request, generation, true, code, message);
                    continue;
                }
                match result.and_then(bulk::Resolved::parts) {
                    Ok((value,held)) => {
                        if let Err(failure) = complete_result(shared, contracts, generation, request, value,Some(held)) { break failure; }
                    },
                    Err(category) => {
                        let method = request.method.clone();
                        settle(request, generation, true, "RPC_WS_BULK", "Authenticated Host bulk result could not be verified or completed");
                        if matches!(category, "schema" | "identity") { cause = format!("bulk result {method}"); break (category, true); }
                    }
                }
            },
            request = async { match queued.pop_front() { Some(request) => Some(request), None => rx.recv().await } } => {
                let Some(mut request) = request else { cause = "request channel closed".into(); break ("unavailable", false); };
                if shared.stopped() {
                    cause = "stopped".into();
                    settle(request, generation, false, "RPC_WS_DETACHED", "Native connection detached before dispatch");
                    break ("unavailable", false);
                }
                if !shared.active_epoch(&request.consumer, request.consumer_epoch) || shared.cancelled(&request.id) || request.issuer.as_ref().is_some_and(|issuer| !issuer.is_live()) {
                    settle(request, generation, false, "RPC_WS_CANCELLED", "Host request was cancelled before dispatch"); continue;
                }
                if !request.resource_scope.live() {
                    settle(request,generation,false,"RPC_WS_RESOURCE_RETIRED","Host resource changed before request dispatch");continue;
                }
                if Instant::now() >= request.admission_deadline {
                    settle(request, generation, false, "RPC_WS_DEADLINE", "Host request admission deadline elapsed"); continue;
                }
                if !connection.supports(contracts, &request.method) {
                    let error = WsFailure::unsupported().for_request(&request, generation, false);
                    deliver(request, Err(error)); continue;
                }
                if pending.contains_key(&request.wire_id) {
                    settle(request, generation, false, "RPC_WS_DUPLICATE_ID", "Host request identity is already pending"); continue;
                }
                request = match subscriptions.request(shared, contracts, generation, request) {
                    Ok(Some(request)) => request, Ok(None) => continue, Err(failure) => break failure,
                };
                if contracts.methods[&request.method].control(&request.params)
                    && ordinary_control_count(contracts, &pending)
                        >= contracts.limit("maxControlRequestsPerSocket")
                {
                    parked_controls.push_back(request); continue;
                }
                request.deadline = (Instant::now() + request.timeout).min(request.deadline);
                let value = json!({"jsonrpc":"2.0", "id":request.wire_id,"method":request.method,"params":request.params});
                let Some(send_budget) = request.deadline.checked_duration_since(Instant::now()).filter(|budget| !budget.is_zero()) else {
                    settle(request, generation, false, "RPC_WS_DEADLINE", "Native operation deadline elapsed before socket send"); continue;
                };
                if !time::timeout(send_budget, send(&mut connection.socket, contracts, value)).await.unwrap_or(false) {
                    cause = format!("send failed {}", request.method);
                    settle(request, generation, true, "RPC_WS_INTERRUPTED", "Host connection was interrupted while sending a request");
                    break ("unavailable", false);
                }
                pending.insert(request.wire_id.clone(), request);
            },
            message = connection.socket.next() => {
                match message {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(value) = serde_json::from_str::<Value>(&text) else { cause = format!("invalid json bytes={}", text.len()); break ("schema", true); };
                        if value.get("method").is_some() {
                            let event = || value["method"].as_str().unwrap_or("-").chars().take(80).collect::<String>();
                            if !contracts.event.is_valid(&value) { cause = format!("invalid event {} bytes={}", event(), text.len()); break ("schema", true); }
                            if let Err(failure) = subscriptions.event(shared, contracts, generation, &value) { cause = format!("subscription event {}", event()); break failure; }
                            continue;
                        }
                        if !contracts.response.is_valid(&value) { cause = format!("invalid response bytes={}", text.len()); break ("schema", true); }
                        let Some(id) = value["id"].as_str() else { cause = "response without id".into(); break ("schema", true); };
                        match subscriptions.response(shared, contracts, generation, id, &value) {
                            Ok(true) => continue, Ok(false) => {}, Err(failure) => { cause = "subscription response".into(); break failure; },
                        }
                        let Some(mut request) = pending.remove(id) else {
                            if let Some(subscription) = subscriptions.retired_opens.remove(id) {
                                // An open can finish after its original wait was cancelled.
                                let _ = send(&mut connection.socket, contracts, json!({"jsonrpc":"2.0", "id":uuid::Uuid::new_v4().to_string(),
                                    "method":"subscriptions.close","params":{"subscriptionId":subscription}})).await;
                            }
                            continue;
                        }; // Late/cancelled replies never enter a newer attempt.
                        if let Some((code, message)) =
                            expiry_failure(shared, &request, Instant::now(), ExpiryPhase::LateResult)
                        {
                            settle(request, generation, true, code, message); continue;
                        }
                        if value.get("error").is_some() {
                            let category = value["error"]["data"]["category"].as_str().unwrap_or("internal");
                            let message:String = value["error"]["message"].as_str().unwrap_or("Host rejected the request")
                                .chars().filter(|character| !character.is_control()).take(1000).collect();
                            let message = message.replace(shared.route.token.as_str(), "[redacted]");
                            let mut error = WsFailure::local(if category == "overload" { "RPC_WS_OVERLOAD" } else { "RPC_WS_REMOTE" }, &message).for_request(&request, generation, true);
                            error.retryable = value["error"]["data"]["retryable"].as_bool() == Some(true);
                            error.uncertain = request.mutating && !matches!(category, "validation" | "authentication" | "identity" | "schema" | "overload");
                            let delivery = value["error"]["data"]["delivery"].as_str();
                            if matches!(delivery, Some("unknown" | "accepted")) { error.uncertain = true; }
                            else if delivery == Some("not-sent") { error.uncertain = false; }
                            if let Some(command_id) = value["error"]["data"]["commandId"].as_str() {
                                if request.command_id.as_deref().is_some_and(|original| original != command_id) {
                                    cause = format!("command identity changed {}", request.method);
                                    settle(request, generation, true, "RPC_WS_SCHEMA", "Host error changed the durable command identity");
                                    break ("schema", true);
                                }
                                error.command_id = Some(command_id.into());
                            }
                            let method = request.method.clone();
                            deliver(request, Err(error));
                            if matches!(category, "authentication" | "identity" | "schema") {
                                cause = format!("host error {category} {method}");
                                break (match category {"authentication"=>"authentication","identity"=>"identity",_=>"schema"}, true);
                            }
                            continue;
                        }
                        match bulk::reference(contracts, &value["result"]) {
                            Err(()) => {
                                cause = format!("bulk reference {}", request.method);
                                settle(request, generation, true, "RPC_WS_SCHEMA", "Host bulk result reference is invalid"); break ("schema", true);
                            },
                            Ok(Some(descriptor)) => {
                                if request.download_cancel.is_some() { pending.insert(id.into(), request); continue; }
                                let descriptor = descriptor.clone();
                                let disclosure=match shared.permits.unary(contracts,&request.consumer,generation,&request.id,&descriptor,request.resource_scope.clone()) {
                                    Ok(grant)=>grant,
                                    Err(category)=>{
                                        let method = request.method.clone();
                                        settle(request,generation,true,"RPC_WS_BULK_GRANT","Host bulk reference could not be admitted for its native request");
                                        if matches!(category,"schema"|"identity") {cause = format!("bulk grant {method}"); break (category,true);}
                                        continue;
                                    },
                                };
                                request.download_grant=Some(disclosure.grant());
                                let route = shared.route.clone();
                                let cancel = Arc::new(AtomicBool::new(false));
                                request.download_cancel = Some(cancel.clone());
                                let deadline = bulk::download_deadline(&descriptor, request.deadline);
                                // The download outlives the read that produced it; the waiting caller and the expiry sweep follow.
                                request.deadline = deadline;
                                if let Some(extension) = &request.download_extension { *extension.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = deadline; }
                                let sender = bulk_tx.clone();
                                let slots = bulk_slots.clone();
                                let id = id.to_owned();
                                pending.insert(id.clone(), request);
                                tokio::spawn(async move {
                                    let Ok(permit) = slots.acquire_owned().await else { return; };
                                    if cancel.load(Ordering::Acquire) { return; }
                                    // The permit travels inside the resolved value and is released
                                    // with its process-wide budget, not when the result is queued.
                                    let output = tokio::task::spawn_blocking(move || bulk::resolve(&route, &descriptor, deadline, &cancel,disclosure,Some(permit))).await.unwrap_or(Err("unavailable"));
                                    let _ = sender.send((id, output)).await;
                                });
                            },
                            Ok(None) => {
                                if let Err(failure) = complete_result(shared, contracts, generation, request, value["result"].clone(),None) { break failure; }
                            },
                        }
                    },
                    Some(Ok(Message::Ping(data))) => {
                        if !matches!(time::timeout(contracts.duration("heartbeatResponseTimeoutMs"), connection.socket.send(Message::Pong(data))).await, Ok(Ok(()))) { cause = "pong send failed".into(); break ("unavailable", false); }
                    },
                    Some(Ok(Message::Pong(data))) => { if ping.as_ref().is_some_and(|(expected, _)| expected.as_slice() == data.as_ref()) { ping = None; } },
                    Some(Ok(Message::Close(frame))) => {
                        cause = match frame {
                            Some(frame) => format!("host closed code={} reason={}", u16::from(frame.code), frame.reason),
                            None => "host closed".into(),
                        };
                        break ("unavailable", false);
                    },
                    None => { cause = "stream ended".into(); break ("unavailable", false); },
                    Some(Err(error)) => { cause = format!("socket error {error}"); break ("unavailable", false); },
                    _ => { cause = "unexpected frame".into(); break ("schema", true); },
                }
            },
        }
    };
    // Physical retirement invalidates every bulk grant. An inline reply already
    // delivered before the disconnect remains a completed RPC; explicit route,
    // owner and validated resource revocation still fence its retained scope.
    let now = Instant::now();
    let abandoned: Vec<_> = pending
        .values()
        .map(|request| {
            let left = request.deadline.saturating_duration_since(now);
            (request.method.clone(), request.timeout.saturating_sub(left))
        })
        .collect();
    let line = super::diagnostics::serve_ended(
        &shared.route,
        generation,
        if cause.is_empty() { failure.0 } else { &cause },
        failure.0,
        ready_at.elapsed(),
        &abandoned,
    );
    if cause == "stopped" && abandoned.is_empty() {
        log::info!("{line}");
    } else {
        log::warn!("{line}");
    }
    shared.capture_resume_cuts(generation, subscriptions.union.retirement_cut());
    shared.permits.phase(generation, false);
    let interrupted_message = if cause == "host closed code=1001 reason=Host is stopping." {
        "Host is stopping."
    } else {
        "Host connection ended before the result was known"
    };
    for (_, request) in pending {
        settle(
            request,
            generation,
            true,
            "RPC_WS_INTERRUPTED",
            interrupted_message,
        );
    }
    for (_, request) in subscriptions.waiters {
        settle(
            request,
            generation,
            false,
            "RPC_WS_INTERRUPTED",
            "Host subscription connection ended before registration",
        );
    }
    for request in parked_controls {
        settle(
            request,
            generation,
            false,
            "RPC_WS_INTERRUPTED",
            "Native control connection ended before wire admission",
        );
    }
    let _ = time::timeout(Duration::from_millis(100), connection.socket.close(None)).await;
    failure
}

#[cfg(test)]
mod reauthentication_tests;

#[cfg(test)]
mod result_contract_tests;

#[cfg(test)]
mod host_overload_tests;

#[cfg(test)]
mod handshake_budget_tests;

#[cfg(test)]
mod maintenance_deadline_tests {
    use super::{InternalOperation, Operation, OperationKind, SubscriptionWork};
    use crate::host_ws::{permits, Contracts, NativeRoute, Shared};
    use serde_json::json;
    use std::{
        collections::{HashMap, HashSet},
        sync::{
            atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize},
            Arc, Mutex,
        },
        time::{Duration, Instant},
    };
    use tokio::sync::Notify;

    fn test_shared() -> Shared {
        let route = NativeRoute::new(
            "machine.test",
            "env.test",
            "http://127.0.0.1:1",
            "test-token",
            "auth.test",
        )
        .unwrap();
        Shared {
            permits: Arc::new(permits::Permits::new(&route.environment_id)),
            route,
            consumers: Mutex::new(HashMap::from([(
                "window.a".into(),
                super::super::ConsumerEntry {
                    epoch: 1,
                    sink: None,
                },
            )])),
            next_consumer_epoch: AtomicU64::new(1),
            cancelled: Arc::new(Mutex::new(HashSet::new())),
            ids: Arc::new(Mutex::new(HashMap::new())),
            stop: AtomicBool::new(false),
            pending: Arc::new(AtomicUsize::new(0)),
            control_pending: Arc::new(AtomicUsize::new(0)),
            subscription_pending: Arc::new(AtomicUsize::new(0)),
            bytes: Arc::new(AtomicUsize::new(0)),
            control_bytes: Arc::new(AtomicUsize::new(0)),
            subscription_bytes: Arc::new(AtomicUsize::new(0)),
            next_generation: Arc::new(AtomicU64::new(1)),
            last_state: Mutex::new(None),
            retry_streak: AtomicU32::new(0),
            logged: Mutex::default(),
            resume: Mutex::new(HashMap::new()),
            resume_cuts: Mutex::new(HashMap::new()),
            resume_disabled: AtomicBool::new(false),
            changed: Notify::new(),
        }
    }

    #[test]
    fn pending_subscription_control_timeout_disconnects_as_retryable_unavailable() {
        let contracts = Contracts::get().unwrap();
        let shared = test_shared();
        for (kind, method) in [
            (OperationKind::Open, "subscriptions.open"),
            (OperationKind::Close, "subscriptions.close"),
            (OperationKind::Ack, "subscriptions.ack"),
        ] {
            let mut work = SubscriptionWork::new(&contracts);
            work.pending.insert(
                "op-1".into(),
                InternalOperation {
                    operation: Operation {
                        id: "op-1".into(),
                        key: "group-1".into(),
                        serial: 1,
                        kind,
                        method,
                        params: json!({"subscriptionId": "sub-1"}),
                    },
                    deadline: Instant::now() - Duration::from_millis(1),
                    overload_retries: 0,
                },
            );
            let err = work
                .maintenance(&shared, &contracts, 1)
                .expect_err("expired subscription control operation must fail maintenance");
            assert_eq!(
                err,
                (
                    ("unavailable", false),
                    format!("subscription {method} deadline")
                )
            );
        }
    }

    #[test]
    fn dropped_open_waiter_closes_member_instead_of_leaking_union_slot() {
        let contracts = Contracts::get().unwrap();
        let shared = test_shared();
        let mut work = SubscriptionWork::new(&contracts);
        let target = json!({"kind": "session", "sessionId": "session-1"});
        let params = json!({"subscriptionId": "sub-1", "target": target});
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let now = Instant::now();
        let request = crate::host_ws::Request {
            id: "req-1".into(),
            wire_id: "wire-1".into(),
            consumer: "window.a".into(),
            consumer_epoch: 1,
            issuer: None,
            method: "subscriptions.open".into(),
            params: params.clone(),
            command_id: None,
            mutating: false,
            deadline: now + Duration::from_secs(10),
            admission_deadline: now + Duration::from_secs(5),
            timeout: Duration::from_secs(10),
            reply: tx,
            download_cancel: None,
            download_extension: None,
            download_grant: None,
            subscription_epoch: Some("tok-1".into()),
            resource_scope: shared.permits.scope("window.a", "req-1", &params).unwrap(),
            _slot: crate::host_ws::Slot {
                pending: shared.subscription_pending.clone(),
                bytes: shared.subscription_bytes.clone(),
                count: 0,
                ids: shared.ids.clone(),
                cancelled: shared.cancelled.clone(),
                id: "req-1".into(),
            },
        };
        shared
            .permits
            .begin_open("window.a", "sub-1", "tok-1", &params["target"])
            .unwrap();
        assert!(work
            .request(&shared, &contracts, 1, request)
            .unwrap()
            .is_none());
        assert_eq!(work.union.counts(), (1, 1));
        assert_eq!(work.bindings.len(), 1);
        let open_op = work.queued.pop_front().expect("open operation queued");
        work.union.sent(&open_op);
        let wire_id = open_op.params["subscriptionId"]
            .as_str()
            .unwrap()
            .to_owned();
        // Caller gives up and drops its reply receiver before the Host's Open reply arrives.
        drop(rx);
        let opened_effects = work
            .union
            .complete(
                &open_op,
                &json!({"subscriptionId": wire_id, "streamId": "stream-1"}),
            )
            .unwrap();
        work.effects(&shared, &contracts, 1, opened_effects)
            .unwrap();
        assert_eq!(
            work.union.counts().1,
            0,
            "dropped waiter must not leave member in union"
        );
        assert!(
            work.bindings.is_empty(),
            "dropped waiter must clear binding"
        );
        assert!(
            work.queued.iter().any(|op| op.kind == OperationKind::Close),
            "closing the orphaned member must enqueue a wire close"
        );
    }
}
