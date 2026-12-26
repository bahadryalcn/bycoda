//! Asking a computer on this network or tailnet to connect. The renderer runs the protocol
//! (`src/features/connections/model/nearbyPairing.ts`); this only carries its small messages.
//! The Host's certificate is unknown for the first one, which holds nothing but a commitment and
//! this computer's name. Every later message is pinned to the certificate the code covers.
use super::*;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(6);
const MAX_REQUEST_BYTES: usize = 2048;
const MAX_REPLY_BYTES: u64 = 16 * 1024;

#[derive(Debug, Serialize)]
pub struct NearbyReply {
    status: u16,
    body: Value,
}

/// The URL of one message, or why it must not be sent.
fn message_url(route: &str, action: &str, ca_pin: Option<&str>) -> Result<String, String> {
    let origin = endpoint(route)?;
    if !origin.starts_with("https://") || !crate::remote_routes::route_uses_pin(&origin) {
        return Err("Only a private network address can be asked".into());
    }
    match (action, ca_pin) {
        ("start", None) => {}
        ("reveal" | "status" | "cancel", Some(pin)) => {
            pinned_tls::parse_ca_pin(pin)?;
        }
        _ => return Err("Invalid nearby request".into()),
    }
    Ok(format!("{origin}/desktop/nearby/{action}"))
}

fn call(
    route: &str,
    action: &str,
    body: &Value,
    ca_pin: Option<&str>,
) -> Result<NearbyReply, String> {
    let url = message_url(route, action, ca_pin)?;
    let body = body.to_string();
    if body.len() > MAX_REQUEST_BYTES {
        return Err("Nearby request is too large".into());
    }
    let agent = match ca_pin {
        Some(pin) => pinned_tls::ureq_agent(Some(pin), TIMEOUT)?,
        None => pinned_tls::first_contact_agent(TIMEOUT)?,
    };
    let response = match agent
        .post(&url)
        .set("Content-Type", "application/json")
        .send_string(&body)
    {
        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
        Err(ureq::Error::Transport(_)) => return Err("Could not reach this computer".into()),
    };
    let status = response.status();
    let body = serde_json::from_reader(response.into_reader().take(MAX_REPLY_BYTES))
        .unwrap_or(Value::Null);
    Ok(NearbyReply { status, body })
}

#[tauri::command]
pub async fn remote_nearby_call(
    route: String,
    action: String,
    body: Value,
    ca_pin: Option<String>,
) -> Result<NearbyReply, String> {
    crate::harness::run_blocking("remote_nearby_call", move || {
        call(&route, &action, &body, ca_pin.as_deref())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const PIN: &str = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

    #[test]
    fn only_the_first_message_goes_out_without_a_pin() {
        let route = "https://192.168.1.10:3778";
        assert_eq!(
            message_url(route, "start", None).unwrap(),
            "https://192.168.1.10:3778/desktop/nearby/start"
        );
        for action in ["reveal", "status", "cancel"] {
            assert!(message_url(route, action, None).is_err(), "{action}");
            assert!(message_url(route, action, Some("sha256/bad")).is_err());
            assert!(message_url(route, action, Some(PIN)).is_ok());
        }
        assert!(message_url(route, "../../rpc", Some(PIN)).is_err());
    }

    #[test]
    fn only_private_tls_addresses_are_asked() {
        assert!(message_url("https://100.64.0.5:3778", "start", None).is_ok());
        for route in [
            "https://8.8.8.8:3778",
            "https://studio.example",
            "http://127.0.0.1:3776",
            "http://192.168.1.10:3778",
        ] {
            assert!(message_url(route, "start", None).is_err(), "{route}");
        }
    }
}
