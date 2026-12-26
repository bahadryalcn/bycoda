//! Backup ways to a machine over the internet: the tunnel addresses its Host has open now, named
//! in `environment.describe`. Each must prove the Host's identity before it is kept, so whoever
//! relays the answer cannot send this computer elsewhere.
use super::*;
use crate::remote_routes;
use std::time::{Duration, Instant};

const MAX_NAMED: usize = 4;
/// An address that did not prove itself, often because it does not resolve yet, is asked again.
const RETRY: Duration = Duration::from_secs(60);

static ASK_AT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// The addresses in a descriptor that are not known yet.
fn unknown_routes(descriptor: &Value, known: &[String]) -> Vec<String> {
    descriptor["publicRoutes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .take(MAX_NAMED)
        .filter_map(|route| {
            remote_routes::account_tunnel(route).or_else(|| remote_routes::tailscale_origin(route))
        })
        .filter(|route| !known.contains(route))
        .collect()
}

fn due(environment_id: &str) -> bool {
    let mut times = ASK_AT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let times = times.get_or_insert_with(HashMap::new);
    let now = Instant::now();
    if times.get(environment_id).is_some_and(|at| now < *at) {
        return false;
    }
    times.insert(environment_id.to_owned(), now + RETRY);
    true
}

/// After a successful `environment.describe`; never in the caller's way.
pub(super) fn learn(app: &AppHandle, machine: &StoredMachine, descriptor: &Value) {
    // A public tunnel admits only a credential bound to our key.
    if machine.local_host || machine.proof_seed.is_none() || machine.token.is_empty() {
        return;
    }
    let mut known = remote_routes::account_endpoints(&machine.environment_id);
    known.push(machine.endpoint.clone());
    let routes = unknown_routes(descriptor, &known);
    if routes.is_empty() || !due(&machine.environment_id) {
        return;
    }
    let (app, machine) = (app.clone(), machine.clone());
    std::thread::spawn(move || {
        for route in routes {
            if let Err(error) = learn_route(&app, &machine, route) {
                log::info!("remote connection: a public route was not learned: {error}");
            }
        }
    });
}

fn learn_route(app: &AppHandle, machine: &StoredMachine, route: String) -> Result<(), String> {
    let environment_id = &machine.environment_id;
    remote_routes::verify_account_endpoint_with_pin(
        &route,
        environment_id,
        &machine.token,
        remote_routes::IDENTITY_BUDGET,
        None,
    )
    .map_err(|_| "it did not prove its identity")?;
    let state = app.state::<RemoteConnections>();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    if !read(&store_path(app)?)?
        .iter()
        .any(|saved| same_request_route(machine, saved))
    {
        return Err("the connection changed meanwhile".into());
    }
    if remote_routes::account_tunnel(&route).is_some() {
        remote_routes::learn_account_endpoint(environment_id, route);
    } else {
        remote_routes::learn_tailscale_endpoint(environment_id, route);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_new_tunnel_addresses_of_known_services_are_asked() {
        let descriptor = json!({ "publicRoutes": [
            "https://box.tail.ts.net:8443",
            "https://a-b.trycloudflare.com",
            "https://known.trycloudflare.com",
            "http://box.tail.ts.net",
            "https://user@box.tail.ts.net",
        ]});
        let known = ["https://known.trycloudflare.com".to_owned()];
        assert_eq!(
            unknown_routes(&descriptor, &known),
            [
                "https://box.tail.ts.net:8443",
                "https://a-b.trycloudflare.com"
            ]
        );
        for refused in [
            json!({}),
            json!({ "publicRoutes": "https://box.tail.ts.net" }),
            json!({ "publicRoutes": [7, "https://evil.example", "https://box.tail.ts.net/rpc"] }),
        ] {
            assert!(unknown_routes(&refused, &[]).is_empty(), "{refused}");
        }
    }

    #[test]
    fn a_new_tailscale_address_replaces_the_old_one_and_nothing_else() {
        let id = "public-routes-learn";
        remote_routes::replace_paired_endpoints(
            id,
            vec![
                "https://192.168.1.10:3778".into(),
                "https://old.tail.ts.net".into(),
                "https://box.example".into(),
            ],
        );
        remote_routes::learn_account_endpoint(id, "https://a-b.trycloudflare.com".into());
        remote_routes::learn_tailscale_endpoint(id, "https://box.tail.ts.net".into());
        let mut known = remote_routes::account_endpoints(id);
        known.sort();
        assert_eq!(
            known,
            [
                "https://192.168.1.10:3778",
                "https://a-b.trycloudflare.com",
                "https://box.example",
                "https://box.tail.ts.net",
            ]
        );
    }
}
