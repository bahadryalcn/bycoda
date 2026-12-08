use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;

const PREFIX: &str = "sealed:v1:";
const ERROR: &str = "The system credential store could not protect the saved connections.";

/// The record fields that hold a secret: the device token and the seed of its proof key.
const SECRET_FIELDS: [&str; 2] = ["token", "proofSeed"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum OpenStatus {
    Opened,
    MissingKey,
}

enum KeyLookup {
    Key(Box<aead::LessSafeKey>),
    Missing,
}

fn secret<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    if record["kind"] == "ssh" {
        return None;
    }
    record[field].as_str().filter(|value| !value.is_empty())
}

pub(super) fn has_legacy_tokens(records: &[Value]) -> bool {
    records.iter().any(|record| {
        SECRET_FIELDS
            .iter()
            .any(|field| secret(record, field).is_some_and(|value| !value.starts_with(PREFIX)))
    })
}

fn decode_keyring_entry(result: Result<String, keyring::Error>) -> Result<KeyLookup, String> {
    match result {
        Ok(value) => {
            let bytes = URL_SAFE_NO_PAD.decode(value).map_err(|_| ERROR)?;
            make_key(&bytes).map(|key| KeyLookup::Key(Box::new(key)))
        }
        Err(keyring::Error::NoEntry) => Ok(KeyLookup::Missing),
        Err(_) => Err(ERROR.into()),
    }
}

#[cfg(not(test))]
fn entry(path: &Path) -> Result<keyring::Entry, String> {
    let scope = URL_SAFE_NO_PAD.encode(Sha256::digest(path.as_os_str().as_encoded_bytes()));
    keyring::Entry::new("codes.bycoda.remote-connections", &scope).map_err(|_| ERROR.into())
}

#[cfg(not(test))]
fn load_key(path: &Path) -> Result<KeyLookup, String> {
    if let Some(bytes) = crate::package_smoke::connection_key() {
        return make_key(&bytes).map(|key| KeyLookup::Key(Box::new(key)));
    }
    decode_keyring_entry(entry(path)?.get_password())
}

#[cfg(not(test))]
fn create_key(path: &Path) -> Result<aead::LessSafeKey, String> {
    if let Some(bytes) = crate::package_smoke::connection_key() {
        return make_key(&bytes);
    }
    let mut bytes = vec![0; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| ERROR)?;
    let key = make_key(&bytes)?;
    entry(path)?
        .set_password(&URL_SAFE_NO_PAD.encode(&bytes))
        .map_err(|_| ERROR)?;
    Ok(key)
}

#[cfg(test)]
#[derive(Clone)]
pub(super) enum TestKeyState {
    Missing,
    Unavailable,
    Present(Vec<u8>),
}

#[cfg(test)]
static TEST_KEYS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<std::path::PathBuf, TestKeyState>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

#[cfg(test)]
pub(super) fn set_test_key_state(path: &Path, state: Option<TestKeyState>) {
    let mut map = TEST_KEYS.lock().unwrap_or_else(|e| e.into_inner());
    match state {
        Some(state) => {
            map.insert(path.to_path_buf(), state);
        }
        None => {
            map.remove(path);
        }
    }
}

#[cfg(test)]
fn load_key(path: &Path) -> Result<KeyLookup, String> {
    let state = TEST_KEYS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(path)
        .cloned();
    match state {
        Some(TestKeyState::Missing) => Ok(KeyLookup::Missing),
        Some(TestKeyState::Unavailable) => Err(ERROR.into()),
        Some(TestKeyState::Present(bytes)) => {
            make_key(&bytes).map(|key| KeyLookup::Key(Box::new(key)))
        }
        None => make_key(&Sha256::digest(path.as_os_str().as_encoded_bytes()))
            .map(|key| KeyLookup::Key(Box::new(key))),
    }
}

#[cfg(test)]
fn create_key(path: &Path) -> Result<aead::LessSafeKey, String> {
    let mut map = TEST_KEYS.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(map.get(path), Some(TestKeyState::Unavailable)) {
        return Err(ERROR.into());
    }
    let mut bytes = vec![0; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| ERROR)?;
    let key = make_key(&bytes)?;
    map.insert(path.to_path_buf(), TestKeyState::Present(bytes));
    Ok(key)
}

fn make_key(bytes: &[u8]) -> Result<aead::LessSafeKey, String> {
    aead::UnboundKey::new(&aead::AES_256_GCM, bytes)
        .map(aead::LessSafeKey::new)
        .map_err(|_| ERROR.into())
}

/// Drops undecryptable sealed secrets while keeping machine identity, metadata and SSH records
/// intact so the user can remove or re-pair affected machines.
fn clear_sealed_secrets(records: &mut [Value]) {
    for record in records {
        if record["kind"] == "ssh" {
            continue;
        }
        let mut cleared_token = false;
        for field in SECRET_FIELDS {
            if secret(record, field).is_some_and(|value| value.starts_with(PREFIX)) {
                if field == "token" {
                    record[field] = Value::String(String::new());
                    cleared_token = true;
                } else if let Some(object) = record.as_object_mut() {
                    object.remove(field);
                }
            }
        }
        if cleared_token {
            if let Some(object) = record.as_object_mut() {
                object.remove("proofSeed");
            }
        }
    }
}

/// Keep the original context for unpinned records. Bind pinned credentials to
/// their CA pin, and give each sealed field its own context.
fn binding(record: &Value, field: &str) -> Result<Vec<u8>, String> {
    let mut fields = vec![&record["id"], &record["endpoint"], &record["environmentId"]];
    let name = Value::String(field.to_owned());
    if field != "token" {
        fields.push(&name);
    }
    if !record["tlsCaPin"].is_null() {
        fields.push(&record["tlsCaPin"]);
    }
    serde_json::to_vec(&fields).map_err(|_| ERROR.into())
}

pub(super) fn seal(path: &Path, records: &mut [Value]) -> Result<(), String> {
    if !has_legacy_tokens(records) {
        return Ok(());
    }
    let (key, created) = match load_key(path)? {
        KeyLookup::Key(key) => (key, false),
        KeyLookup::Missing => (Box::new(create_key(path)?), true),
    };
    if created {
        // Any remaining sealed fields belonged to the missing key and can never open under the
        // new one.
        clear_sealed_secrets(records);
    }
    for record in records {
        for field in SECRET_FIELDS {
            let Some(value) = secret(record, field).filter(|value| !value.starts_with(PREFIX))
            else {
                continue;
            };
            let binding = binding(record, field)?;
            let mut nonce = [0; aead::NONCE_LEN];
            SystemRandom::new().fill(&mut nonce).map_err(|_| ERROR)?;
            let mut encrypted = value.as_bytes().to_vec();
            key.seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(&binding),
                &mut encrypted,
            )
            .map_err(|_| ERROR)?;
            let mut payload = nonce.to_vec();
            payload.extend(encrypted);
            record[field] = Value::String(format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(payload)));
        }
    }
    Ok(())
}

pub(super) fn open(path: &Path, records: &mut [Value]) -> Result<OpenStatus, String> {
    if !has_sealed_tokens(records) {
        return Ok(OpenStatus::Opened);
    }
    let key = match load_key(path)? {
        KeyLookup::Key(key) => key,
        KeyLookup::Missing => {
            clear_sealed_secrets(records);
            return Ok(OpenStatus::MissingKey);
        }
    };
    for record in records {
        for field in SECRET_FIELDS {
            let Some(encoded) = secret(record, field).and_then(|value| value.strip_prefix(PREFIX))
            else {
                continue;
            };
            let mut payload = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| ERROR)?;
            let (nonce, encrypted) = payload.split_at_mut_checked(aead::NONCE_LEN).ok_or(ERROR)?;
            let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| ERROR)?;
            let binding = binding(record, field)?;
            let plain = key
                .open_in_place(nonce, aead::Aad::from(&binding), encrypted)
                .map_err(|_| ERROR)?;
            record[field] =
                Value::String(std::str::from_utf8(plain).map_err(|_| ERROR)?.to_owned());
        }
    }
    Ok(OpenStatus::Opened)
}

pub(super) fn has_sealed_tokens(records: &[Value]) -> bool {
    records.iter().any(|record| {
        SECRET_FIELDS
            .iter()
            .any(|field| secret(record, field).is_some_and(|value| value.starts_with(PREFIX)))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn seals_legacy_tokens_and_preserves_ssh_only_records() {
        let path = Path::new("machines.json");
        let original = [
            json!({"id": "host", "endpoint": "https://host.test", "environmentId": "env", "token": "private-key", "proofSeed": "private-seed"}),
            json!({"id": "ssh", "kind": "ssh"}),
        ];
        let mut protected = original.clone();
        assert!(has_legacy_tokens(&protected));
        seal(path, &mut protected).unwrap();
        assert!(!has_legacy_tokens(&protected));
        assert!(has_sealed_tokens(&protected));
        assert!(!protected[0].to_string().contains("private-key"));
        assert!(!protected[0].to_string().contains("private-seed"));
        // A sealed seed cannot be moved into the token field.
        let mut swapped = protected.clone();
        swapped[0]["token"] = swapped[0]["proofSeed"].clone();
        assert!(open(path, &mut swapped).is_err());
        assert_eq!(protected[1], original[1]);
        let mut relocated = protected.clone();
        relocated[0]["id"] = json!("another-host");
        assert!(open(path, &mut relocated).is_err());
        let mut redirected = protected.clone();
        redirected[0]["endpoint"] = json!("https://another-host.test");
        assert!(open(path, &mut redirected).is_err());
        assert_eq!(open(path, &mut protected).unwrap(), OpenStatus::Opened);
        assert_eq!(protected, original);
    }

    #[test]
    fn a_pinned_credential_cannot_be_opened_after_pin_replacement_or_removal() {
        let path = Path::new("pinned-machine.json");
        let original = [json!({
            "id": "host", "endpoint": "https://host.test", "environmentId": "env",
            "token": "private-key", "proofSeed": "private-seed",
            "tlsCaPin": "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        })];
        let mut protected = original.clone();
        seal(path, &mut protected).unwrap();
        let mut replaced = protected.clone();
        replaced[0]["tlsCaPin"] = json!("sha256/AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
        assert!(open(path, &mut replaced).is_err());
        let mut removed = protected.clone();
        removed[0].as_object_mut().unwrap().remove("tlsCaPin");
        assert!(open(path, &mut removed).is_err());
        assert_eq!(open(path, &mut protected).unwrap(), OpenStatus::Opened);
        assert_eq!(protected, original);
    }

    #[test]
    fn keyring_entry_classification_separates_no_entry_from_store_errors() {
        let valid_key = URL_SAFE_NO_PAD.encode([7u8; 32]);
        assert!(matches!(
            decode_keyring_entry(Ok(valid_key)),
            Ok(KeyLookup::Key(_))
        ));
        assert!(matches!(
            decode_keyring_entry(Err(keyring::Error::NoEntry)),
            Ok(KeyLookup::Missing)
        ));
        assert_eq!(
            decode_keyring_entry(Err(keyring::Error::PlatformFailure("locked".into())))
                .err()
                .as_deref(),
            Some(ERROR)
        );
        assert_eq!(
            decode_keyring_entry(Err(keyring::Error::NoStorageAccess("locked".into())))
                .err()
                .as_deref(),
            Some(ERROR)
        );
        assert_eq!(
            decode_keyring_entry(Ok("not-valid-base64!!!".into()))
                .err()
                .as_deref(),
            Some(ERROR)
        );
        assert_eq!(
            decode_keyring_entry(Ok(URL_SAFE_NO_PAD.encode([1u8; 16])))
                .err()
                .as_deref(),
            Some(ERROR)
        );
    }

    #[test]
    fn missing_key_clears_only_sealed_secrets_while_unavailable_and_wrong_key_fail_closed() {
        let path = Path::new("missing-key-unit.json");
        let old_key = vec![0x11; 32];
        let wrong_key = vec![0x22; 32];
        set_test_key_state(path, Some(TestKeyState::Present(old_key.clone())));
        let mut sealed = [
            json!({
                "id": "host",
                "name": "Build Box",
                "endpoint": "https://host.test",
                "environmentId": "env",
                "token": "private-key",
                "proofSeed": "private-seed",
                "metadata": {"group": "Work"}
            }),
            json!({"id": "ssh", "kind": "ssh", "name": "Standalone"}),
        ];
        seal(path, &mut sealed).unwrap();

        // Unavailable credential store fails closed and leaves records untouched.
        set_test_key_state(path, Some(TestKeyState::Unavailable));
        let mut locked = sealed.clone();
        assert_eq!(open(path, &mut locked).unwrap_err(), ERROR);
        assert_eq!(locked, sealed);

        // Wrong existing key fails decryption instead of dropping secrets.
        set_test_key_state(path, Some(TestKeyState::Present(wrong_key)));
        let mut wrong = sealed.clone();
        assert_eq!(open(path, &mut wrong).unwrap_err(), ERROR);

        // Permanently missing key drops only sealed secrets and keeps identity, metadata and SSH records.
        set_test_key_state(path, Some(TestKeyState::Missing));
        let mut recovered = sealed.clone();
        assert_eq!(open(path, &mut recovered).unwrap(), OpenStatus::MissingKey);
        assert_eq!(recovered[0]["id"], "host");
        assert_eq!(recovered[0]["name"], "Build Box");
        assert_eq!(recovered[0]["endpoint"], "https://host.test");
        assert_eq!(recovered[0]["environmentId"], "env");
        assert_eq!(recovered[0]["metadata"]["group"], "Work");
        assert_eq!(recovered[0]["token"], "");
        assert!(recovered[0].get("proofSeed").is_none());
        assert_eq!(recovered[1], sealed[1]);

        // Restoring the original key opens the original sealed records intact.
        set_test_key_state(path, Some(TestKeyState::Present(old_key)));
        let mut restored = sealed.clone();
        assert_eq!(open(path, &mut restored).unwrap(), OpenStatus::Opened);
        assert_eq!(restored[0]["token"], "private-key");
        assert_eq!(restored[0]["proofSeed"], "private-seed");

        set_test_key_state(path, None);
    }

    #[test]
    fn sealing_with_missing_key_creates_fresh_key_and_drops_dead_sealed_fields() {
        let path = Path::new("missing-key-reseal-unit.json");
        set_test_key_state(path, Some(TestKeyState::Present(vec![0x33; 32])));
        let mut records = [
            json!({
                "id": "old-host",
                "endpoint": "https://old.test",
                "environmentId": "env-old",
                "token": "old-secret",
                "proofSeed": "old-seed"
            }),
            json!({
                "id": "new-host",
                "endpoint": "https://new.test",
                "environmentId": "env-new",
                "token": "new-secret"
            }),
        ];
        seal(path, &mut records[..1]).unwrap();

        set_test_key_state(path, Some(TestKeyState::Missing));
        seal(path, &mut records).unwrap();
        assert_eq!(records[0]["token"], "");
        assert!(records[0].get("proofSeed").is_none());
        assert!(has_sealed_tokens(&records[1..]));
        assert!(!has_legacy_tokens(&records));

        assert_eq!(open(path, &mut records).unwrap(), OpenStatus::Opened);
        assert_eq!(records[0]["token"], "");
        assert_eq!(records[1]["token"], "new-secret");

        set_test_key_state(path, None);
    }
}
