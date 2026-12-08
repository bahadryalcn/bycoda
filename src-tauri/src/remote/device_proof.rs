//! Device proof-of-possession (spec v1, `temp/local/ingress-authority/dpop-spec.md`): every
//! request made with a device credential carries a short-lived Ed25519 proof in the `DPoP`
//! header. Byte-compatible with `src/integrations/device-proof.ts`; the pinned vector is tested.
//!
//! The 32-byte seed of one credential lives in the saved machine record, sealed like its token
//! (`credential_store`). Signing finds the seed by token, so every transport that sends
//! `Authorization: Bearer <device token>` only asks `header_for`.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{Ed25519KeyPair, KeyPair},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;

pub(crate) const HEADER: &str = "DPoP";
pub(crate) const CAPABILITY: &str = "auth.deviceProof.v1";

pub(crate) type Seed = [u8; 32];

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(crate) fn generate_seed() -> Result<Seed, String> {
    let mut seed = [0u8; 32];
    SystemRandom::new()
        .fill(&mut seed)
        .map_err(|_| "A device key could not be generated")?;
    Ok(seed)
}

pub(crate) fn encode_seed(seed: &Seed) -> String {
    b64(seed)
}

pub(crate) fn decode_seed(text: &str) -> Option<Seed> {
    URL_SAFE_NO_PAD.decode(text).ok()?.try_into().ok()
}

fn key_pair(seed: &Seed) -> Result<Ed25519KeyPair, String> {
    Ed25519KeyPair::from_seed_unchecked(seed).map_err(|_| "Invalid device key".to_string())
}

/// The public key `x` of the JWK, base64url without padding.
pub(crate) fn public_x(seed: &Seed) -> Result<String, String> {
    Ok(b64(key_pair(seed)?.public_key().as_ref()))
}

/// The public JWK sent as `proofKey` when a credential is issued or bound.
pub(crate) fn public_jwk(seed: &Seed) -> Result<serde_json::Value, String> {
    Ok(json!({"kty": "OKP", "crv": "Ed25519", "x": public_x(seed)?}))
}

/// RFC 7638 thumbprint, as the Host stores it: SHA-256 of the members in the fixed order crv, kty, x.
pub(crate) fn thumbprint(x: &str) -> String {
    b64(&Sha256::digest(
        format!(r#"{{"crv":"Ed25519","kty":"OKP","x":"{x}"}}"#).as_bytes(),
    ))
}

/// Proof that this client holds the earlier credential's key, sent as `replaces` when it pairs
/// again with a Host it already holds a credential for (`signDeviceReplacement`). The Host
/// retires the earlier credential only once the new one is saved and in use.
pub(crate) fn sign_replacement(
    previous_seed: &Seed,
    claim_id: &str,
    new_x: &str,
    environment_id: &str,
) -> Result<serde_json::Value, String> {
    let pair = key_pair(previous_seed)?;
    let message = format!(
        "bycoda.device-replacement.v1\n{claim_id}\n{}\n{environment_id}",
        thumbprint(new_x)
    );
    Ok(json!({
        "proofKey": public_jwk(previous_seed)?,
        "signature": b64(pair.sign(message.as_bytes()).as_ref()),
    }))
}

fn text(value: &str) -> String {
    serde_json::Value::String(value.to_owned()).to_string()
}

/// `htu` is the path without query or fragment.
fn path_only(path: &str) -> &str {
    path.split(['?', '#']).next().unwrap_or(path)
}

/// `unsaved`: the client has not saved this credential yet, so the proof retires nothing the
/// credential replaces (`DeviceProofClaims.unsaved`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn sign_at(
    seed: &Seed,
    token: &str,
    method: &str,
    path: &str,
    environment_id: &str,
    jti: &str,
    iat: u64,
    unsaved: bool,
) -> Result<String, String> {
    let pair = key_pair(seed)?;
    let x = b64(pair.public_key().as_ref());
    let header = format!(
        r#"{{"typ":"dpop+jwt","alg":"EdDSA","jwk":{{"kty":"OKP","crv":"Ed25519","x":"{x}"}}}}"#
    );
    let payload = format!(
        r#"{{"jti":{},"htm":{},"htu":{},"iat":{iat},"ath":{},"eid":{}{}}}"#,
        text(jti),
        text(&method.to_ascii_uppercase()),
        text(path_only(path)),
        text(&b64(&Sha256::digest(token.as_bytes()))),
        text(environment_id),
        if unsaved { r#","unsaved":true"# } else { "" },
    );
    let signing_input = format!("{}.{}", b64(header.as_bytes()), b64(payload.as_bytes()));
    let signature = pair.sign(signing_input.as_bytes());
    Ok(format!("{signing_input}.{}", b64(signature.as_ref())))
}

/// A fresh proof for one request: random `jti`, current `iat`.
pub(crate) fn sign(
    seed: &Seed,
    token: &str,
    method: &str,
    path: &str,
    environment_id: &str,
    unsaved: bool,
) -> Result<String, String> {
    let mut jti = [0u8; 16];
    SystemRandom::new()
        .fill(&mut jti)
        .map_err(|_| "A device proof could not be generated")?;
    let iat = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "The system clock is before 1970")?
        .as_secs();
    sign_at(
        seed,
        token,
        method,
        path,
        environment_id,
        &b64(&jti),
        iat,
        unsaved,
    )
}

#[derive(Clone)]
struct Binding {
    seed: Seed,
    environment_id: String,
    /// Registered by `PendingProof`: the credential is not saved yet.
    unsaved: bool,
}

/// Seeds of the saved machines, rebuilt on every store read.
static SAVED: Mutex<Option<HashMap<String, Binding>>> = Mutex::new(None);
/// Seeds of a credential that is being paired or bound and is not saved yet.
static PENDING: Mutex<Option<HashMap<String, Binding>>> = Mutex::new(None);

fn lookup(token: &str) -> Option<Binding> {
    for registry in [&PENDING, &SAVED] {
        let guard = registry.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(found) = guard.as_ref().and_then(|map| map.get(token)) {
            return Some(found.clone());
        }
    }
    None
}

fn saved_bindings(
    entries: impl Iterator<Item = (String, String, Seed)>,
) -> HashMap<String, Binding> {
    entries
        .map(|(token, environment_id, seed)| {
            (
                token,
                Binding {
                    seed,
                    environment_id,
                    unsaved: false,
                },
            )
        })
        .collect()
}

/// Replaces the saved seeds: `(token, environment id, seed)` of every machine that has one.
pub(crate) fn replace_saved(entries: impl Iterator<Item = (String, String, Seed)>) {
    *SAVED.lock().unwrap_or_else(|e| e.into_inner()) = Some(saved_bindings(entries));
}

/// Signs requests of a credential before it is saved (pairing, upgrade); see `PendingProof`.
pub(crate) struct PendingProof {
    token: String,
}

impl PendingProof {
    pub(crate) fn new(token: &str, environment_id: &str, seed: Seed) -> Self {
        PENDING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(HashMap::new)
            .insert(
                token.to_owned(),
                Binding {
                    seed,
                    environment_id: environment_id.to_owned(),
                    unsaved: true,
                },
            );
        Self {
            token: token.to_owned(),
        }
    }
}

impl Drop for PendingProof {
    fn drop(&mut self) {
        if let Some(map) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            map.remove(&self.token);
        }
    }
}

/// The `DPoP` header value for a request made with `token`, or `None` when the credential has
/// no key (not paired with one yet, or a non-device bearer such as a capability). A credential
/// that is not saved yet signs `unsaved`, so its checks never retire the one it replaces.
pub(crate) fn header_for(token: &str, method: &str, path: &str) -> Option<String> {
    header(&lookup(token)?, token, method, path)
}

fn header(binding: &Binding, token: &str, method: &str, path: &str) -> Option<String> {
    sign(
        &binding.seed,
        token,
        method,
        path,
        &binding.environment_id,
        binding.unsaved,
    )
    .ok()
}

/// A Host that answered `X-Bycoda-Auth-Stage: proof` refused the device proof itself.
pub(crate) const STAGE_HEADER: &str = "X-Bycoda-Auth-Stage";

#[cfg(test)]
mod tests {
    use super::*;

    const SEED: Seed = {
        let mut seed = [0u8; 32];
        let mut index = 0;
        while index < 32 {
            seed[index] = index as u8;
            index += 1;
        }
        seed
    };
    const X: &str = "A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg";
    const TOKEN: &str = "gIGCg4SFhoeIiYqLjI2Oj5CRkpOUlZaXmJmam5ydnp8";
    const PROOF: &str = "eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVkRFNBIiwiandrIjp7Imt0eSI6Ik9LUCIsImNydiI6IkVkMjU1MTkiLCJ4IjoiQTZFSHZfUE9FTDRkY04wWTUwdkFtV2ZrMWpDYnBRMWZIZHlHWkJKVk1iZyJ9fQ.eyJqdGkiOiJBQUVDQXdRRkJnY0lDUW9MREEwT0R3IiwiaHRtIjoiUE9TVCIsImh0dSI6Ii9ycGMiLCJpYXQiOjE3OTAwMDAwMDAsImF0aCI6InJONHpKMjhBRzczUGJzSjJuUjhsSFdIMGVJcU51S1NWckc0QndIYVJIR0UiLCJlaWQiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDEifQ.MFIkUC7G-TknFRRokVtOYcsWXHjsyrjtskB9-UgEvq4SEV2zoVtxYIIwfr-PECPOfAXx-sikHf1dA-qjL076Aw";

    #[test]
    fn reproduces_the_pinned_vector_exactly() {
        assert_eq!(public_x(&SEED).unwrap(), X);
        assert_eq!(thumbprint(X), "1IG2tMH7J2wbJZnOf8LJzQitKf7LMvoAElsuDMVM54Y");
        let proof = sign_at(
            &SEED,
            TOKEN,
            "post",
            "/rpc?ignored=1",
            "00000000-0000-4000-8000-000000000001",
            "AAECAwQFBgcICQoLDA0ODw",
            1_790_000_000,
            false,
        )
        .unwrap();
        assert_eq!(proof, PROOF);
    }

    #[test]
    fn seeds_round_trip_and_reject_other_lengths() {
        let seed = generate_seed().unwrap();
        assert_eq!(decode_seed(&encode_seed(&seed)), Some(seed));
        assert_eq!(decode_seed("AAAA"), None);
        assert_eq!(public_jwk(&SEED).unwrap()["x"], X);
    }

    #[test]
    fn signs_only_for_registered_credentials_and_pending_ones_leave() {
        let token = "registered-token-for-the-proof-test";
        assert!(header_for(token, "POST", "/rpc").is_none());
        {
            let _pending = PendingProof::new(token, "env-1", SEED);
            let proof = header_for(token, "GET", "/ws").unwrap();
            assert_eq!(proof.split('.').count(), 3);
        }
        assert!(header_for(token, "POST", "/rpc").is_none());
    }

    fn payload_text(proof: &str) -> String {
        let segment = proof.split('.').nth(1).unwrap();
        String::from_utf8(URL_SAFE_NO_PAD.decode(segment).unwrap()).unwrap()
    }

    fn payload(proof: &str) -> serde_json::Value {
        serde_json::from_str(&payload_text(proof)).unwrap()
    }

    #[test]
    fn pending_credentials_sign_unsaved_and_saved_ones_do_not() {
        let pending = "pending-token-for-the-unsaved-test";
        {
            let _pending = PendingProof::new(pending, "env-1", SEED);
            let proof = header_for(pending, "POST", "/rpc").unwrap();
            assert_eq!(payload(&proof)["unsaved"], true);
            // Appended last, so the claim order matches `signDeviceProof`.
            assert!(payload_text(&proof).ends_with(r#","unsaved":true}"#));
        }
        // The saved registry is shared with every test that reads a store, so check its
        // bindings without installing them.
        let saved = "saved-token-for-the-unsaved-test";
        let bindings = saved_bindings(std::iter::once((
            saved.to_owned(),
            "env-1".to_owned(),
            SEED,
        )));
        let claims = payload(&header(&bindings[saved], saved, "POST", "/rpc").unwrap());
        assert!(claims.get("unsaved").is_none());
        assert_eq!(claims["eid"], "env-1");
    }

    #[test]
    fn replacement_proof_signs_the_shared_wire_message() {
        use ring::signature::{UnparsedPublicKey, ED25519};
        let new_x = public_x(&[9u8; 32]).unwrap();
        let proof = sign_replacement(&SEED, "claim-1", &new_x, "env-1").unwrap();
        assert_eq!(
            proof["proofKey"],
            json!({"kty": "OKP", "crv": "Ed25519", "x": X})
        );
        let signature = URL_SAFE_NO_PAD
            .decode(proof["signature"].as_str().unwrap())
            .unwrap();
        assert_eq!(signature.len(), 64);
        let message = format!(
            "bycoda.device-replacement.v1\nclaim-1\n{}\nenv-1",
            thumbprint(&new_x)
        );
        let public = UnparsedPublicKey::new(&ED25519, URL_SAFE_NO_PAD.decode(X).unwrap());
        assert!(public.verify(message.as_bytes(), &signature).is_ok());
        // Byte-identical to `signDeviceReplacement` for the same seed, claim, key and Host.
        assert_eq!(
            proof["signature"],
            "F3CY9oiU83JnQeeLCXUnhYbmsE3eZE1oretIhGIld3NXHrvWXrJtf52fv6fVAd2mjK1d-uApwocPxNaHFirsCg"
        );
        // Bound to the claim, the new key and the Host.
        assert!(public
            .verify(b"bycoda.device-replacement.v1\nclaim-2", &signature)
            .is_err());
        let other_claim = message.replace("claim-1", "claim-2");
        assert!(public.verify(other_claim.as_bytes(), &signature).is_err());
    }
}
