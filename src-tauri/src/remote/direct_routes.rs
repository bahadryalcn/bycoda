//! Reaching an SSH machine without SSH: its Host's own TLS listener on the home
//! network and on Tailscale. The Host names those addresses and the certificate
//! authority to pin over the already authenticated connection; every address must
//! then prove the Host's identity with this machine's credential before it carries
//! anything. A direct route is tried before an ssh is started, and SSH stays the
//! way in whenever none answers.
use super::host_proof::Unproven;
use super::*;
use crate::remote_routes::{self, FoundEndpoint};
use crate::remote_ssh::race::{Race, GRACE};
use crate::remote_ssh::TunnelLease;
use std::time::{Duration, Instant};

const CAPABILITY: &str = "desktop.access.v1";
/// Longest the direct routes together may hold back an ssh start.
const SELECT_BUDGET: Duration = Duration::from_secs(3);
/// After no direct route answered, SSH is used without asking them again for this long.
const FAILURE_MEMO: Duration = Duration::from_secs(10);
/// How often the Host is asked for its addresses, after an answer and after a failure.
const LEARN_AGAIN: Duration = Duration::from_secs(10 * 60);
const LEARN_RETRY: Duration = Duration::from_secs(60);
const HEALTH_TIMEOUT: Duration = Duration::from_millis(2500);
/// How long a route in use may stay silent after a network change.
const RECHECK_BUDGET: Duration = Duration::from_secs(5);
/// Between two tries of a route that failed sooner: right after waking every request
/// fails at once, until the network is back.
const RECHECK_PAUSE: Duration = Duration::from_millis(500);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RouteAttempt {
    route: &'static str,
    outcome: &'static str,
    elapsed_ms: u128,
}

fn proof_outcome(result: &Result<(), Unproven>, expired: bool) -> &'static str {
    match result {
        Ok(()) => "verified",
        Err(Unproven::Identity(_)) => "identity",
        Err(Unproven::Unavailable(_)) if expired => "timeout",
        Err(Unproven::Unavailable(_)) => "unavailable",
    }
}

/// A cheap recovery read while SSH is waiting or winding down. Never starts
/// another login, dispatches a user operation, or accepts a descriptor alone.
#[tauri::command]
pub async fn remote_probe_direct(
    app: AppHandle,
    machine_id: String,
    environment_id: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || probe_direct(&app, &machine_id, &environment_id))
        .await
        .map_err(|_| "Direct connection check stopped".to_string())?
}

fn probe_direct(app: &AppHandle, machine_id: &str, environment_id: &str) -> Result<Value, String> {
    let state = app.state::<RemoteConnections>();
    let machine = saved_ws_machine(app, &state, machine_id).map_err(native_ws_failure)?;
    require_machine_environment(&machine, Some(environment_id))?;
    if !eligible(&machine) || remote_routes::direct_endpoints(environment_id).is_empty() {
        return Ok(Value::Null);
    }
    let started = Instant::now();
    let deadline = started + SELECT_BUDGET;
    let attempt = uuid::Uuid::new_v4();
    let endpoints = candidates(&machine);
    let skipped = remote_routes::direct_endpoints(environment_id)
        .into_iter()
        .filter(|origin| remote_routes::is_foreign_lan(origin) && !endpoints.contains(origin))
        .map(|_| RouteAttempt {
            route: "lan",
            outcome: "foreign",
            elapsed_ms: 0,
        })
        .collect::<Vec<_>>();
    let results = Arc::new(Mutex::new(skipped));
    let reports = results.clone();
    let best = first_proven(
        &machine,
        &endpoints,
        SELECT_BUDGET,
        GRACE,
        move |machine, endpoint, budget| {
            let result = prove(machine, endpoint, budget);
            let route = if remote_routes::route_rank(endpoint) == 1 {
                "tailscale"
            } else {
                "lan"
            };
            let outcome = proof_outcome(&result, Instant::now() >= deadline);
            let elapsed_ms = started.elapsed().as_millis();
            log::debug!("remote probe {attempt} {route} proof {outcome} {elapsed_ms}ms");
            reports
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(RouteAttempt {
                    route,
                    outcome,
                    elapsed_ms,
                });
            result.is_ok()
        },
    );
    let mut attempts = results
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    if Instant::now() >= deadline {
        for endpoint in &endpoints {
            let route = if remote_routes::route_rank(endpoint) == 1 {
                "tailscale"
            } else {
                "lan"
            };
            if !attempts.iter().any(|report| report.route == route) {
                attempts.push(RouteAttempt {
                    route,
                    outcome: "timeout",
                    elapsed_ms: started.elapsed().as_millis(),
                });
            }
        }
    }
    let report = |ready: bool| {
        let tailscale_here = own_networks::OwnNetworks::current().map(|own| own.has_tailscale());
        json!({"ready":ready,"attempts":attempts,"tailscaleHere":tailscale_here})
    };
    let mut ready = false;
    if let Some(endpoint) = best.filter(|origin| candidates(&machine).contains(origin)) {
        account_routes::require_machine_enabled(&machine)?;
        let descriptor = match rpc_until(
            &endpoint,
            machine.route_pin(&endpoint),
            &machine.token,
            Some(environment_id),
            "environment.describe",
            json!({}),
            deadline,
        ) {
            Ok(descriptor) => descriptor,
            Err(error)
                if tunnel_may_be_silent(&error)
                    || error.starts_with("Host operation deadline elapsed") =>
            {
                log::debug!(
                    "remote probe {attempt} describe unavailable {}ms",
                    started.elapsed().as_millis()
                );
                return Ok(report(false));
            }
            Err(error) => return Err(error),
        };
        if descriptor["environmentId"] != environment_id {
            return Err("Host identity changed. Add this machine again before continuing.".into());
        }
        with_current_ws_machine(app, &state, &machine, || {
            if account_routes::require_machine_enabled(&machine).is_ok()
                && candidates(&machine).contains(&endpoint)
                && remote_routes::account_in_use(environment_id)
                    .is_none_or(|route| route == endpoint)
            {
                remote_routes::mark_endpoint_proven(environment_id, &endpoint);
                remote_routes::note_account_route(environment_id, Some(&endpoint));
                state.observe_ws_capability(&machine, &descriptor);
                ready = true;
            }
            Ok(())
        })
        .map_err(native_ws_failure)?;
    }
    Ok(report(ready))
}

/// Whether this machine may be reached directly: the listener accepts only a
/// credential bound to our key, and only the pinned certificate is accepted here.
fn eligible(machine: &StoredMachine) -> bool {
    machine.ssh.is_some()
        && machine.tls_ca_pin.is_some()
        && machine.proof_seed.is_some()
        && !machine.token.is_empty()
        && !machine.local_host
}

/// The direct route this SSH machine's requests use now.
pub(super) fn in_use(machine: &StoredMachine) -> Option<String> {
    remote_routes::account_in_use(&machine.environment_id)
        .filter(|endpoint| eligible(machine) && remote_routes::route_uses_pin(endpoint))
}

pub(super) fn candidates(machine: &StoredMachine) -> Vec<String> {
    machine
        .ssh
        .as_ref()
        .map(|ssh| {
            remote_routes::allowed_direct(
                remote_routes::direct_endpoints(&machine.environment_id),
                ssh,
            )
        })
        .unwrap_or_default()
}

pub(super) fn retire_disabled(state: &RemoteConnections, machine: &StoredMachine) {
    if let Some(active) = in_use(machine) {
        if !candidates(machine).contains(&active) {
            remote_routes::retire_account_endpoint(&machine.environment_id, &active);
            state.retire_sockets(&machine.id);
        }
    }
}

/// An explicit preference change can move a healthy connection, but only to
/// a route which proved itself. Never tear down a working fallback on silence.
pub(crate) fn refresh_settings(app: &AppHandle, machine_id: &str, environment_id: &str) {
    let state = app.state::<RemoteConnections>();
    let Ok(machine) = saved_ws_machine(app, &state, machine_id) else {
        return;
    };
    if machine.environment_id != environment_id {
        return;
    }
    forget_failures(|id| id == environment_id);
    retire_disabled(&state, &machine);
    let Some(current) = in_use(&machine) else {
        return;
    };
    if account_routes::require_machine_enabled(&machine).is_err() {
        return;
    }
    let Some(first) = candidates(&machine).into_iter().next() else {
        return;
    };
    if first == current || prove(&machine, &first, SELECT_BUDGET).is_err() {
        return;
    }
    let _ = with_current_ws_machine(app, &state, &machine, || {
        if account_routes::require_machine_enabled(&machine).is_ok()
            && in_use(&machine).as_ref() == Some(&current)
            && candidates(&machine).first() == Some(&first)
        {
            remote_routes::mark_endpoint_proven(environment_id, &first);
            remote_routes::note_account_route(environment_id, Some(&first));
            state.retire_sockets(machine_id);
        }
        Ok(())
    });
}

/// Per environment: when no direct route answered last. The inner lock is held
/// while they are tried, so requests that arrive together try them once.
type Attempt = Arc<Mutex<Option<Instant>>>;
static ATTEMPTS: Mutex<Option<HashMap<String, Attempt>>> = Mutex::new(None);

fn with_attempts<T>(action: impl FnOnce(&mut HashMap<String, Attempt>) -> T) -> T {
    let mut guard = ATTEMPTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    action(guard.get_or_insert_with(HashMap::new))
}

/// Tries the direct routes again at the next connect of the environments `known` picks.
pub(super) fn forget_failures(known: impl Fn(&str) -> bool) {
    // An attempt still running keeps its own memo; it is about the old network.
    with_attempts(|attempts| attempts.retain(|id, _| !known(id)));
}

/// Before an ssh is started for `machine`: adopts the best direct route that
/// proves itself now. Does nothing while the machine already has a way in.
pub(super) fn select(state: &RemoteConnections, machine: &StoredMachine, allow_connect: bool) {
    select_for_request(state, machine, allow_connect, false);
}

pub(super) fn select_for_request(
    state: &RemoteConnections,
    machine: &StoredMachine,
    allow_connect: bool,
    describe: bool,
) -> Option<remote_ssh::PendingOrder> {
    if !eligible(machine) {
        return None;
    }
    if !allow_connect || remote_routes::account_in_use(&machine.environment_id).is_some() {
        retire_disabled(state, machine);
        if !allow_connect || remote_routes::account_in_use(&machine.environment_id).is_some() {
            return None;
        }
    }
    let attempt = uuid::Uuid::new_v4();
    let pending = if describe
        && account_routes::require_machine_enabled(machine).is_ok()
        && remote_routes::account_in_use(&machine.environment_id).is_none()
        && !state.tunnels.is_up(&machine.id)
        && !candidates(machine).is_empty()
    {
        machine
            .ssh
            .as_ref()
            .map(|target| remote_ssh::prepare_order(target, attempt))
    } else {
        None
    };
    select_with(
        state,
        machine,
        allow_connect,
        move |machine, endpoint, budget| {
            let started = Instant::now();
            let result = prove(machine, endpoint, budget);
            let route = if remote_routes::route_rank(endpoint) == 1 {
                "tailscale"
            } else {
                "lan"
            };
            let outcome = proof_outcome(&result, started.elapsed() >= budget);
            log::debug!(
                "remote probe {attempt} {route} proof {outcome} {}ms",
                started.elapsed().as_millis()
            );
            result.is_ok()
        },
    );
    pending
}

fn select_with(
    state: &RemoteConnections,
    machine: &StoredMachine,
    allow_connect: bool,
    prover: impl Fn(&StoredMachine, &str, Duration) -> bool + Clone + Send + 'static,
) {
    let environment_id = &machine.environment_id;
    retire_disabled(state, machine);
    let has_way_in = || {
        remote_routes::account_in_use(environment_id).is_some() || state.tunnels.is_up(&machine.id)
    };
    if !allow_connect
        || !eligible(machine)
        || has_way_in()
        || account_routes::require_machine_enabled(machine).is_err()
    {
        return;
    }
    // SSH still tries a home address of another network, last. Here it would only
    // hold back the connection.
    let endpoints = candidates(machine);
    if endpoints.is_empty() {
        return;
    }
    let attempt =
        with_attempts(|attempts| attempts.entry(environment_id.clone()).or_default().clone());
    let mut failed = attempt
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if has_way_in() || failed.is_some_and(|at| at.elapsed() < FAILURE_MEMO) {
        return;
    }
    match first_proven(machine, &endpoints, SELECT_BUDGET, GRACE, prover) {
        Some(endpoint) => {
            if !candidates(machine).contains(&endpoint)
                || account_routes::require_machine_enabled(machine).is_err()
            {
                return;
            }
            *failed = None;
            remote_routes::mark_endpoint_proven(environment_id, &endpoint);
            remote_routes::note_account_route(environment_id, Some(&endpoint));
            log::info!("remote connection: using a direct route, no ssh started");
        }
        None => *failed = Some(Instant::now()),
    }
}

/// A new proof, never a remembered one: the question is whether it answers now.
fn prove(machine: &StoredMachine, endpoint: &str, budget: Duration) -> Result<(), Unproven> {
    remote_routes::forget_account_identity(&machine.environment_id, endpoint);
    remote_routes::verify_account_endpoint_with_pin(
        endpoint,
        &machine.environment_id,
        &machine.token,
        budget,
        machine.route_pin(endpoint),
    )
}

/// Asks again until the route proves itself or `budget` ends. Another Host behind it
/// ends that sooner.
fn prove_within(
    machine: &StoredMachine,
    endpoint: &str,
    budget: Duration,
    prover: impl Fn(&StoredMachine, &str, Duration) -> Result<(), Unproven>,
) -> bool {
    let deadline = Instant::now() + budget;
    let left = || deadline.saturating_duration_since(Instant::now());
    loop {
        match prover(machine, endpoint, left()) {
            Ok(()) => return true,
            Err(Unproven::Identity(_)) => return false,
            Err(Unproven::Unavailable(_)) if left().is_zero() => return false,
            Err(Unproven::Unavailable(_)) => std::thread::sleep(left().min(RECHECK_PAUSE)),
        }
    }
}

/// Proves all `endpoints` at once and returns the best that answers. One that works
/// waits `grace` for a better one.
fn first_proven(
    machine: &StoredMachine,
    endpoints: &[String],
    budget: Duration,
    grace: Duration,
    prover: impl Fn(&StoredMachine, &str, Duration) -> bool + Clone + Send + 'static,
) -> Option<String> {
    let (send, receive) = std::sync::mpsc::channel();
    for (index, endpoint) in endpoints.iter().cloned().enumerate() {
        let (send, machine, prover) = (send.clone(), machine.clone(), prover.clone());
        std::thread::spawn(move || {
            let _ = send.send((index, prover(&machine, &endpoint, budget)));
        });
    }
    drop(send);
    let deadline = Instant::now() + budget;
    let mut race = Race::new(endpoints.len(), grace);
    loop {
        let now = Instant::now();
        if race.settled(now) || now >= deadline {
            break;
        }
        let until = race.grace_end().map_or(deadline, |end| end.min(deadline));
        match receive.recv_timeout(until.saturating_duration_since(now)) {
            Ok((index, proven)) => race.note(index, proven, Instant::now()),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    race.best().map(|index| endpoints[index].clone())
}

/// Whether the listener behind a direct route still answers at all, after a
/// request over it ended without one: a slow Host must not lose its route.
pub(super) fn still_answers(machine: &StoredMachine, endpoint: &str) -> bool {
    (0..2).any(|_| {
        rpc_agent_for(machine.route_pin(endpoint)).is_ok_and(|agent| {
            matches!(
                agent
                    .get(&format!("{endpoint}/.well-known/bycoda-host"))
                    .timeout(HEALTH_TIMEOUT)
                    .call(),
                Ok(_) | Err(ureq::Error::Status(..))
            )
        })
    })
}

/// The way one native channel reaches a machine: a direct route, its SSH tunnel,
/// or the saved address of a machine without SSH.
pub(super) struct Transport {
    pub endpoint: String,
    pub lease: Option<TunnelLease>,
}

pub(super) fn transport(
    state: &RemoteConnections,
    machine: &StoredMachine,
) -> Result<Transport, String> {
    let Some(target) = &machine.ssh else {
        return Ok(Transport {
            endpoint: machine.endpoint.clone(),
            lease: None,
        });
    };
    select(state, machine, true);
    if let Some(endpoint) = in_use(machine) {
        return Ok(Transport {
            endpoint,
            lease: None,
        });
    }
    let lease = state
        .tunnels
        .endpoint(&machine.id, &machine.environment_id, target, true)?;
    Ok(Transport {
        endpoint: lease.endpoint.clone(),
        lease: Some(lease),
    })
}

/// After a network change: every direct route in use is proven again, with the
/// machine's other direct routes, so coming home moves back to the home address.
pub(super) fn recheck(app: &AppHandle, state: &RemoteConnections) {
    let machines = {
        let Ok(_guard) = state.store.lock() else {
            return;
        };
        let Some(machines) = store_path(app)
            .ok()
            .and_then(|path| read_shared(&path).ok())
        else {
            return;
        };
        machines
    };
    std::thread::scope(|scope| {
        for machine in machines.iter() {
            // A computer the owner turned off is left alone.
            let Some(current) = in_use(machine)
                .filter(|_| account_routes::require_machine_enabled(machine).is_ok())
            else {
                continue;
            };
            scope.spawn(move || {
                if recheck_machine(state, machine, &current, RECHECK_BUDGET, prove) {
                    state.connection_lost(
                        app,
                        remote_ssh::TunnelExit {
                            environment_id: machine.environment_id.clone(),
                            exit_code: None,
                            stderr: String::new(),
                        },
                    );
                }
            });
        }
    });
}

/// Whether the machine lost `current`, its direct route in use, with no other direct
/// route to take its place.
fn recheck_machine(
    state: &RemoteConnections,
    machine: &StoredMachine,
    current: &str,
    budget: Duration,
    prover: impl Fn(&StoredMachine, &str, Duration) -> Result<(), Unproven> + Clone + Send + 'static,
) -> bool {
    let environment_id = &machine.environment_id;
    let endpoints = candidates(machine);
    let best = first_proven(
        machine,
        &endpoints,
        budget,
        GRACE,
        move |machine, endpoint, budget| prove_within(machine, endpoint, budget, &prover),
    );
    // A request may have changed the route meanwhile; that is newer.
    if in_use(machine).as_deref() != Some(current) || best.as_deref() == Some(current) {
        return false;
    }
    if let Some(best) = best.filter(|endpoint| candidates(machine).contains(endpoint)) {
        remote_routes::mark_endpoint_proven(environment_id, &best);
        remote_routes::note_account_route(environment_id, Some(&best));
        state.retire_sockets(&machine.id);
        return false;
    }
    remote_routes::retire_account_endpoint(environment_id, current);
    true
}

/// What the Host says about its own listener.
#[derive(Debug, PartialEq, Eq)]
enum Access {
    Ready { pin: String, endpoints: Vec<String> },
    Off,
    Unknown,
}

fn read_access(status: &Value) -> Access {
    if status["enabled"].as_bool() == Some(false) {
        return Access::Off;
    }
    let Some(pin) = status["caPin"]
        .as_str()
        .filter(|pin| status["state"] == "ready" && pinned_tls::parse_ca_pin(pin).is_ok())
    else {
        return Access::Unknown;
    };
    let endpoints: Vec<String> = ["lan", "tailscale"]
        .iter()
        .filter_map(|kind| endpoint(status[kind]["endpoint"].as_str()?).ok())
        .filter(|origin| origin.starts_with("https://") && remote_routes::route_uses_pin(origin))
        .collect();
    if endpoints.is_empty() {
        return Access::Unknown;
    }
    Access::Ready {
        pin: pin.to_owned(),
        endpoints,
    }
}

static LEARN_AT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

fn learn_again_after(environment_id: &str, wait: Duration) {
    LEARN_AT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get_or_insert_with(HashMap::new)
        .insert(environment_id.to_owned(), Instant::now() + wait);
}

fn learn_due(environment_id: &str) -> bool {
    LEARN_AT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .and_then(|times| times.get(environment_id))
        .is_none_or(|at| Instant::now() >= *at)
}

/// Whether a described machine can be reached directly at all: its Host has the
/// listener, and our credential is bound to a key, which the listener requires.
fn can_learn(machine: &StoredMachine, descriptor: &Value) -> bool {
    machine.ssh.is_some()
        && !machine.local_host
        && machine.proof_seed.is_some()
        && descriptor["credential"]["proofBound"].as_bool() == Some(true)
        && descriptor["capabilities"]
            .as_array()
            .is_some_and(|capabilities| capabilities.iter().any(|name| name == CAPABILITY))
}

/// After a successful `environment.describe` of an SSH machine: asks its Host, now
/// and then and never in the caller's way, how it is reached without SSH.
pub(super) fn learn(app: &AppHandle, machine: &StoredMachine, descriptor: &Value) {
    if !can_learn(machine, descriptor) || !learn_due(&machine.environment_id) {
        return;
    }
    learn_again_after(&machine.environment_id, LEARN_RETRY);
    let (app, machine) = (app.clone(), machine.clone());
    std::thread::spawn(move || {
        let state = app.state::<RemoteConnections>();
        match learn_now(&app, &state, &machine) {
            Ok(()) => learn_again_after(&machine.environment_id, LEARN_AGAIN),
            Err(error) => log::info!("remote connection: no direct routes learned: {error}"),
        }
    });
}

fn learn_now(
    app: &AppHandle,
    state: &RemoteConnections,
    machine: &StoredMachine,
) -> Result<(), String> {
    let environment_id = &machine.environment_id;
    let route = || remote_routes::account_in_use(environment_id);
    let asked_over = route();
    let status = machine_rpc(state, machine, "desktop.access.status", json!({}), false)?;
    if route() != asked_over {
        return Err("the route changed meanwhile".into());
    }
    // Only SSH and an already pinned route authenticate the Host end to end. A
    // public tunnel's operator could name a certificate authority of its own.
    let over_ssh = asked_over.is_none();
    if !over_ssh && in_use(machine).is_none() {
        return Err("a public route cannot name a certificate".into());
    }
    let (pin, endpoints) = match read_access(&status) {
        Access::Ready { pin, endpoints } => (pin, endpoints),
        Access::Off => {
            remote_routes::forget_direct_endpoints(environment_id);
            return Ok(());
        }
        Access::Unknown => return Ok(()),
    };
    if !over_ssh && machine.tls_ca_pin.as_ref() != Some(&pin) {
        return Err("only SSH may replace the pinned certificate".into());
    }
    let mut pinned = machine.clone();
    pinned.tls_ca_pin = Some(pin.clone());
    let found = std::thread::scope(|scope| {
        let probes: Vec<_> = endpoints
            .into_iter()
            .map(|endpoint| {
                let pinned = &pinned;
                scope.spawn(move || FoundEndpoint {
                    proven: !remote_routes::is_foreign_lan(&endpoint)
                        && prove(pinned, &endpoint, remote_routes::IDENTITY_BUDGET).is_ok(),
                    endpoint,
                })
            })
            .collect();
        probes
            .into_iter()
            .filter_map(|probe| probe.join().ok())
            .collect::<Vec<_>>()
    });
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(app)?;
    let mut machines = read(&path)?;
    let new_authority = save_pin(&mut machines, machine, &pin)?;
    if new_authority != Authority::Same {
        write(&path, &machines)?;
    }
    remote_routes::merge_paired_endpoints(
        environment_id,
        &found,
        new_authority == Authority::Replaced,
    );
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Authority {
    Same,
    First,
    Replaced,
}

/// Pins `pin` on the machine the answer came from, if it is still saved unchanged.
fn save_pin(
    machines: &mut [StoredMachine],
    asked: &StoredMachine,
    pin: &str,
) -> Result<Authority, String> {
    let saved = machines
        .iter_mut()
        .find(|saved| same_request_route(asked, saved))
        .ok_or("the connection changed meanwhile")?;
    let authority = match saved.tls_ca_pin.as_deref() {
        Some(known) if known == pin => Authority::Same,
        Some(_) => Authority::Replaced,
        None => Authority::First,
    };
    saved.tls_ca_pin = Some(pin.to_owned());
    Ok(authority)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const PIN: &str = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    const HOME: &str = "https://192.168.1.10:3778";
    const TAILNET: &str = "https://100.70.0.10:3778";

    /// An SSH machine that also learned its Host's own listener.
    pub(in crate::remote) fn direct_machine(id: &str) -> StoredMachine {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id": id, "name": "test", "endpoint": "ssh://me@direct.invalid",
            "environmentId": format!("{id}-env"), "token": "unused",
            "ssh": {"target": "me@direct.invalid", "remotePort": 3776},
            "proofSeed": device_proof::encode_seed(&[7; 32]), "tlsCaPin": PIN
        }))
        .unwrap();
        let found = |endpoint: &str| FoundEndpoint {
            endpoint: endpoint.into(),
            proven: true,
        };
        remote_routes::merge_paired_endpoints(
            &machine.environment_id,
            &[found(TAILNET), found(HOME)],
            false,
        );
        machine
    }

    #[test]
    fn probe_outcomes_do_not_disclose_private_route_errors() {
        let unavailable = Err(Unproven::Unavailable("token=private".into()));
        assert_eq!(proof_outcome(&unavailable, false), "unavailable");
        assert_eq!(proof_outcome(&unavailable, true), "timeout");
        assert_eq!(
            proof_outcome(&Err(Unproven::Identity("private".into())), false),
            "identity"
        );
        assert_eq!(proof_outcome(&Ok(()), false), "verified");
    }

    #[test]
    fn direct_controls_apply_before_proof_and_on_active_fallback() {
        use remote_routes::{test_direct_settings, Prefer};
        let state = RemoteConnections::default();
        let mut machine = direct_machine("direct-controls");
        machine.ssh.as_mut().unwrap().target = "me@controls.invalid".into();
        let ssh = machine.ssh.as_ref().unwrap();
        test_direct_settings(ssh, &[], Prefer::Tailscale);
        select_with(&state, &machine, true, |_, _, _| true);
        assert_eq!(in_use(&machine).as_deref(), Some(TAILNET));
        test_direct_settings(ssh, &[], Prefer::Lan);
        assert!(!recheck_machine(
            &state,
            &machine,
            TAILNET,
            SELECT_BUDGET,
            |_, _, _| Ok(())
        ));
        assert_eq!(in_use(&machine).as_deref(), Some(HOME));
        test_direct_settings(ssh, &[], Prefer::Tailscale);
        assert!(!recheck_machine(
            &state,
            &machine,
            HOME,
            SELECT_BUDGET,
            |_, _, _| Ok(())
        ));
        assert_eq!(in_use(&machine).as_deref(), Some(TAILNET));
        test_direct_settings(ssh, &["100.70.0.10"], Prefer::Lan);
        select_with(&state, &machine, true, |_, endpoint, _| {
            assert_eq!(endpoint, HOME);
            true
        });
        assert_eq!(in_use(&machine).as_deref(), Some(HOME));
        let mut tried = Vec::new();
        let _ = account_routes::with_routes(&machine, "environment.describe", |route| {
            tried.push(route.map(str::to_owned));
            Err("Machine is unreachable".into())
        });
        assert_eq!(tried, [Some(HOME.to_owned()), None]);
    }

    #[test]
    fn a_direct_route_is_used_without_starting_ssh() {
        let state = RemoteConnections::default();
        let machine = direct_machine("direct-first");
        select_with(&state, &machine, true, |_, endpoint, _| endpoint == HOME);
        assert_eq!(in_use(&machine).as_deref(), Some(HOME));
        assert!(
            !state.tunnels.has_machine(&machine.id),
            "no ssh was started"
        );
        let transport = transport(&state, &machine).unwrap();
        assert_eq!(transport.endpoint, HOME);
        assert!(transport.lease.is_none());
    }

    #[test]
    fn the_home_address_wins_within_the_grace_though_tailscale_answers_sooner() {
        let machine = direct_machine("direct-grace");
        let (answered, tailscale) = std::sync::mpsc::channel();
        let tailscale = Arc::new(Mutex::new(tailscale));
        let long = Duration::from_secs(60);
        let best = first_proven(
            &machine,
            &[HOME.into(), TAILNET.into()],
            long,
            long,
            move |_, endpoint, _| {
                if endpoint == HOME {
                    tailscale.lock().unwrap().recv().is_ok()
                } else {
                    answered.send(()).is_ok()
                }
            },
        );
        assert_eq!(best.as_deref(), Some(HOME));
    }

    #[test]
    fn a_wake_keeps_the_direct_route_that_fails_at_once_until_the_network_is_back() {
        let state = RemoteConnections::default();
        let machine = direct_machine("direct-wake");
        remote_routes::note_account_route(&machine.environment_id, Some(HOME));
        let tries = Arc::new(AtomicUsize::new(0));
        let count = tries.clone();
        let waking = move |_: &StoredMachine, endpoint: &str, _: Duration| {
            if endpoint == HOME && count.fetch_add(1, Ordering::SeqCst) >= 2 {
                return Ok(());
            }
            Err(Unproven::Unavailable("network is unreachable".into()))
        };
        let long = Duration::from_secs(60);
        assert!(!recheck_machine(&state, &machine, HOME, long, waking));
        assert_eq!(tries.load(Ordering::SeqCst), 3);
        assert_eq!(in_use(&machine).as_deref(), Some(HOME));

        // One that stays silent is lost when the budget ends, one that answers as another
        // Host at once.
        let silent = |_: &StoredMachine, _: &str, _: Duration| Err("still silent".into());
        let short = Duration::from_millis(20);
        assert!(recheck_machine(&state, &machine, HOME, short, silent));
        assert_eq!(in_use(&machine), None);
        remote_routes::note_account_route(&machine.environment_id, Some(HOME));
        let other = |_: &StoredMachine, _: &str, _: Duration| {
            Err(Unproven::Identity("Host identity changed".into()))
        };
        let started = Instant::now();
        assert!(recheck_machine(&state, &machine, HOME, long, other));
        assert!(started.elapsed() < long);
    }

    #[test]
    fn away_from_home_tailscale_is_used_and_ssh_when_neither_answers() {
        let state = RemoteConnections::default();
        let machine = direct_machine("direct-away");
        select_with(&state, &machine, true, |_, endpoint, _| endpoint == TAILNET);
        assert_eq!(in_use(&machine).as_deref(), Some(TAILNET));

        let silent = direct_machine("direct-silent");
        let tries = Arc::new(AtomicUsize::new(0));
        let count = tries.clone();
        let prover = move |_: &StoredMachine, _: &str, _: Duration| {
            count.fetch_add(1, Ordering::SeqCst);
            false
        };
        select_with(&state, &silent, true, prover.clone());
        // The failure is remembered, so SSH is not held back again at once.
        select_with(&state, &silent, true, prover.clone());
        assert_eq!(in_use(&silent), None);
        assert_eq!(tries.load(Ordering::SeqCst), 2);
        // A network change ends that wait.
        forget_failures(|id| id == silent.environment_id);
        select_with(&state, &silent, true, prover);
        assert_eq!(tries.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn nothing_is_tried_for_a_passive_request_or_an_unbound_or_unpinned_machine() {
        let state = RemoteConnections::default();
        let never =
            |_: &StoredMachine, _: &str, _: Duration| -> bool { panic!("no route may be tried") };
        let machine = direct_machine("direct-passive");
        select_with(&state, &machine, false, never);
        let mut unbound = machine.clone();
        unbound.proof_seed = None;
        select_with(&state, &unbound, true, never);
        let mut unpinned = machine.clone();
        unpinned.tls_ca_pin = None;
        select_with(&state, &unpinned, true, never);
        assert_eq!(in_use(&machine), None);
    }

    #[test]
    fn the_host_status_names_only_pinned_private_addresses() {
        let status = json!({
            "enabled": true, "state": "ready", "caPin": PIN,
            "lan": {"address": "192.168.1.10", "port": 3778, "endpoint": HOME},
            "tailscale": {"address": "100.70.0.10", "port": 3778, "endpoint": TAILNET},
        });
        assert_eq!(
            read_access(&status),
            Access::Ready {
                pin: PIN.into(),
                endpoints: vec![HOME.into(), TAILNET.into()]
            }
        );
        let with = |key: &str, value: Value| {
            let mut status = status.clone();
            status[key] = value;
            read_access(&status)
        };
        assert_eq!(with("enabled", json!(false)), Access::Off);
        assert_eq!(with("caPin", json!("sha256/bad")), Access::Unknown);
        assert_eq!(with("state", json!("unavailable")), Access::Unknown);
        for refused in ["https://8.8.8.8:3778", "http://192.168.1.10:3778"] {
            assert_eq!(
                with("lan", json!({ "endpoint": refused })),
                Access::Ready {
                    pin: PIN.into(),
                    endpoints: vec![TAILNET.into()]
                }
            );
        }
    }

    #[test]
    fn an_ssh_machine_saves_the_pin_and_direct_endpoints() {
        let mut machine = direct_machine("direct-learn");
        machine.tls_ca_pin = None;
        let descriptor = json!({
            "capabilities": [CAPABILITY], "credential": {"proofBound": true}
        });
        assert!(can_learn(&machine, &descriptor));
        // The listener would refuse a credential without a key.
        assert!(!can_learn(
            &machine,
            &json!({"capabilities": [CAPABILITY], "credential": {"proofBound": false}})
        ));
        let mut machines = vec![machine.clone()];
        assert_eq!(
            save_pin(&mut machines, &machine, PIN).unwrap(),
            Authority::First
        );
        assert_eq!(machines[0].tls_ca_pin.as_deref(), Some(PIN));
        assert!(machines[0].ssh.is_some(), "SSH stays the other way in");
        // The request that learned it still belongs to this machine.
        assert_eq!(
            save_pin(&mut machines, &machine, PIN).unwrap(),
            Authority::Same
        );
        // A machine paired again meanwhile is left alone.
        machines[0].token = "another".into();
        assert!(save_pin(&mut machines, &machine, PIN).is_err());
    }
}
