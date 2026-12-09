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
    /// The Host does not know the `span` request key; retry the same offset without it.
    SpanRefused,
}

/// Bytes one worker owns, and the span it asks for per request. Matches the Host's clamp.
const RANGE_BYTES: usize = 1024 * 1024;
/// Ranges downloaded at once.
const PARALLEL_RANGES: usize = 4;
/// Floor rate the download deadline assumes, and the fixed allowance added to it.
const MIN_DOWNLOAD_BYTES_PER_SEC: u64 = 256 * 1024;
const DOWNLOAD_BASE: Duration = Duration::from_secs(15);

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

/// What one request may return. Without a span the reply is exactly one descriptor chunk (or
/// the tail), as every Host serves it. With a span the Host may return any whole number of
/// chunks up to it, so a length is accepted when it fits and ends on a chunk boundary or at
/// the end of the payload; the final hash check still covers the assembled bytes.
#[derive(Clone, Copy)]
struct Reply {
    max: usize,
    span: bool,
    unit: usize,
    total: usize,
}

fn fetch_chunk(
    agent: &ureq::Agent,
    endpoint: &mut Url,
    token: &str,
    offset: usize,
    reply: Reply,
    deadline: Instant,
) -> Result<Vec<u8>, ChunkFailure> {
    endpoint.set_query(Some(&if reply.span {
        format!("offset={offset}&span={}", reply.max)
    } else {
        format!("offset={offset}")
    }));
    let remaining = deadline.saturating_duration_since(Instant::now());
    let mut request = agent
        .get(endpoint.as_str())
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept-Encoding", "identity")
        .timeout(remaining.min(Duration::from_secs(30)));
    // Each chunk is its own request: a fresh proof of the same path.
    if let Some(proof) = crate::remote::device_proof::header_for(token, "GET", endpoint.path()) {
        request = request.set(crate::remote::device_proof::HEADER, &proof);
    }
    let response = match request.call() {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) if status >= 500 => {
            return Err(ChunkFailure::Transient)
        }
        // A Host (or its TLS ingress) from before spans refuses the unknown query key.
        Err(ureq::Error::Status(400 | 403, _)) if reply.span => {
            return Err(ChunkFailure::SpanRefused)
        }
        Err(ureq::Error::Status(..)) => return Err(ChunkFailure::Fatal("unavailable")),
        Err(ureq::Error::Transport(_)) => return Err(ChunkFailure::Transient),
    };
    let length = response
        .header("Content-Length")
        .and_then(|value| value.parse::<usize>().ok());
    let fits = |length: usize| {
        length > 0
            && length <= reply.max
            && if reply.span {
                length.is_multiple_of(reply.unit) || offset + length == reply.total
            } else {
                length == reply.max
            }
    };
    let Some(expected) = length.filter(|length| fits(*length)) else {
        return Err(ChunkFailure::Fatal("schema"));
    };
    if response.status() != 200
        || response.header("Content-Type") != Some("application/octet-stream")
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

/// Everything the parallel range workers share. Ranges are disjoint, so each worker owns
/// its bytes until it copies them into `output`.
struct Download<'a> {
    agent: &'a ureq::Agent,
    endpoint: &'a Url,
    token: &'a str,
    total: usize,
    unit: usize,
    deadline: Instant,
    expires: u64,
    cancelled: &'a AtomicBool,
    disclosure: &'a Lease,
    /// Cleared once the Host refuses a span, so the rest of the download uses plain chunks.
    span: AtomicBool,
    stop: AtomicBool,
    failure: Mutex<Option<&'static str>>,
    output: Mutex<Vec<u8>>,
}
impl Download<'_> {
    fn fail(&self, reason: &'static str) {
        self.failure
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert(reason);
        self.stop.store(true, Ordering::Release);
    }

    /// Downloads `[start, end)` into the output, chunk by chunk with the usual retries.
    fn range(&self, start: usize, end: usize) -> Result<(), &'static str> {
        let mut endpoint = self.endpoint.clone();
        let mut bytes: Vec<u8> = Vec::with_capacity(end - start);
        while start + bytes.len() < end {
            let offset = start + bytes.len();
            let mut attempt = 0;
            // The offset only advances after a verified-length reply.
            let buffer = loop {
                if self.stop.load(Ordering::Acquire)
                    || self.cancelled.load(Ordering::Acquire)
                    || !self.disclosure.live()
                {
                    return Err("cancelled");
                }
                if Instant::now() >= self.deadline || self.expires <= millis() {
                    return Err("deadline");
                }
                attempt += 1;
                let span = self.span.load(Ordering::Acquire);
                let reply = Reply {
                    max: if span {
                        // Whole chunks: the Host rounds a span down, and cuts it at the payload end.
                        (end - offset).div_ceil(self.unit) * self.unit
                    } else {
                        (self.total - offset).min(self.unit)
                    },
                    span,
                    unit: self.unit,
                    total: self.total,
                };
                match fetch_chunk(
                    self.agent,
                    &mut endpoint,
                    self.token,
                    offset,
                    reply,
                    self.deadline,
                ) {
                    Ok(buffer) => break buffer,
                    Err(ChunkFailure::SpanRefused) => {
                        self.span.store(false, Ordering::Release);
                        attempt -= 1;
                    }
                    Err(ChunkFailure::Fatal(reason)) => return Err(reason),
                    Err(ChunkFailure::Transient) if attempt < CHUNK_ATTEMPTS => {
                        let delay = CHUNK_RETRY_DELAYS[attempt - 1];
                        if Instant::now() + delay >= self.deadline {
                            return Err("unavailable");
                        }
                        thread::sleep(delay);
                    }
                    Err(ChunkFailure::Transient) => return Err("unavailable"),
                }
            };
            bytes.extend_from_slice(&buffer);
        }
        self.output.lock().unwrap_or_else(PoisonError::into_inner)[start..end]
            .copy_from_slice(&bytes);
        Ok(())
    }
}

/// A download's own deadline: the time it needs at a floor rate, never past the descriptor's
/// expiry, and never earlier than the request deadline it started with. The originating RPC
/// deadline only bounds the small read that produced the descriptor.
pub(super) fn download_deadline(descriptor: &Value, original: Instant) -> Instant {
    let (Some(total), Some(expires)) = (
        descriptor["totalBytes"].as_u64(),
        descriptor["expiresAt"].as_u64(),
    ) else {
        return original;
    };
    let needed = DOWNLOAD_BASE + Duration::from_secs(total / MIN_DOWNLOAD_BYTES_PER_SEC);
    let ceiling = Duration::from_millis(expires.saturating_sub(millis()));
    original.max(Instant::now() + needed.min(ceiling))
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
            .max_idle_connections_per_host(4)
            .timeout_connect(Duration::from_secs(5))
            .build()
    });
    let agent = match route.tls_ca_pin() {
        Some(pin) => crate::remote::pooled_agent::pinned_agent(pin).map_err(|_| "identity")?,
        None => AGENT.get(),
    };
    let total = total as usize;
    let unit = chunk as usize;
    // Ranges start on chunk boundaries, which is where the Host accepts an offset.
    let range_bytes = (RANGE_BYTES / unit).max(1) * unit;
    let ranges = total.div_ceil(range_bytes);
    let download = Download {
        agent: &agent,
        endpoint: &endpoint,
        token: route.token.as_str(),
        total,
        unit,
        deadline,
        expires,
        cancelled,
        disclosure: &disclosure,
        span: AtomicBool::new(true),
        stop: AtomicBool::new(false),
        failure: Mutex::new(None),
        output: Mutex::new(vec![0; total]),
    };
    let next = AtomicUsize::new(0);
    thread::scope(|scope| {
        for _ in 0..ranges.min(PARALLEL_RANGES) {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, Ordering::AcqRel);
                if index >= ranges || download.stop.load(Ordering::Acquire) {
                    break;
                }
                let start = index * range_bytes;
                if let Err(reason) = download.range(start, (start + range_bytes).min(total)) {
                    download.fail(reason);
                    break;
                }
            });
        }
    });
    if let Some(reason) = *download
        .failure
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
    {
        return Err(reason);
    }
    let output = download
        .output
        .into_inner()
        .unwrap_or_else(PoisonError::into_inner);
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
