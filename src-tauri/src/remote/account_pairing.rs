//! Desktop-to-desktop pairing through the account mailbox. The renderer opens the sealed ticket
//! (it holds the key); this command redeems it. Native verifies the Host identity on the route
//! before the one-time ticket is sent, and the credential goes straight into the store.
use super::*;
use crate::remote_routes::{self, PairedEndpoint};

const MAX_BODY_BYTES: u64 = 4096;

const MAX_DIRECT_ROUTES: usize = 6;
const IDENTITY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(6);
const REDEEM_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

fn direct_origins(routes: &[String], ca_pin: Option<&str>) -> Result<Vec<PairedEndpoint>, String> {
    if routes.is_empty() || routes.len() > MAX_DIRECT_ROUTES {
        return Err("Direct pairing requires one to six Host addresses".into());
    }
    if let Some(pin) = ca_pin {
        pinned_tls::parse_ca_pin(pin)?;
    }
    let mut origins = Vec::new();
    for route in routes {
        let origin = endpoint(route)?;
        let pin = ca_pin.filter(|_| remote_routes::route_uses_pin(&origin));
        validate_route_pin(&origin, pin)?;
        let route = PairedEndpoint {
            endpoint: origin,
            ca_pin: pin.map(str::to_owned),
        };
        if !origins.contains(&route) {
            origins.push(route);
        }
    }
    remote_routes::sort_origins(&mut origins, |route| &route.endpoint);
    Ok(origins)
}

/// Public identity plus ticket possession must match before sending the ticket.
fn verify_identity(
    route: &PairedEndpoint,
    environment_id: &str,
    ticket: &str,
) -> Result<(), String> {
    let origin = &route.endpoint;
    let ca_pin = route.ca_pin.as_deref();
    let response = pinned_tls::ureq_agent(ca_pin, IDENTITY_TIMEOUT)?
        .get(&format!("{origin}/.well-known/bycoda-host"))
        .call()
        .map_err(|_| "Could not reach this computer on its published address")?;
    let descriptor: Value = serde_json::from_reader(response.into_reader().take(MAX_BODY_BYTES))
        .map_err(|_| "Invalid computer identity")?;
    if descriptor.get("environmentId").and_then(Value::as_str) != Some(environment_id) {
        return Err("This address belongs to a different computer".into());
    }
    match ca_pin {
        Some(pin) => host_proof::verify_with_pin(
            origin,
            environment_id,
            ticket,
            "pairing",
            IDENTITY_TIMEOUT,
            Some(pin),
        ),
        None => host_proof::verify(origin, environment_id, ticket, "pairing", IDENTITY_TIMEOUT),
    }
    .map_err(String::from)
}

fn redeem_body(
    environment_id: &str,
    ticket: &str,
    claim_id: &str,
    device_name: &str,
    proof_key: &Value,
    replaces: Option<&Value>,
) -> Value {
    let mut body = json!({
        "version": 1,
        "environmentId": environment_id,
        "ticket": ticket,
        "claimId": claim_id,
        "deviceName": device_name.chars().take(100).collect::<String>(),
        "proofKey": proof_key,
    });
    if let Some(replaces) = replaces {
        body["replaces"] = replaces.clone();
    }
    body
}

/// Reads `{ "result": { deviceId, token, environmentId } }` and returns the token only when
/// the credential is for the expected environment.
fn redeemed_token(reply: &Value, environment_id: &str) -> Result<String, String> {
    let result = reply.get("result").ok_or("Pairing was refused")?;
    if result.get("environmentId").and_then(Value::as_str) != Some(environment_id) {
        return Err("Host identity changed".into());
    }
    result
        .get("token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "Pairing was refused".into())
}

/// The Host's own reason for refusing, on one bounded line. It is written for the
/// person pairing: which code or link was wrong, or that it has expired.
fn refusal(body: &[u8]) -> String {
    let reason: String = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|reply| Some(reply.get("error")?.as_str()?.to_owned()))
        .unwrap_or_default()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(300)
        .collect();
    match reason.trim() {
        "" => "This computer refused the pairing. Try again.".into(),
        reason => format!("This computer refused the pairing: {reason}"),
    }
}

fn redeem(
    route: &PairedEndpoint,
    environment_id: &str,
    ticket: &str,
    claim_id: &str,
    device_name: &str,
    proof_key: &Value,
    replaces: Option<&Value>,
) -> Result<String, String> {
    let response = pinned_tls::ureq_agent(route.ca_pin.as_deref(), REDEEM_TIMEOUT)?
        .post(&format!("{}/mobile/pairing/redeem", route.endpoint))
        .set("Content-Type", "application/json")
        .send_string(
            &redeem_body(
                environment_id,
                ticket,
                claim_id,
                device_name,
                proof_key,
                replaces,
            )
            .to_string(),
        )
        .map_err(|error| match error {
            ureq::Error::Status(_, response) => {
                let mut body = Vec::new();
                let _ = response
                    .into_reader()
                    .take(MAX_BODY_BYTES)
                    .read_to_end(&mut body);
                refusal(&body)
            }
            // The one-time ticket may have been used, so it is not sent again.
            ureq::Error::Transport(_) => {
                "The connection ended before this computer answered the pairing. Create a new code or link there and try again.".into()
            }
        })?;
    let reply: Value = serde_json::from_reader(response.into_reader().take(MAX_BODY_BYTES))
        .map_err(|_| "Invalid pairing response")?;
    redeemed_token(&reply, environment_id)
}

/// The saved credential for this Host that the new one replaces, when this computer already
/// holds one: the Host retires it once the new credential is saved and in use, so pairing again
/// leaves no duplicate.
fn earlier_seed(
    app: &AppHandle,
    environment_id: &str,
) -> Result<Option<device_proof::Seed>, String> {
    let state = app.state::<RemoteConnections>();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    Ok(read_shared(&store_path(app)?)?
        .iter()
        .filter(|machine| machine.environment_id == environment_id)
        .find_map(proof_binding::replaceable_seed))
}

/// The one way to redeem a pairing ticket. Verifies the Host on the first reachable route,
/// redeems the ticket there and saves the machine; its other routes are learned. A computer
/// already saved over SSH keeps SSH and gains these routes.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn remote_pair_connect(
    app: AppHandle,
    name: String,
    environment_id: String,
    routes: Vec<String>,
    ticket: String,
    claim_id: String,
    device_name: String,
    ca_pin: Option<String>,
) -> Result<Machine, String> {
    let origins = direct_origins(&routes, ca_pin.as_deref())?;
    let ca_pin = origins.iter().find_map(|route| route.ca_pin.clone());
    let request = PairingRequest {
        name,
        environment_id,
        origins,
        ticket,
        claim_id,
        device_name,
        ca_pin,
    };
    crate::harness::run_blocking("remote_pair_connect", move || pair(app, request)).await
}

struct PairingRequest {
    name: String,
    environment_id: String,
    origins: Vec<PairedEndpoint>,
    ticket: String,
    claim_id: String,
    device_name: String,
    ca_pin: Option<String>,
}

fn pair(app: AppHandle, request: PairingRequest) -> Result<Machine, String> {
    let PairingRequest {
        name,
        environment_id,
        origins,
        ticket,
        claim_id,
        device_name,
        ca_pin,
    } = request;
    let mut last = "Could not reach this computer on its published address".to_string();
    for (index, route) in origins.iter().enumerate() {
        if let Err(error) = verify_identity(route, &environment_id, &ticket) {
            last = error;
            continue;
        }
        let key = PairingKey::new(device_proof::generate_seed()?, &environment_id);
        let new_x = device_proof::public_x(&key.seed)?;
        let replaces = earlier_seed(&app, &environment_id)?
            .map(|seed| device_proof::sign_replacement(&seed, &claim_id, &new_x, &environment_id))
            .transpose()?;
        // Once redemption is dispatched, the ticket may already have been consumed.
        let token = redeem(
            route,
            &environment_id,
            &ticket,
            &claim_id,
            &device_name,
            &device_proof::public_jwk(&key.seed)?,
            replaces.as_ref(),
        )?;
        let token = normalize_device_token(&token)?;
        let state = app.state::<RemoteConnections>();
        let machine = connect_host(
            app.clone(),
            state,
            name,
            route.clone(),
            token.clone(),
            ConnectMode::Direct(ca_pin.clone()),
            Some(key),
        )?;
        learn_direct_routes(&app, &machine, &token, &origins, index, ca_pin.as_deref())?;
        return Ok(machine);
    }
    Err(last)
}

fn learn_direct_routes(
    app: &AppHandle,
    machine: &Machine,
    token: &str,
    origins: &[PairedEndpoint],
    selected: usize,
    ca_pin: Option<&str>,
) -> Result<(), String> {
    let environment_id = &machine.environment_id;
    let answered: Vec<bool> = std::thread::scope(|scope| {
        let probes: Vec<_> = origins
            .iter()
            .enumerate()
            .map(|(index, route)| {
                scope.spawn(move || {
                    index == selected
                        || remote_routes::verify_account_endpoint_with_pin(
                            &route.endpoint,
                            environment_id,
                            token,
                            remote_routes::IDENTITY_BUDGET,
                            route.ca_pin.as_deref(),
                        )
                        .is_ok()
                })
            })
            .collect();
        probes
            .into_iter()
            .map(|probe| probe.join().unwrap_or(false))
            .collect()
    });
    let learned = learned_routes(origins, &answered, selected, machine.ssh.is_some());
    let state = app.state::<RemoteConnections>();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    if !read_uncached(&store_path(app)?)?.iter().any(|saved| {
        saved.id == machine.id
            && &saved.environment_id == environment_id
            && saved.token == token
            && saved.endpoint == machine.endpoint
            && (ca_pin.is_none() || saved.tls_ca_pin.as_deref() == ca_pin)
    }) {
        return Err("Connection changed during direct route discovery".into());
    }
    remote_routes::merge_paired_endpoints(environment_id, &learned.endpoints, false);
    if let Some(tunnel) = learned.tunnel {
        remote_routes::learn_account_endpoint(environment_id, tunnel);
    }
    remote_routes::note_account_route(environment_id, learned.in_use.as_deref());
    Ok(())
}

#[derive(Debug, PartialEq)]
struct LearnedRoutes {
    endpoints: Vec<remote_routes::FoundEndpoint>,
    /// A Quick Tunnel: short-lived, so it is kept as a hint that is dropped once it fails.
    tunnel: Option<String>,
    /// The route the pairing used, when the machine's own record does not name it.
    in_use: Option<String>,
}

/// What a pairing teaches beside the saved address. An SSH machine's saved address is its SSH
/// one, so the route the pairing used is learned too. A private address that did not answer is
/// kept unproven: it is the Host's home address while this computer is away, or the reverse. So
/// is a Tailscale name: it is the Host's lasting address, and a new one takes minutes to resolve.
fn learned_routes(
    origins: &[PairedEndpoint],
    answered: &[bool],
    selected: usize,
    over_ssh: bool,
) -> LearnedRoutes {
    let mut learned = LearnedRoutes {
        endpoints: Vec::new(),
        tunnel: None,
        in_use: None,
    };
    for (index, (route, answered)) in origins.iter().zip(answered).enumerate() {
        // Plain HTTP is this computer's own loopback: nothing to come back to later.
        if (index == selected && !over_ssh) || !route.endpoint.starts_with("https://") {
            continue;
        }
        if index == selected {
            learned.in_use = Some(route.endpoint.clone());
        }
        if remote_routes::account_tunnel(&route.endpoint).is_some() {
            if *answered && learned.tunnel.is_none() {
                learned.tunnel = Some(route.endpoint.clone());
            }
        } else if *answered
            || route.ca_pin.is_some()
            || remote_routes::tailscale_origin(&route.endpoint).is_some()
        {
            learned.endpoints.push(remote_routes::FoundEndpoint {
                endpoint: route.endpoint.clone(),
                proven: *answered,
            });
        }
    }
    learned
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_routes_require_valid_pins_only_for_private_ip_literals() {
        let routes = [
            "https://box.example",
            "https://100.64.1.2:3778",
            "https://192.168.1.10:3778/",
            "https://node.tailnet.ts.net",
            "https://192.168.1.10:3778",
        ]
        .map(str::to_owned);
        assert!(direct_origins(&routes, None)
            .unwrap_err()
            .contains("require a CA pin"));
        assert!(direct_origins(&routes, Some("sha256/invalid")).is_err());
        let pin = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let accepted = direct_origins(&routes, Some(pin)).unwrap();
        let actual: Vec<_> = accepted
            .iter()
            .map(|route| (route.endpoint.as_str(), route.ca_pin.as_deref()))
            .collect();
        assert_eq!(
            actual,
            [
                ("https://192.168.1.10:3778", Some(pin)),
                ("https://100.64.1.2:3778", Some(pin)),
                ("https://box.example", None),
                ("https://node.tailnet.ts.net", None),
            ]
        );
    }

    #[test]
    fn direct_pairing_rejects_invalid_address_lists_before_dialing() {
        for route in [
            "http://192.168.1.10:3778",
            "https://user:pass@host.test",
            "https://host.test:0",
            "https://host.test/rpc",
        ] {
            assert!(direct_origins(&[route.into()], None).is_err(), "{route}");
        }
        assert!(direct_origins(&[], None).is_err());
        assert!(direct_origins(&vec!["https://host.test".to_string(); 7], None).is_err());
        assert!(direct_origins(&["http://127.0.0.1:3778".into()], None).is_ok());
    }

    #[test]
    fn a_pairing_teaches_an_ssh_machine_the_route_it_used() {
        let pin = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let origins = direct_origins(
            &[
                "https://192.168.1.10:3778".to_owned(),
                "https://100.64.1.2:3778".to_owned(),
                "https://gone.example".to_owned(),
                "https://a-b.trycloudflare.com".to_owned(),
            ],
            Some(pin),
        )
        .unwrap();
        // Away from home: Tailscale answered, the home address and one name did not.
        let answered = [false, true, false, true];
        let over_ssh = learned_routes(&origins, &answered, 1, true);
        let endpoints = |learned: &LearnedRoutes| {
            learned
                .endpoints
                .iter()
                .map(|found| (found.endpoint.clone(), found.proven))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            endpoints(&over_ssh),
            [
                ("https://192.168.1.10:3778".to_owned(), false),
                ("https://100.64.1.2:3778".to_owned(), true)
            ]
        );
        assert_eq!(over_ssh.in_use.as_deref(), Some("https://100.64.1.2:3778"));
        assert_eq!(
            over_ssh.tunnel.as_deref(),
            Some("https://a-b.trycloudflare.com")
        );
        // Without SSH the used route is the saved address itself.
        let direct = learned_routes(&origins, &answered, 1, false);
        assert_eq!(
            endpoints(&direct),
            [("https://192.168.1.10:3778".to_owned(), false)]
        );
        assert_eq!(direct.in_use, None);
    }

    #[test]
    fn a_tailscale_name_that_does_not_resolve_yet_is_kept_unproven() {
        let pin = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let origins = direct_origins(
            &[
                "https://192.168.1.10:3778".to_owned(),
                "https://box.tail.ts.net:8443".to_owned(),
                "https://fakets.net".to_owned(),
            ],
            Some(pin),
        )
        .unwrap();
        // Paired at home, moments after the other computer opened its Tailscale address.
        let learned = learned_routes(&origins, &[true, false, false], 0, false);
        assert_eq!(
            learned.endpoints,
            [remote_routes::FoundEndpoint {
                endpoint: "https://box.tail.ts.net:8443".to_owned(),
                proven: false,
            }]
        );
    }

    #[test]
    fn a_refusal_keeps_the_hosts_reason_on_one_bounded_line() {
        assert_eq!(
            refusal(br#"{"error":"This pairing code has expired."}"#),
            "This computer refused the pairing: This pairing code has expired."
        );
        assert_eq!(
            refusal(b"{\"error\":\"one\\ntwo\"}"),
            "This computer refused the pairing: one two"
        );
        for body in [&b"<html>"[..], b"{}", br#"{"error":" "}"#, b""] {
            assert_eq!(
                refusal(body),
                "This computer refused the pairing. Try again."
            );
        }
        let long = json!({ "error": "x".repeat(4000) }).to_string();
        assert!(refusal(long.as_bytes()).len() < 400);
    }

    #[test]
    fn redemption_requires_the_expected_environment() {
        let reply = json!({"result":{"deviceId":"d","token":"secret","environmentId":"env-1"}});
        assert_eq!(redeemed_token(&reply, "env-1").unwrap(), "secret");
        assert!(redeemed_token(&reply, "env-2").is_err());
        assert!(redeemed_token(&json!({"error":"no"}), "env-1").is_err());
    }

    #[test]
    fn redeem_body_carries_the_protocol_fields() {
        let body = redeem_body(
            "env-1",
            "ticket",
            "claim",
            "Laptop",
            &json!({"kty":"OKP","crv":"Ed25519","x":"key"}),
            None,
        );
        assert_eq!(body["proofKey"]["crv"], "Ed25519");
        assert_eq!(body["version"], 1);
        assert_eq!(body["environmentId"], "env-1");
        assert_eq!(body["ticket"], "ticket");
        assert_eq!(body["claimId"], "claim");
        assert_eq!(body["deviceName"], "Laptop");
        assert!(body.get("replaces").is_none());
    }

    #[test]
    fn redeem_body_names_the_replaced_credential_when_one_is_held() {
        let new_x = device_proof::public_x(&[2u8; 32]).unwrap();
        let replaces =
            device_proof::sign_replacement(&[1u8; 32], "claim", &new_x, "env-1").unwrap();
        let body = redeem_body(
            "env-1",
            "ticket",
            "claim",
            "Laptop",
            &json!({"kty":"OKP","crv":"Ed25519","x": new_x}),
            Some(&replaces),
        );
        assert_eq!(body["replaces"], replaces);
        assert_eq!(
            body["replaces"]["proofKey"]["x"],
            device_proof::public_x(&[1u8; 32]).unwrap()
        );
        assert!(body["replaces"]["signature"].as_str().is_some());
    }
}
