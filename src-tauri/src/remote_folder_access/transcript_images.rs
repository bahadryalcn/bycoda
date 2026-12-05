//! Single shared loopback HTTP proxy for remote transcript images.
//! Streams raw binary HTTP bytes directly from the paired Host's `/transcript-image/<grant>`
//! endpoint (with Bearer + DPoP proof kept strictly in Rust) and falls back to `attachments.read`
//! RPC chunks for older Hosts that do not advertise `streamPath`.
use super::{protocol, RemoteMediaUrl};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant};

const TTL: Duration = Duration::from_secs(15 * 60);
const MAX_ENTRIES: usize = 64;
const MAX_ACTIVE_CONNECTIONS: usize = 32;
const STREAM_BUF_BYTES: usize = 64 * 1024;
const RPC_CHUNK_BYTES: u64 = 1024 * 1024;

pub(super) enum StreamFailure {
    NotFound,
    Conflict,
    Unavailable,
}

pub(super) struct BinaryStream {
    pub(super) content_type: String,
    pub(super) content_length: u64,
    pub(super) reader: Box<dyn Read + Send>,
}

pub(super) trait ImageSource: Send + Sync {
    fn current(&self) -> bool;
    fn open_binary_stream(&self, stream_path: &str) -> Result<BinaryStream, StreamFailure>;
    fn read_rpc_chunk(
        &self,
        session_id: &str,
        path: &str,
        version: &str,
        offset: u64,
        length: u64,
    ) -> Result<Value, String>;
}

pub(super) struct TranscriptImageSpec {
    pub(super) machine_id: String,
    pub(super) environment_id: String,
    pub(super) session_id: String,
    pub(super) path: String,
    pub(super) file_name: String,
    pub(super) version: String,
    pub(super) mime: String,
    pub(super) size: u64,
    pub(super) stream_path: Option<String>,
    pub(super) source: Arc<dyn ImageSource>,
}

struct Entry {
    machine_id: String,
    environment_id: String,
    session_id: String,
    path: String,
    file_name: String,
    version: String,
    mime: String,
    size: u64,
    stream_path: Option<String>,
    source: Arc<dyn ImageSource>,
    expires: Instant,
    touched: Mutex<Instant>,
}

impl Entry {
    fn live(&self) -> bool {
        Instant::now() < self.expires && self.source.current()
    }

    fn touch(&self) {
        if let Ok(mut touched) = self.touched.lock() {
            *touched = Instant::now();
        }
    }
}

struct SharedServer {
    port: u16,
    alive: AtomicBool,
    active: AtomicUsize,
    entries: Mutex<HashMap<String, Arc<Entry>>>,
    max_entries: usize,
}

static SERVER: OnceLock<Mutex<Option<Arc<SharedServer>>>> = OnceLock::new();

pub(super) fn valid_stream_path(value: &str) -> bool {
    let Some(token) = value.strip_prefix("/transcript-image/") else {
        return false;
    };
    (32..=128).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

impl SharedServer {
    fn start(max_entries: usize) -> Result<Arc<Self>, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
        listener
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        let port = listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        let server = Arc::new(Self {
            port,
            alive: AtomicBool::new(true),
            active: AtomicUsize::new(0),
            entries: Mutex::new(HashMap::new()),
            max_entries,
        });
        let running = Arc::clone(&server);
        std::thread::spawn(move || {
            let mut last_prune = Instant::now();
            while running.alive.load(Ordering::Acquire) {
                if last_prune.elapsed() >= Duration::from_secs(30) {
                    if let Ok(mut entries) = running.entries.lock() {
                        entries.retain(|_, entry| entry.live());
                    }
                    last_prune = Instant::now();
                }
                match listener.accept() {
                    Ok((socket, peer)) => {
                        if !peer.ip().is_loopback()
                            || running.active.load(Ordering::Acquire) >= MAX_ACTIVE_CONNECTIONS
                        {
                            continue;
                        }
                        let _ = socket.set_nonblocking(false);
                        let _ = socket.set_read_timeout(Some(Duration::from_secs(15)));
                        let _ = socket.set_write_timeout(Some(Duration::from_secs(30)));
                        running.active.fetch_add(1, Ordering::AcqRel);
                        let session = Arc::clone(&running);
                        std::thread::spawn(move || {
                            let _ = serve(socket, &session);
                            session.active.fetch_sub(1, Ordering::AcqRel);
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if crate::ssh_http_proxy::wait_tcp_ready(
                            &[(&listener, true, false)],
                            Duration::from_secs(1),
                        )
                        .is_err()
                        {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            running.stop();
        });
        Ok(server)
    }

    fn stop(&self) {
        self.alive.store(false, Ordering::Release);
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }

    fn register(&self, spec: TranscriptImageSpec) -> Result<RemoteMediaUrl, String> {
        let capability = format!(
            "bycoda-{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let size = spec.size;
        let encoded_name = protocol::encode_segment(&spec.file_name);
        let now = Instant::now();
        let entry = Arc::new(Entry {
            machine_id: spec.machine_id,
            environment_id: spec.environment_id,
            session_id: spec.session_id,
            path: spec.path,
            file_name: spec.file_name,
            version: spec.version,
            mime: spec.mime,
            size,
            stream_path: spec.stream_path,
            source: spec.source,
            expires: now + TTL,
            touched: Mutex::new(now),
        });
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "Media access is unavailable")?;
        entries.retain(|_, existing| existing.live());
        while entries.len() >= self.max_entries {
            let oldest = entries
                .iter()
                .min_by_key(|(_, existing)| {
                    existing
                        .touched
                        .lock()
                        .map_or_else(|_| Instant::now(), |t| *t)
                })
                .map(|(key, _)| key.clone());
            match oldest {
                Some(key) => {
                    entries.remove(&key);
                }
                None => break,
            }
        }
        entries.insert(capability.clone(), entry);
        Ok(RemoteMediaUrl {
            url: format!("http://127.0.0.1:{}/{capability}/{encoded_name}", self.port),
            size,
            lease: capability,
        })
    }

    fn release(&self, lease: &str) -> bool {
        self.entries
            .lock()
            .is_ok_and(|mut entries| entries.remove(lease).is_some())
    }

    fn retain(&self, predicate: impl Fn(&Entry) -> bool) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.retain(|_, entry| predicate(entry));
        }
    }
}

fn shared_server() -> Result<Arc<SharedServer>, String> {
    let mut slot = SERVER
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "Media access is unavailable")?;
    if let Some(existing) = slot.as_ref() {
        if existing.alive.load(Ordering::Acquire) {
            return Ok(Arc::clone(existing));
        }
    }
    let created = SharedServer::start(MAX_ENTRIES)?;
    *slot = Some(Arc::clone(&created));
    Ok(created)
}

pub(super) fn register(spec: TranscriptImageSpec) -> Result<RemoteMediaUrl, String> {
    shared_server()?.register(spec)
}

pub(super) fn release(lease: &str) -> bool {
    let Some(server) = SERVER
        .get()
        .and_then(|slot| slot.lock().ok())
        .and_then(|slot| slot.clone())
    else {
        return false;
    };
    server.release(lease)
}

pub(super) fn stop_machine(machine_id: &str) {
    if let Some(server) = SERVER
        .get()
        .and_then(|slot| slot.lock().ok())
        .and_then(|slot| slot.clone())
    {
        server.retain(|entry| entry.machine_id != machine_id);
    }
}

pub(super) fn stop_environment(environment_id: &str) {
    if let Some(server) = SERVER
        .get()
        .and_then(|slot| slot.lock().ok())
        .and_then(|slot| slot.clone())
    {
        server.retain(|entry| entry.environment_id != environment_id);
    }
}

pub(super) fn shutdown() {
    if let Some(slot) = SERVER.get() {
        if let Ok(mut guard) = slot.lock() {
            if let Some(server) = guard.take() {
                server.stop();
            }
        }
    }
}

struct ParsedRequest {
    method: String,
    capability: String,
    file_name: String,
    headers: HashMap<String, String>,
}

fn parse_request(header: &str, port: u16) -> Result<ParsedRequest, &'static str> {
    let mut lines = header.split("\r\n");
    let fields: Vec<_> = lines.next().ok_or("Missing request")?.split(' ').collect();
    if fields.len() != 3 || !matches!(fields[2], "HTTP/1.0" | "HTTP/1.1") {
        return Err("Invalid request");
    }
    let method = fields[0].to_owned();
    let target = fields[1];
    if target.len() > 8192
        || target.contains(['?', '#'])
        || target.starts_with("//")
        || !target.starts_with('/')
    {
        return Err("Invalid image address");
    }
    let authority = format!("127.0.0.1:{port}");
    let origin = format!("http://{authority}");
    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (name, value) = line.split_once(':').ok_or("Invalid request headers")?;
        if name.is_empty()
            || name
                .bytes()
                .any(|byte| !byte.is_ascii_alphanumeric() && byte != b'-')
            || value.chars().any(|ch| ch.is_control() && ch != '\t')
        {
            return Err("Invalid request headers");
        }
        let name = name.to_ascii_lowercase();
        if headers.insert(name, value.trim().to_owned()).is_some() {
            return Err("Duplicate request header");
        }
    }
    let image_element = matches!(method.as_str(), "GET" | "HEAD")
        && headers
            .get("sec-fetch-dest")
            .is_some_and(|value| value == "image");
    if headers.get("host") != Some(&authority)
        || headers.contains_key("transfer-encoding")
        || (!image_element
            && (headers.get("origin").is_some_and(|value| value != &origin)
                || headers
                    .get("referer")
                    .is_some_and(|value| !value.starts_with(&format!("{origin}/")))
                || headers
                    .get("sec-fetch-site")
                    .is_some_and(|value| !matches!(value.as_str(), "none" | "same-origin"))))
    {
        return Err("Only this computer's private image address is allowed");
    }
    let rest = target.strip_prefix('/').ok_or("Invalid image address")?;
    let (capability, encoded_name) = rest.split_once('/').ok_or("Invalid image address")?;
    if capability.is_empty() || encoded_name.is_empty() || encoded_name.contains('/') {
        return Err("Invalid image address");
    }
    let file_name = protocol::decode_segment(encoded_name).map_err(|_| "Invalid image path")?;
    Ok(ParsedRequest {
        method,
        capability: capability.to_owned(),
        file_name,
        headers,
    })
}

fn write_headers(
    socket: &mut TcpStream,
    status: &str,
    length: u64,
    extra: &[(&str, String)],
) -> Result<(), String> {
    let mut head = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {length}\r\nCache-Control: private, no-store\r\nX-Content-Type-Options: nosniff\r\n"
    );
    for (name, content) in extra {
        head.push_str(&format!("{name}: {content}\r\n"));
    }
    head.push_str("\r\n");
    socket
        .write_all(head.as_bytes())
        .map_err(|error| error.to_string())
}

fn write_message(socket: &mut TcpStream, status: &str, body: &str) -> Result<(), String> {
    write_headers(
        socket,
        status,
        body.len() as u64,
        &[("Content-Type", "text/plain; charset=utf-8".into())],
    )?;
    socket
        .write_all(body.as_bytes())
        .map_err(|error| error.to_string())
}

fn serve(mut socket: TcpStream, server: &SharedServer) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut bytes = Vec::new();
    let mut buffer = [0_u8; 4096];
    let end = loop {
        if !server.alive.load(Ordering::Acquire) {
            return Ok(());
        }
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .filter(|duration| !duration.is_zero())
            .ok_or("Image request timed out")?;
        socket
            .set_read_timeout(Some(remaining))
            .map_err(|error| error.to_string())?;
        let count = socket
            .read(&mut buffer)
            .map_err(|error| error.to_string())?;
        if count == 0 {
            return Ok(());
        }
        bytes.extend_from_slice(&buffer[..count]);
        if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
            break end;
        }
        if bytes.len() > 16 * 1024 {
            return write_message(
                &mut socket,
                "431 Request Header Fields Too Large",
                "Request headers are too large",
            );
        }
    };
    if end > 16 * 1024 {
        return write_message(
            &mut socket,
            "431 Request Header Fields Too Large",
            "Request headers are too large",
        );
    }
    let parsed = std::str::from_utf8(&bytes[..end])
        .map_err(|_| "Invalid request headers")
        .and_then(|header| parse_request(header, server.port));
    let request = match parsed {
        Ok(value) => value,
        Err(_) => {
            return write_message(
                &mut socket,
                "403 Forbidden",
                "This private image address is not available",
            );
        }
    };
    if !matches!(request.method.as_str(), "GET" | "HEAD") {
        return write_message(
            &mut socket,
            "405 Method Not Allowed",
            "This image address is read-only",
        );
    }
    let body_length = match request.headers.get("content-length") {
        Some(value) if value == "0" => 0,
        Some(_) => {
            return write_message(
                &mut socket,
                "413 Content Too Large",
                "Request body is not supported",
            );
        }
        None => 0,
    };
    if bytes.len() - end - 4 > body_length {
        return write_message(
            &mut socket,
            "400 Bad Request",
            "Pipelined requests are not supported",
        );
    }

    let entry = server
        .entries
        .lock()
        .ok()
        .and_then(|entries| entries.get(&request.capability).cloned());
    let Some(entry) = entry else {
        return write_message(
            &mut socket,
            "403 Forbidden",
            "This private image address is not available",
        );
    };
    if entry.file_name != request.file_name {
        return write_message(
            &mut socket,
            "403 Forbidden",
            "This private image address is not available",
        );
    }
    if !entry.live() {
        server.release(&request.capability);
        if request.method == "HEAD" {
            return write_headers(&mut socket, "404 Not Found", 0, &[]);
        }
        return write_message(
            &mut socket,
            "404 Not Found",
            "This image is no longer available",
        );
    }
    entry.touch();

    let tag = protocol::etag(&entry.version);
    if request
        .headers
        .get("if-none-match")
        .is_some_and(|value| protocol::matches_etag(value, &tag, true))
    {
        return write_headers(&mut socket, "304 Not Modified", 0, &[("ETag", tag)]);
    }

    let extra = [
        ("Content-Type", entry.mime.clone()),
        ("ETag", tag),
        (
            "Content-Security-Policy",
            "sandbox; default-src 'none'".into(),
        ),
        ("Referrer-Policy", "no-referrer".into()),
    ];
    if request.method == "HEAD" {
        return write_headers(&mut socket, "200 OK", entry.size, &extra);
    }

    if let Some(stream_path) = &entry.stream_path {
        let mut stream = match entry.source.open_binary_stream(stream_path) {
            Ok(stream) => stream,
            Err(StreamFailure::NotFound) => {
                server.release(&request.capability);
                return write_message(
                    &mut socket,
                    "404 Not Found",
                    "This image is no longer available",
                );
            }
            Err(StreamFailure::Conflict) => {
                server.release(&request.capability);
                return write_message(
                    &mut socket,
                    "409 Conflict",
                    "This image changed during preview",
                );
            }
            Err(StreamFailure::Unavailable) => {
                return write_message(
                    &mut socket,
                    "502 Bad Gateway",
                    "This image could not be streamed from the host",
                );
            }
        };
        if stream.content_type != entry.mime || stream.content_length != entry.size {
            return write_message(
                &mut socket,
                "502 Bad Gateway",
                "The host returned an unexpected image response",
            );
        }
        write_headers(&mut socket, "200 OK", entry.size, &extra)?;
        let mut copied = 0_u64;
        let mut chunk = [0_u8; STREAM_BUF_BYTES];
        loop {
            if !server.alive.load(Ordering::Acquire) || !entry.source.current() {
                return Err("Image stream interrupted".into());
            }
            let count = stream
                .reader
                .read(&mut chunk)
                .map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            copied = copied
                .checked_add(count as u64)
                .ok_or("Image stream overflow")?;
            if copied > entry.size {
                return Err("Image stream exceeded declared size".into());
            }
            socket
                .write_all(&chunk[..count])
                .map_err(|error| error.to_string())?;
        }
        if copied != entry.size {
            return Err("Image stream ended early".into());
        }
        return Ok(());
    }

    // Backwards-compatible fallback for older Hosts without `/transcript-image/<grant>`.
    write_headers(&mut socket, "200 OK", entry.size, &extra)?;
    let mut offset = 0_u64;
    while offset < entry.size {
        if !server.alive.load(Ordering::Acquire) || !entry.source.current() {
            return Err("Image stream interrupted".into());
        }
        let length = RPC_CHUNK_BYTES.min(entry.size - offset);
        let chunk = entry.source.read_rpc_chunk(
            &entry.session_id,
            &entry.path,
            &entry.version,
            offset,
            length,
        )?;
        if chunk["version"].as_str() != Some(&entry.version)
            || chunk["size"].as_u64() != Some(entry.size)
            || chunk["offset"].as_u64() != Some(offset)
        {
            return Err("Invalid transcript image chunk".into());
        }
        let data = chunk["data"]
            .as_str()
            .filter(|data| data.len() <= (RPC_CHUNK_BYTES as usize).div_ceil(3) * 4)
            .ok_or("Invalid transcript image chunk")?;
        let decoded = STANDARD
            .decode(data)
            .map_err(|_| "Invalid transcript image chunk")?;
        if decoded.is_empty()
            || decoded.len() as u64 > length
            || chunk["length"].as_u64() != Some(decoded.len() as u64)
        {
            return Err("Invalid transcript image chunk length".into());
        }
        socket
            .write_all(&decoded)
            .map_err(|error| error.to_string())?;
        offset += decoded.len() as u64;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    struct MockSource {
        connected: AtomicBool,
        bytes: Vec<u8>,
        mime: String,
        binary_calls: AtomicUsize,
        rpc_calls: AtomicUsize,
        fail_status: Mutex<Option<StreamFailure>>,
        truncate_binary_at: Option<usize>,
    }

    impl MockSource {
        fn new(bytes: Vec<u8>) -> Arc<Self> {
            Arc::new(Self {
                connected: AtomicBool::new(true),
                bytes,
                mime: "image/png".into(),
                binary_calls: AtomicUsize::new(0),
                rpc_calls: AtomicUsize::new(0),
                fail_status: Mutex::new(None),
                truncate_binary_at: None,
            })
        }
    }

    impl ImageSource for MockSource {
        fn current(&self) -> bool {
            self.connected.load(Ordering::SeqCst)
        }

        fn open_binary_stream(&self, _stream_path: &str) -> Result<BinaryStream, StreamFailure> {
            self.binary_calls.fetch_add(1, Ordering::SeqCst);
            if let Some(failure) = self.fail_status.lock().unwrap().take() {
                return Err(failure);
            }
            let payload = match self.truncate_binary_at {
                Some(limit) => self.bytes[..limit.min(self.bytes.len())].to_vec(),
                None => self.bytes.clone(),
            };
            Ok(BinaryStream {
                content_type: self.mime.clone(),
                content_length: self.bytes.len() as u64,
                reader: Box::new(Cursor::new(payload)),
            })
        }

        fn read_rpc_chunk(
            &self,
            _session_id: &str,
            _path: &str,
            version: &str,
            offset: u64,
            length: u64,
        ) -> Result<Value, String> {
            self.rpc_calls.fetch_add(1, Ordering::SeqCst);
            let start = offset as usize;
            let end = (start + length as usize).min(self.bytes.len());
            let slice = &self.bytes[start..end];
            Ok(json!({
                "version": version,
                "size": self.bytes.len() as u64,
                "offset": offset,
                "length": slice.len() as u64,
                "data": STANDARD.encode(slice),
            }))
        }
    }

    fn exchange(port: u16, method: &str, target: &str, extra: &str) -> Vec<u8> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let request =
            format!("{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n");
        stream.write_all(request.as_bytes()).unwrap();
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response);
        response
    }

    fn path_from_url(url: &str) -> String {
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let idx = rest.find('/').unwrap();
        rest[idx..].to_owned()
    }

    #[test]
    fn valid_stream_path_requires_exact_prefix_and_token_shape() {
        let valid = format!("/transcript-image/{}", "a".repeat(43));
        assert!(valid_stream_path(&valid));
        assert!(!valid_stream_path("/transcript-image/short"));
        assert!(!valid_stream_path(&format!(
            "/transcript-image/{}?x=1",
            "a".repeat(43)
        )));
        assert!(!valid_stream_path(&format!(
            "/transcript-image/{}/extra",
            "a".repeat(43)
        )));
        assert!(!valid_stream_path(&format!("/ws-bulk/{}", "a".repeat(43))));
    }

    #[test]
    fn shared_server_streams_binary_http_without_rpc_chunks_and_enforces_headers() {
        let server = SharedServer::start(MAX_ENTRIES).unwrap();
        let bytes: Vec<u8> = (0..150_000).map(|i| (i % 251) as u8).collect();
        let source = MockSource::new(bytes.clone());
        let issued = server
            .register(TranscriptImageSpec {
                machine_id: "m1".into(),
                environment_id: "e1".into(),
                session_id: "s1".into(),
                path: "/tmp/chart.png".into(),
                file_name: "chart.png".into(),
                version: "v1".into(),
                mime: "image/png".into(),
                size: bytes.len() as u64,
                stream_path: Some(format!("/transcript-image/{}", "b".repeat(43))),
                source: source.clone(),
            })
            .unwrap();
        let target = path_from_url(&issued.url);
        let image_headers = "Sec-Fetch-Dest: image\r\nSec-Fetch-Site: cross-site\r\n";

        let raw = exchange(server.port, "GET", &target, image_headers);
        let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = String::from_utf8(raw[..split].to_vec()).unwrap();
        let body = &raw[split + 4..];
        assert!(head.starts_with("HTTP/1.1 200 OK"));
        assert!(head.contains("Content-Type: image/png"));
        assert!(head.contains(&format!("Content-Length: {}", bytes.len())));
        assert!(head.contains("Content-Security-Policy: sandbox; default-src 'none'"));
        assert!(head.contains("Referrer-Policy: no-referrer"));
        assert_eq!(body, bytes.as_slice());
        assert_eq!(source.binary_calls.load(Ordering::SeqCst), 1);
        assert_eq!(source.rpc_calls.load(Ordering::SeqCst), 0);

        // HEAD succeeds without opening the binary stream.
        let head_res =
            String::from_utf8(exchange(server.port, "HEAD", &target, image_headers)).unwrap();
        assert!(head_res.starts_with("HTTP/1.1 200 OK"));
        assert_eq!(source.binary_calls.load(Ordering::SeqCst), 1);

        // Sibling filename and cross-site non-image fetches are refused.
        let sibling = format!("/{}/other.png", issued.lease);
        assert!(exchange(server.port, "GET", &sibling, image_headers).starts_with(b"HTTP/1.1 403"));
        assert!(exchange(
            server.port,
            "GET",
            &target,
            "Sec-Fetch-Dest: empty\r\nSec-Fetch-Site: cross-site\r\n"
        )
        .starts_with(b"HTTP/1.1 403"));

        // Release immediately invalidates the URL.
        assert!(server.release(&issued.lease));
        assert!(exchange(server.port, "GET", &target, image_headers).starts_with(b"HTTP/1.1 403"));

        server.stop();
    }

    #[test]
    fn shared_server_falls_back_to_rpc_chunks_for_older_hosts_and_scales_past_eight_images() {
        let server = SharedServer::start(12).unwrap();
        let mut urls = Vec::new();
        let source = MockSource::new(b"legacy-png-bytes".to_vec());
        for index in 0..12 {
            let issued = server
                .register(TranscriptImageSpec {
                    machine_id: "m1".into(),
                    environment_id: "e1".into(),
                    session_id: "s1".into(),
                    path: format!("/tmp/img-{index}.png"),
                    file_name: format!("img-{index}.png"),
                    version: format!("v{index}"),
                    mime: "image/png".into(),
                    size: 16,
                    stream_path: None,
                    source: source.clone(),
                })
                .unwrap();
            assert!(issued
                .url
                .starts_with(&format!("http://127.0.0.1:{}/", server.port)));
            urls.push(issued);
        }
        // All 12 entries live on the single shared port.
        let last_target = path_from_url(&urls[11].url);
        let response = String::from_utf8(exchange(
            server.port,
            "GET",
            &last_target,
            "Sec-Fetch-Dest: image\r\nSec-Fetch-Site: cross-site\r\n",
        ))
        .unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.ends_with("\r\n\r\nlegacy-png-bytes"));
        assert_eq!(source.binary_calls.load(Ordering::SeqCst), 0);
        assert_eq!(source.rpc_calls.load(Ordering::SeqCst), 1);

        // Registering a 13th evicts the oldest entry cleanly without erroring.
        std::thread::sleep(Duration::from_millis(2));
        let thirteenth = server
            .register(TranscriptImageSpec {
                machine_id: "m1".into(),
                environment_id: "e1".into(),
                session_id: "s1".into(),
                path: "/tmp/img-12.png".into(),
                file_name: "img-12.png".into(),
                version: "v12".into(),
                mime: "image/png".into(),
                size: 16,
                stream_path: None,
                source: source.clone(),
            })
            .unwrap();
        assert!(exchange(
            server.port,
            "GET",
            &path_from_url(&urls[0].url),
            "Sec-Fetch-Dest: image\r\nSec-Fetch-Site: cross-site\r\n",
        )
        .starts_with(b"HTTP/1.1 403"));
        assert!(exchange(
            server.port,
            "GET",
            &path_from_url(&thirteenth.url),
            "Sec-Fetch-Dest: image\r\nSec-Fetch-Site: cross-site\r\n",
        )
        .starts_with(b"HTTP/1.1 200 OK"));

        server.stop();
    }

    #[test]
    fn conflict_and_truncated_binary_streams_never_complete_cleanly() {
        let server = SharedServer::start(MAX_ENTRIES).unwrap();
        let source = MockSource::new(b"0123456789".to_vec());
        *source.fail_status.lock().unwrap() = Some(StreamFailure::Conflict);
        let conflict = server
            .register(TranscriptImageSpec {
                machine_id: "m1".into(),
                environment_id: "e1".into(),
                session_id: "s1".into(),
                path: "/tmp/a.png".into(),
                file_name: "a.png".into(),
                version: "v1".into(),
                mime: "image/png".into(),
                size: 10,
                stream_path: Some(format!("/transcript-image/{}", "c".repeat(43))),
                source: source.clone(),
            })
            .unwrap();
        let res = String::from_utf8(exchange(
            server.port,
            "GET",
            &path_from_url(&conflict.url),
            "Sec-Fetch-Dest: image\r\nSec-Fetch-Site: cross-site\r\n",
        ))
        .unwrap();
        assert!(res.starts_with("HTTP/1.1 409 Conflict"));

        let truncated_source = Arc::new(MockSource {
            connected: AtomicBool::new(true),
            bytes: vec![9; 20],
            mime: "image/png".into(),
            binary_calls: AtomicUsize::new(0),
            rpc_calls: AtomicUsize::new(0),
            fail_status: Mutex::new(None),
            truncate_binary_at: Some(5),
        });
        let truncated = server
            .register(TranscriptImageSpec {
                machine_id: "m1".into(),
                environment_id: "e1".into(),
                session_id: "s1".into(),
                path: "/tmp/b.png".into(),
                file_name: "b.png".into(),
                version: "v2".into(),
                mime: "image/png".into(),
                size: 20,
                stream_path: Some(format!("/transcript-image/{}", "d".repeat(43))),
                source: truncated_source,
            })
            .unwrap();
        let raw = exchange(
            server.port,
            "GET",
            &path_from_url(&truncated.url),
            "Sec-Fetch-Dest: image\r\nSec-Fetch-Site: cross-site\r\n",
        );
        let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let body = &raw[split + 4..];
        assert!(body.len() < 20);
        server.stop();
    }
}
