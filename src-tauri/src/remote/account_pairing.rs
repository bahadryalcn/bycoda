//! Desktop-to-desktop pairing through the account mailbox. The renderer opens the sealed ticket
//! (it holds the key); this command redeems it. Native verifies the Host identity on the route
//! before the one-time ticket is sent, and the credential goes straight into the store.
use super::*;
use crate::remote_routes::{self, PairedEndpoint};

const MAX_BODY_BYTES: u64 = 4096;
const MAX_ACCOUNT_ROUTES: usize = 4;
const MAX_DIRECT_ROUTES: usize = 6;
const IDENTITY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(6);
const REDEEM_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

/// `https` origins from the account, or an `http` loopback origin. Never any other plain HTTP.
fn route_origin(route: &str) -> Option<String> {
    let origin = endpoint(route).ok()?;
    validate_route_pin(&origin, None).ok()?;
    Some(origin)
}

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
    origins.sort_by_key(|route| remote_routes::route_rank(&route.endpoint));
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
        .map_err(|_| "This computer refused the pairing. Try again.")?;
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

/// Verifies the Host on the first reachable route, redeems the ticket there and saves the
/// machine. Another route that proves the same identity is learned as a tunnel alternative.
#[tauri::command]
pub async fn remote_pair_account(
    app: AppHandle,
    name: String,
    environment_id: String,
    routes: Vec<String>,
    ticket: String,
    claim_id: String,
    device_name: String,
) -> Result<Machine, String> {
    if routes.is_empty() || routes.len() > MAX_ACCOUNT_ROUTES {
        return Err("This computer has no published address".into());
    }
    let origins = routes
        .iter()
        .filter_map(|route| route_origin(route))
        .map(|endpoint| PairedEndpoint {
            endpoint,
            ca_pin: None,
        })
        .collect();
    let request = PairingRequest {
        name,
        environment_id,
        origins,
        ticket,
        claim_id,
        device_name,
        mode: ConnectMode::Existing,
    };
    crate::harness::run_blocking("remote_pair_account", move || pair(app, request)).await
}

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
        mode: ConnectMode::Direct(ca_pin),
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
    mode: ConnectMode,
}

fn pair(app: AppHandle, request: PairingRequest) -> Result<Machine, String> {
    let PairingRequest {
        name,
        environment_id,
        origins,
        ticket,
        claim_id,
        device_name,
        mode,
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
            mode.clone(),
            Some(key),
        )?;
        if let ConnectMode::Direct(ca_pin) = mode {
            learn_direct_routes(&app, &machine, &token, &origins, index, ca_pin.as_deref())?;
        } else {
            for other in origins.iter().skip(index + 1) {
                if remote_routes::verify_account_endpoint(
                    &other.endpoint,
                    &environment_id,
                    &token,
                    remote_routes::IDENTITY_BUDGET,
                )
                .is_ok()
                {
                    remote_routes::learn_account_endpoint(&environment_id, other.endpoint.clone());
                    break;
                }
            }
        }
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
    let alternatives = std::thread::scope(|scope| {
        let probes: Vec<_> = origins
            .iter()
            .enumerate()
            .filter(|(index, _)| *index != selected)
            .map(|(_, route)| {
                scope.spawn(move || {
                    remote_routes::verify_account_endpoint_with_pin(
                        &route.endpoint,
                        environment_id,
                        token,
                        remote_routes::IDENTITY_BUDGET,
                        route.ca_pin.as_deref(),
                    )
                    .is_ok()
                    .then(|| route.endpoint.clone())
                })
            })
            .collect();
        probes
            .into_iter()
            .filter_map(|probe| probe.join().ok().flatten())
            .collect()
    });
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
            && saved.tls_ca_pin.as_deref() == ca_pin
    }) {
        return Err("Connection changed during direct route discovery".into());
    }
    remote_routes::replace_paired_endpoints(environment_id, alternatives);
    remote_routes::note_account_route(environment_id, None);
    Ok(())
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
    fn routes_must_be_https_or_loopback() {
        assert!(route_origin("https://box.tailnet.ts.net").is_some());
        assert!(route_origin("http://127.0.0.1:8787").is_some());
        assert!(route_origin("http://192.168.1.4:8787").is_none());
        assert!(route_origin("http://box.example").is_none());
        assert!(route_origin("https://user:pw@box.example").is_none());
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
