//! Bounded authenticated HTTP transfer after a WS result reference. Never sends RPC.
use super::{permits::Lease, schema::Contracts, NativeRoute};
use crate::remote::pooled_agent::PooledAgent;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Condvar, Mutex, PoisonError,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use url::Url;

/// Attempts per chunk (first try plus retries), each at the last confirmed offset.
const CHUNK_ATTEMPTS: usize = 3;
const CHUNK_RETRY_DELAYS: [Duration; CHUNK_ATTEMPTS - 1] =
    [Duration::from_millis(100), Duration::from_millis(300)];

/// Only `Transient` failures are retried; `Fatal` keeps the reply failing immediately.
enum ChunkFailure {
    Transient,
    Fatal(&'static str),
}

pub(super) fn millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

/// Process-wide bulk results holding a download budget. A result over the limit waits
/// for a slot until its own deadline instead of failing at once, whichever connection
/// (local Host, another machine) or path (RPC result, stream payload) holds the others.
pub(super) struct Slots {
    used: Mutex<usize>,
    freed: Condvar,
    limit: usize,
}
impl Slots {
    pub(super) const fn new(limit: usize) -> Self {
        Self {
            used: Mutex::new(0),
            freed: Condvar::new(),
            limit,
        }
    }
    /// Takes a slot, waiting until `deadline`. Re-checks `stopped` at least every 100 ms.
    pub(super) fn acquire(
        &self,
        deadline: Instant,
        stopped: impl Fn() -> bool,
    ) -> Result<(), &'static str> {
        let mut used = self.used.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if stopped() {
                return Err("cancelled");
            }
            if *used < self.limit {
                *used += 1;
                return Ok(());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err("overload");
            }
            used = self
                .freed
                .wait_timeout(used, (deadline - now).min(Duration::from_millis(100)))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
    pub(super) fn release(&self) {
        let mut used = self.used.lock().unwrap_or_else(PoisonError::into_inner);
        *used = used.saturating_sub(1);
        self.freed.notify_one();
    }
    #[cfg(test)]
    fn used(&self) -> usize {
        *self.used.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

static DOWNLOADS: Slots = Slots::new(2);
static DOWNLOAD_BYTES: AtomicUsize = AtomicUsize::new(0);
#[cfg(test)]
pub(super) fn in_flight() -> (usize, usize) {
    (DOWNLOADS.used(), DOWNLOAD_BYTES.load(Ordering::Acquire))
}
struct DownloadPermit {
    bytes: usize,
}
impl Drop for DownloadPermit {
    fn drop(&mut self) {
        DOWNLOAD_BYTES.fetch_sub(self.bytes, Ordering::AcqRel);
        DOWNLOADS.release();
    }
}

pub(super) struct Resolved {
    value: Value,
    held: std::sync::Arc<Held>,
}
pub(super) struct Held {
    _budget: DownloadPermit,
    /// The per-connection download slot stays occupied for as long as the result
    /// holds the process-wide budget, so a waiting download never races it.
    _slot: Option<tokio::sync::OwnedSemaphorePermit>,
    disclosure: Lease,
}
impl std::fmt::Debug for Held {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("NativeBulkDisclosure")
    }
}
impl Held {
    pub(super) fn commit_grant(&self) -> std::sync::Arc<super::permits::Grant> {
        self.disclosure.grant()
    }
    pub fn check(&self) -> Result<(), &'static str> {
        self.disclosure.disclose(())
    }
}
impl Resolved {
    pub fn disclose(self) -> Result<Value, &'static str> {
        self.held.check()?;
        Ok(self.value)
    }
    pub fn parts(self) -> Result<(Value, std::sync::Arc<Held>), &'static str> {
        self.held.check()?;
        Ok((self.value, self.held))
    }
}

pub(super) fn reference<'a>(
    contracts: &Contracts,
    result: &'a Value,
) -> Result<Option<&'a Value>, ()> {
    if result.get("$bulk").is_none() {
        return Ok(None);
    }
    let Some(validator) = contracts.bulk_result.as_ref() else {
        return Err(());
    };
    if !validator.is_valid(result) {
        return Err(());
    }
    Ok(Some(&result["$bulk"]))
}

fn fetch_chunk(
    agent: &ureq::Agent,
    endpoint: &mut Url,
    token: &str,
    offset: usize,
    expected: usize,
    deadline: Instant,
) -> Result<Vec<u8>, ChunkFailure> {
    endpoint.set_query(Some(&format!("offset={offset}")));
    let remaining = deadline.saturating_duration_since(Instant::now());
    let mut request = agent
        .get(endpoint.as_str())
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept-Encoding", "identity")
        .timeout(remaining.min(Duration::from_secs(12)));
    // Each chunk is its own request: a fresh proof of the same path.
    if let Some(proof) = crate::remote::device_proof::header_for(token, "GET", endpoint.path()) {
        request = request.set(crate::remote::device_proof::HEADER, &proof);
    }
    let response = match request.call() {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) if status >= 500 => {
            return Err(ChunkFailure::Transient)
        }
        Err(ureq::Error::Status(..)) => return Err(ChunkFailure::Fatal("unavailable")),
        Err(ureq::Error::Transport(_)) => return Err(ChunkFailure::Transient),
    };
    if response.status() != 200
        || response.header("Content-Type") != Some("application/octet-stream")
        || response
            .header("Content-Length")
            .and_then(|value| value.parse::<usize>().ok())
            != Some(expected)
    {
        return Err(ChunkFailure::Fatal("schema"));
    }
    let mut buffer = Vec::with_capacity(expected + 1);
    response
        .into_reader()
        .take(expected as u64 + 1)
        .read_to_end(&mut buffer)
        .map_err(|_| ChunkFailure::Transient)?;
    if buffer.len() != expected {
        return Err(ChunkFailure::Fatal("schema"));
    }
    Ok(buffer)
}

pub(super) fn resolve(
    route: &NativeRoute,
    descriptor: &Value,
    deadline: Instant,
    cancelled: &AtomicBool,
    disclosure: Lease,
    slot: Option<tokio::sync::OwnedSemaphorePermit>,
) -> Result<Resolved, &'static str> {
    if !disclosure.live() {
        return Err("retired");
    }
    if descriptor["environmentId"].as_str() != Some(route.environment_id.as_str()) {
        return Err("identity");
    }
    let transfer_id = descriptor["transferId"].as_str().ok_or("schema")?;
    let total = descriptor["totalBytes"].as_u64().ok_or("schema")?;
    let chunk = descriptor["chunkBytes"].as_u64().ok_or("schema")?;
    let expires = descriptor["expiresAt"].as_u64().ok_or("schema")?;
    let expected_hash = descriptor["sha256"].as_str().ok_or("schema")?;
    if total == 0 || total > 32 * 1024 * 1024 || chunk == 0 || chunk > 65_536 || expires <= millis()
    {
        return Err("schema");
    }
    DOWNLOADS.acquire(deadline, || {
        cancelled.load(Ordering::Acquire) || !disclosure.live() || expires <= millis()
    })?;
    let mut budget = DownloadPermit { bytes: 0 };
    if !super::reserve(&DOWNLOAD_BYTES, total as usize, 64 * 1024 * 1024) {
        return Err("overload");
    }
    budget.bytes = total as usize;
    let mut endpoint = Url::parse(&route.endpoint).map_err(|_| "identity")?;
    let secure = endpoint.scheme() == "wss";
    endpoint
        .set_scheme(if secure { "https" } else { "http" })
        .map_err(|_| "identity")?;
    endpoint.set_path("/ws-bulk/");
    endpoint
        .path_segments_mut()
        .map_err(|_| "identity")?
        .pop_if_empty()
        .push(transfer_id);
    static AGENT: PooledAgent = PooledAgent::new(|| {
        ureq::AgentBuilder::new()
            .redirects(0)
            .max_idle_connections(4)
            .max_idle_connections_per_host(2)
            .timeout_connect(Duration::from_secs(5))
            .build()
    });
    let agent = match route.tls_ca_pin() {
        Some(pin) => crate::remote::pooled_agent::pinned_agent(pin).map_err(|_| "identity")?,
        None => AGENT.get(),
    };
    let mut output = Vec::with_capacity(total as usize);
    while output.len() < total as usize {
        if cancelled.load(Ordering::Acquire) || !disclosure.live() {
            return Err("cancelled");
        }
        if Instant::now() >= deadline || expires <= millis() {
            return Err("deadline");
        }
        let expected = (total as usize - output.len()).min(chunk as usize);
        let mut attempt = 0;
        // The offset is `output.len()`, which only advances after a verified-length chunk.
        let buffer = loop {
            if cancelled.load(Ordering::Acquire) || !disclosure.live() {
                return Err("cancelled");
            }
            if Instant::now() >= deadline || expires <= millis() {
                return Err("deadline");
            }
            attempt += 1;
            match fetch_chunk(
                &agent,
                &mut endpoint,
                route.token.as_str(),
                output.len(),
                expected,
                deadline,
            ) {
                Ok(buffer) => break buffer,
                Err(ChunkFailure::Fatal(reason)) => return Err(reason),
                Err(ChunkFailure::Transient) if attempt < CHUNK_ATTEMPTS => {
                    let delay = CHUNK_RETRY_DELAYS[attempt - 1];
                    if Instant::now() + delay >= deadline {
                        return Err("unavailable");
                    }
                    thread::sleep(delay);
                }
                Err(ChunkFailure::Transient) => return Err("unavailable"),
            }
        };
        output.extend_from_slice(&buffer);
    }
    if cancelled.load(Ordering::Acquire) || !disclosure.live() {
        return Err("cancelled");
    }
    if Instant::now() >= deadline || expires <= millis() {
        return Err("deadline");
    }
    if format!("{:x}", Sha256::digest(&output)) != expected_hash {
        return Err("schema");
    }
    let value = serde_json::from_slice(&output).map_err(|_| "schema")?;
    Ok(Resolved {
        value,
        held: std::sync::Arc::new(Held {
            _budget: budget,
            _slot: slot,
            disclosure,
        }),
    })
}

#[cfg(test)]
mod slot_tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_third_overlapping_bulk_result_waits_for_a_slot_instead_of_failing() {
        let slots = Arc::new(Slots::new(2));
        let deadline = Instant::now() + Duration::from_secs(5);
        slots.acquire(deadline, || false).unwrap();
        slots.acquire(deadline, || false).unwrap();
        let third = {
            let slots = slots.clone();
            thread::spawn(move || slots.acquire(deadline, || false))
        };
        thread::sleep(Duration::from_millis(50));
        assert!(!third.is_finished(), "the third result must wait, not fail");
        slots.release();
        assert_eq!(third.join().unwrap(), Ok(()));
        assert_eq!(slots.used(), 2);
        // Still bounded: with no slot freed it fails at its own deadline, and a
        // cancelled or retired result stops waiting.
        let started = Instant::now();
        assert_eq!(
            slots.acquire(started + Duration::from_millis(50), || false),
            Err("overload")
        );
        assert!(started.elapsed() >= Duration::from_millis(50));
        assert_eq!(slots.acquire(deadline, || true), Err("cancelled"));
        assert_eq!(slots.used(), 2);
    }
}
