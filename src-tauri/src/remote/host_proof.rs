//! Credential-free route authentication. Public environment IDs grant no trust.
use super::*;
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};

fn message(kind: &str, side: &str, nonce: &str, environment_id: &str, origin: &str) -> String {
    format!("bycoda-host-proof-v1\n{kind}\n{side}\n{nonce}\n{environment_id}\n{origin}")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Why a route did not prove itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Unproven {
    /// Another Host answered, or one that does not hold this secret: only the owner
    /// can fix that.
    Identity(String),
    /// No usable answer: silence, a refusal for now, or something that is no Host
    /// (a captive portal). It says nothing about who is there.
    Unavailable(String),
}

impl From<String> for Unproven {
    fn from(reason: String) -> Self {
        Self::Unavailable(reason)
    }
}

impl From<&str> for Unproven {
    fn from(reason: &str) -> Self {
        Self::Unavailable(reason.to_owned())
    }
}

impl From<Unproven> for String {
    fn from(unproven: Unproven) -> Self {
        match unproven {
            Unproven::Identity(reason) | Unproven::Unavailable(reason) => reason,
        }
    }
}

/// What the Host answers when it knows no such secret (`mobile-pairing.ts`). Its
/// other refusals (rate limit, stopping, an address it does not list) are not about it.
const SECRET_UNKNOWN: &str = "Host proof refused.";

fn refused(error: ureq::Error) -> Unproven {
    let unknown = match error {
        ureq::Error::Status(403, response) => {
            serde_json::from_reader::<_, Value>(response.into_reader().take(4096))
                .is_ok_and(|reply| reply["error"] == SECRET_UNKNOWN)
        }
        _ => false,
    };
    if unknown {
        Unproven::Identity("Host possession proof was refused".into())
    } else {
        "Host possession proof could not be verified".into()
    }
}

/// A request tag identifies the secret without sending its SHA-256 hash (the
/// proof key). Separate response tags cannot be forged by echoing the request.
pub(crate) fn verify(
    origin: &str,
    environment_id: &str,
    secret: &str,
    kind: &str,
    timeout: std::time::Duration,
) -> Result<(), Unproven> {
    verify_with_pin(origin, environment_id, secret, kind, timeout, None)
}

pub(crate) fn verify_with_pin(
    origin: &str,
    environment_id: &str,
    secret: &str,
    kind: &str,
    timeout: std::time::Duration,
    ca_pin: Option<&str>,
) -> Result<(), Unproven> {
    validate_route_pin(&endpoint(origin)?, ca_pin)?;
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "Host proof nonce unavailable")?;
    let nonce = hex(&bytes);
    let digest = hex(&Sha256::digest(secret.as_bytes()));
    let key = hmac::Key::new(hmac::HMAC_SHA256, digest.as_bytes());
    let proof = hex(hmac::sign(
        &key,
        message(kind, "request", &nonce, environment_id, origin).as_bytes(),
    )
    .as_ref());
    let response = rpc_agent_for(ca_pin)?
        .post(&format!("{origin}/.well-known/bycoda-host/proof"))
        .timeout(timeout)
        .set("Content-Type", "application/json")
        .send_string(&json!({"kind": kind, "nonce": nonce, "environmentId": environment_id, "origin": origin, "proof": proof}).to_string())
        .map_err(refused)?;
    let reply: Value = serde_json::from_reader(response.into_reader().take(4096))
        .map_err(|_| "Invalid Host possession proof")?;
    let supplied = reply["result"]["proof"]
        .as_str()
        .ok_or("Missing Host possession proof")?;
    if supplied.len() != 64 || !supplied.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Invalid Host possession proof".into());
    }
    let tag: Vec<u8> = (0..64)
        .step_by(2)
        .map(|index| u8::from_str_radix(&supplied[index..index + 2], 16).unwrap())
        .collect();
    hmac::verify(
        &key,
        message(kind, "response", &nonce, environment_id, origin).as_bytes(),
        &tag,
    )
    .map_err(|_| Unproven::Identity("Host possession proof did not match".into()))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// How a `FakeHost` answers.
    #[derive(Clone, Copy, Debug, PartialEq)]
    pub(crate) enum Answer {
        Genuine,
        /// The descriptor names another Host.
        OtherHost,
        /// The right name, but a proof made with another secret.
        WrongProof,
        /// It does not know the credential.
        UnknownSecret,
        RateLimited,
        /// A captive portal: every address answers, none is a Host.
        Portal,
    }

    /// Answers the descriptor and the possession proof until the test process ends.
    pub(crate) struct FakeHost {
        pub(crate) origin: String,
        /// Descriptor requests so far: one for each proof that was started.
        pub(crate) asked: Arc<AtomicUsize>,
    }

    /// `before` runs before each descriptor is answered.
    pub(crate) fn fake_host(
        environment_id: &'static str,
        secret: &'static str,
        answer: Answer,
        before: impl Fn(&str) + Send + Sync + 'static,
    ) -> FakeHost {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(AtomicUsize::new(0));
        let (count, own, before) = (asked.clone(), origin.clone(), Arc::new(before));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (count, own, before) = (count.clone(), own.clone(), before.clone());
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let (head, body) = read_request(&mut stream);
                    let (status, reply) = if head.starts_with("GET") {
                        count.fetch_add(1, Ordering::SeqCst);
                        before(&own);
                        describe(environment_id, answer)
                    } else {
                        prove(environment_id, secret, answer, &body)
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                        reply.len()
                    );
                });
            }
        });
        FakeHost { origin, asked }
    }

    fn describe(environment_id: &str, answer: Answer) -> (&'static str, String) {
        let reply = match answer {
            Answer::Portal => "<html>Sign in to this network</html>".into(),
            Answer::OtherHost => json!({"environmentId": "another-host"}).to_string(),
            _ => json!({ "environmentId": environment_id }).to_string(),
        };
        ("200 OK", reply)
    }

    fn prove(
        environment_id: &str,
        secret: &str,
        answer: Answer,
        body: &str,
    ) -> (&'static str, String) {
        let error = |reason: &str| json!({ "error": reason }).to_string();
        match answer {
            Answer::UnknownSecret => ("403 Forbidden", error("Host proof refused.")),
            Answer::RateLimited => ("429 Too Many Requests", error("Too many attempts.")),
            _ => {
                let secret = if answer == Answer::WrongProof {
                    "another-secret"
                } else {
                    secret
                };
                let input: Value = serde_json::from_str(body).unwrap();
                let digest = hex(&Sha256::digest(secret.as_bytes()));
                let key = hmac::Key::new(hmac::HMAC_SHA256, digest.as_bytes());
                let text = |name: &str| input[name].as_str().unwrap().to_owned();
                let signed = message(
                    &text("kind"),
                    "response",
                    &text("nonce"),
                    environment_id,
                    &text("origin"),
                );
                let proof = hex(hmac::sign(&key, signed.as_bytes()).as_ref());
                ("200 OK", json!({"result": {"proof": proof}}).to_string())
            }
        }
    }

    fn read_request(stream: &mut std::net::TcpStream) -> (String, String) {
        let mut head = Vec::new();
        let mut byte = [0];
        while !head.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).unwrap();
            head.push(byte[0]);
        }
        let head = String::from_utf8(head).unwrap();
        let length = head
            .to_ascii_lowercase()
            .lines()
            .find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok())
            .unwrap_or(0);
        let mut body = vec![0; length];
        stream.read_exact(&mut body).unwrap();
        (head, String::from_utf8(body).unwrap())
    }

    #[test]
    fn node_and_native_share_the_same_protocol_vector() {
        let digest = hex(&Sha256::digest(b"fixture-secret"));
        let key = hmac::Key::new(hmac::HMAC_SHA256, digest.as_bytes());
        assert_eq!(
            hex(hmac::sign(
                &key,
                message(
                    "device",
                    "response",
                    &"0".repeat(64),
                    "env",
                    "https://host.test"
                )
                .as_bytes()
            )
            .as_ref()),
            "ada6ab4aafb0487bb059cbcbbe3a23c89a948c1e70ca979ccdb84ff60d38b823"
        );
    }

    /// HTTP fixture speaks the Host proof protocol and records every byte sent.
    #[test]
    fn fake_host_gets_no_secret_and_real_possession_passes_for_both_kinds() {
        for kind in ["pairing", "device"] {
            for genuine in [false, true] {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let origin = format!("http://{}", listener.local_addr().unwrap());
                let server = std::thread::spawn(move || {
                    let (mut stream, _) = listener.accept().unwrap();
                    stream
                        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                        .unwrap();
                    let mut bytes = Vec::new();
                    let mut byte = [0];
                    while !bytes.ends_with(b"\r\n\r\n") {
                        stream.read_exact(&mut byte).unwrap();
                        bytes.push(byte[0]);
                    }
                    let headers = String::from_utf8(bytes).unwrap();
                    assert!(!headers.to_ascii_lowercase().contains("authorization"));
                    let length: usize = headers
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|value| value.trim().parse().unwrap())
                        })
                        .unwrap();
                    let mut body = vec![0; length];
                    stream.read_exact(&mut body).unwrap();
                    let text = String::from_utf8(body).unwrap();
                    assert!(!text.contains("ticket-or-bearer-secret"));
                    let digest = hex(&Sha256::digest(b"ticket-or-bearer-secret"));
                    assert!(!text.contains(&digest));
                    let input: Value = serde_json::from_str(&text).unwrap();
                    assert_eq!(input["environmentId"], "expected-environment");
                    let tag = if genuine {
                        let key = hmac::Key::new(hmac::HMAC_SHA256, digest.as_bytes());
                        hex(hmac::sign(
                            &key,
                            message(
                                kind,
                                "response",
                                input["nonce"].as_str().unwrap(),
                                "expected-environment",
                                input["origin"].as_str().unwrap(),
                            )
                            .as_bytes(),
                        )
                        .as_ref())
                    } else {
                        // Correct public identity and an echoed request still prove nothing.
                        input["proof"].as_str().unwrap().to_string()
                    };
                    let body =
                        json!({"environmentId":"expected-environment", "result":{"proof":tag}})
                            .to_string();
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .unwrap();
                });
                assert_eq!(
                    verify(
                        &origin,
                        "expected-environment",
                        "ticket-or-bearer-secret",
                        kind,
                        std::time::Duration::from_secs(6)
                    )
                    .is_ok(),
                    genuine
                );
                server.join().unwrap();
            }
        }
    }
}
