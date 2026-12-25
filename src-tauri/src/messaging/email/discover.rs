//! Secure Mozilla Thunderbird ISPDB lookup for password-over-TLS IMAP/SMTP defaults.
use super::config::Security;
use quick_xml::events::{BytesStart, Event};
use serde_json::{json, Value};
use std::io::Read;
use std::net::IpAddr;
use std::time::{Duration, Instant};

const ISPDB_HOST: &str = "autoconfig.thunderbird.net";
const ISPDB_BASE_URL: &str = "https://autoconfig.thunderbird.net/v1.1";
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_XML_DEPTH: usize = 16;
const MAX_XML_EVENTS: usize = 2048;
const MAX_FIELD_BYTES: usize = 512;
const MAX_AUTH_ENTRIES: usize = 16;
const READ_CHUNK: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct DiscoveredEmailSettings {
    pub(super) imap_host: String,
    pub(super) imap_port: u16,
    pub(super) smtp_host: String,
    pub(super) smtp_port: u16,
    pub(super) smtp_security: Security,
}

impl DiscoveredEmailSettings {
    pub(super) fn to_value(&self) -> Value {
        json!({
            "imapHost": self.imap_host,
            "imapPort": self.imap_port,
            "smtpHost": self.smtp_host,
            "smtpPort": self.smtp_port,
            "smtpSecurity": self.smtp_security.as_str(),
        })
    }
}

/// Looks up safe IMAP/SMTP defaults for one validated public email domain from Mozilla
/// Thunderbird's ISPDB. Never sends personal data or follows redirects.
pub(crate) async fn discover_email_settings(domain: String) -> Result<Option<Value>, String> {
    let domain = validate_public_domain(&domain)?;
    tauri::async_runtime::spawn_blocking(move || discover_blocking(&domain))
        .await
        .map_err(|error| error.to_string())?
}

fn discover_blocking(domain: &str) -> Result<Option<Value>, String> {
    let url = ispdb_url(domain)?;
    let Some(body) = fetch_ispdb_from_url(&url, DISCOVERY_TIMEOUT, MAX_BODY_BYTES)? else {
        return Ok(None);
    };
    Ok(parse_ispdb_xml(domain, &body).map(|settings| settings.to_value()))
}

/// Validates a public ASCII DNS domain name. Rejects email addresses, URLs, paths,
/// single-label names, IP literals, and private/reserved TLDs.
fn validate_public_domain(raw: &str) -> Result<String, String> {
    let invalid = || "Enter a valid public email domain.".to_string();
    let domain = raw.trim().to_ascii_lowercase();
    if domain.is_empty()
        || domain.len() > 253
        || domain.starts_with('.')
        || domain.ends_with('.')
        || domain.parse::<IpAddr>().is_ok()
        || !domain.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-')
        })
    {
        return Err(invalid());
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 {
        return Err(invalid());
    }
    for label in &labels {
        if label.is_empty() || label.len() > 63 || label.starts_with('-') || label.ends_with('-') {
            return Err(invalid());
        }
    }
    let tld = labels.last().copied().unwrap_or("");
    if is_reserved_or_local_tld(tld) || !is_valid_public_tld(tld) {
        return Err(invalid());
    }
    Ok(domain)
}

fn is_reserved_or_local_tld(tld: &str) -> bool {
    matches!(
        tld,
        "localhost"
            | "local"
            | "localdomain"
            | "internal"
            | "intranet"
            | "lan"
            | "home"
            | "arpa"
            | "corp"
            | "private"
            | "invalid"
            | "test"
            | "example"
            | "onion"
            | "alt"
    )
}

fn is_valid_public_tld(tld: &str) -> bool {
    (tld.len() >= 2 && tld.bytes().all(|byte| byte.is_ascii_lowercase()))
        || (tld.starts_with("xn--")
            && tld.len() >= 5
            && tld[4..]
                .bytes()
                .any(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

fn validate_safe_host(raw: &str) -> Option<String> {
    validate_public_domain(raw).ok()
}

fn ispdb_url(domain: &str) -> Result<String, String> {
    let domain = validate_public_domain(domain)?;
    let url = format!("{ISPDB_BASE_URL}/{domain}");
    let parsed =
        url::Url::parse(&url).map_err(|_| "Enter a valid public email domain.".to_string())?;
    let expected_path = format!("/v1.1/{domain}");
    if parsed.scheme() != "https"
        || parsed.host_str() != Some(ISPDB_HOST)
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != expected_path
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("Enter a valid public email domain.".into());
    }
    Ok(url)
}

fn fetch_ispdb_from_url(
    url: &str,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, String> {
    let deadline = Instant::now() + timeout;
    let agent = crate::integrations::http::agent(timeout, Some(0));
    match agent
        .get(url)
        .set("Accept", "application/xml, text/xml")
        .call()
    {
        Ok(response) => match response.status() {
            200 => {
                if response
                    .header("Content-Length")
                    .and_then(|value| value.trim().parse::<usize>().ok())
                    .is_some_and(|len| len > max_bytes)
                {
                    return Err("The email settings response was too large.".into());
                }
                let body = read_capped_body(response.into_reader(), max_bytes, deadline)?;
                Ok(Some(body))
            }
            300..=399 => {
                Err("The email settings directory returned an unexpected redirect.".into())
            }
            status => Err(format!("Could not look up email settings (HTTP {status}).")),
        },
        Err(ureq::Error::Status(404 | 410, _)) => Ok(None),
        Err(ureq::Error::Status(status, _)) => {
            Err(format!("Could not look up email settings (HTTP {status})."))
        }
        Err(ureq::Error::Transport(transport)) => Err(crate::integrations::http::unreachable_text(
            "the email settings directory",
            &transport,
            false,
        )),
    }
}

fn read_capped_body(
    mut reader: impl Read,
    max_bytes: usize,
    deadline: Instant,
) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    let mut chunk = [0u8; READ_CHUNK];
    loop {
        if Instant::now() >= deadline {
            return Err("The email settings lookup timed out.".into());
        }
        let read = reader
            .read(&mut chunk)
            .map_err(|_| "Could not read the email settings response.".to_string())?;
        if read == 0 {
            return Ok(body);
        }
        if body.len().saturating_add(read) > max_bytes {
            return Err("The email settings response was too large.".into());
        }
        body.extend_from_slice(&chunk[..read]);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ServerKind {
    Imap,
    Smtp,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ActiveField {
    Domain,
    Hostname,
    Port,
    SocketType,
    Authentication,
    Username,
}

struct ServerBuilder {
    kind: ServerKind,
    hostname: Option<String>,
    port: Option<String>,
    socket_type: Option<String>,
    username: Option<String>,
    authentications: Vec<String>,
    malformed: bool,
}

impl ServerBuilder {
    fn new(kind: ServerKind) -> Self {
        Self {
            kind,
            hostname: None,
            port: None,
            socket_type: None,
            username: None,
            authentications: Vec::new(),
            malformed: false,
        }
    }

    fn set_once(slot: &mut Option<String>, malformed: &mut bool, value: String) {
        if slot.is_some() {
            *malformed = true;
        } else {
            *slot = Some(value);
        }
    }

    fn record_field(&mut self, field: ActiveField, value: String) {
        let trimmed = value.trim().to_string();
        match field {
            ActiveField::Hostname => {
                Self::set_once(&mut self.hostname, &mut self.malformed, trimmed)
            }
            ActiveField::Port => Self::set_once(&mut self.port, &mut self.malformed, trimmed),
            ActiveField::SocketType => {
                Self::set_once(&mut self.socket_type, &mut self.malformed, trimmed)
            }
            ActiveField::Username => {
                Self::set_once(&mut self.username, &mut self.malformed, trimmed)
            }
            ActiveField::Authentication => {
                if self.authentications.len() < MAX_AUTH_ENTRIES && !trimmed.is_empty() {
                    self.authentications.push(trimmed.to_ascii_lowercase());
                } else if self.authentications.len() >= MAX_AUTH_ENTRIES {
                    self.malformed = true;
                }
            }
            ActiveField::Domain => {}
        }
    }
}

#[derive(Default)]
struct ProviderBuilder {
    domains: Vec<String>,
    imap: Option<(String, u16)>,
    smtp: Option<(String, u16, Security)>,
    has_unsafe_host: bool,
}

impl ProviderBuilder {
    fn finish_server(&mut self, server: ServerBuilder) {
        if let Some(raw_host) = server.hostname.as_deref() {
            if validate_safe_host(raw_host).is_none() {
                self.has_unsafe_host = true;
                return;
            }
        }
        if server.malformed {
            return;
        }
        let (Some(raw_host), Some(raw_port), Some(raw_socket), Some(username)) = (
            server.hostname.as_deref(),
            server.port.as_deref(),
            server.socket_type.as_deref(),
            server.username.as_deref(),
        ) else {
            return;
        };
        let Some(host) = validate_safe_host(raw_host) else {
            self.has_unsafe_host = true;
            return;
        };
        if username != "%EMAILADDRESS%" {
            return;
        }
        if !server
            .authentications
            .iter()
            .any(|auth| auth == "password-cleartext")
        {
            return;
        }
        let Ok(port) = raw_port.parse::<u16>() else {
            return;
        };
        match server.kind {
            ServerKind::Imap => {
                if raw_socket.eq_ignore_ascii_case("ssl") && port == 993 && self.imap.is_none() {
                    self.imap = Some((host, 993));
                }
            }
            ServerKind::Smtp => {
                let security = if raw_socket.eq_ignore_ascii_case("ssl") && port == 465 {
                    Some(Security::Tls)
                } else if raw_socket.eq_ignore_ascii_case("starttls") && port == 587 {
                    Some(Security::StartTls)
                } else {
                    None
                };
                if let Some(security) = security {
                    if self.smtp.is_none() {
                        self.smtp = Some((host, port, security));
                    }
                }
            }
        }
    }

    fn into_settings(self, expected_domain: &str) -> Option<DiscoveredEmailSettings> {
        if self.has_unsafe_host || !self.domains.iter().any(|domain| domain == expected_domain) {
            return None;
        }
        let ((imap_host, imap_port), (smtp_host, smtp_port, smtp_security)) =
            (self.imap?, self.smtp?);
        Some(DiscoveredEmailSettings {
            imap_host,
            imap_port,
            smtp_host,
            smtp_port,
            smtp_security,
        })
    }
}

fn attribute_value(node: &BytesStart<'_>, name: &str) -> Result<Option<String>, ()> {
    let mut found = None;
    for attr in node.attributes() {
        let attr = attr.map_err(|_| ())?;
        if attr.key.local_name().as_ref() == name {
            if found.is_some() {
                return Err(());
            }
            found = Some(
                attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    .map_err(|_| ())?
                    .into_owned(),
            );
        }
    }
    Ok(found)
}

/// Parses Mozilla Thunderbird ISPDB v1.1 XML for `expected_domain`.
/// Only accepts an exact matching `<emailProvider>` with safe public hosts, IMAP SSL:993,
/// SMTP SSL:465 or STARTTLS:587, `password-cleartext` over TLS, and `%EMAILADDRESS%` username.
pub(super) fn parse_ispdb_xml(
    expected_domain: &str,
    xml: &[u8],
) -> Option<DiscoveredEmailSettings> {
    let expected_domain = validate_public_domain(expected_domain).ok()?;
    if xml.is_empty() || xml.len() > MAX_BODY_BYTES {
        return None;
    }
    let xml = std::str::from_utf8(xml).ok()?;
    let xml = xml.strip_prefix('\u{feff}').unwrap_or(xml);

    let mut reader = quick_xml::Reader::from_str(xml);
    let mut depth = 0usize;
    let mut events = 0usize;
    let mut root_seen = false;
    let mut provider: Option<ProviderBuilder> = None;
    let mut server: Option<ServerBuilder> = None;
    let mut active_field: Option<(ActiveField, usize)> = None;
    let mut field_buf = String::new();
    let mut field_corrupted = false;
    let mut matched: Option<DiscoveredEmailSettings> = None;

    loop {
        events += 1;
        if events > MAX_XML_EVENTS {
            return None;
        }
        match reader.read_event().ok()? {
            Event::DocType(_) => return None,
            Event::Start(node) => {
                if depth >= MAX_XML_DEPTH {
                    return None;
                }
                let name = node.local_name();
                let name = name.as_ref();
                if active_field.is_some() {
                    field_corrupted = true;
                }
                if depth == 0 {
                    if root_seen || name != "clientConfig" {
                        return None;
                    }
                    if let Some(version) = attribute_value(&node, "version").ok()? {
                        if version.trim() != "1.1" {
                            return None;
                        }
                    }
                    root_seen = true;
                } else if depth == 1 && name == "emailProvider" {
                    provider = Some(ProviderBuilder::default());
                } else if depth == 2 && provider.is_some() {
                    match name {
                        "domain" => {
                            active_field = Some((ActiveField::Domain, depth + 1));
                            field_buf.clear();
                            field_corrupted = false;
                        }
                        "incomingServer" => {
                            let kind = attribute_value(&node, "type").ok()?;
                            if kind
                                .as_deref()
                                .is_some_and(|t| t.trim().eq_ignore_ascii_case("imap"))
                            {
                                server = Some(ServerBuilder::new(ServerKind::Imap));
                            }
                        }
                        "outgoingServer" => {
                            let kind = attribute_value(&node, "type").ok()?;
                            if kind
                                .as_deref()
                                .is_some_and(|t| t.trim().eq_ignore_ascii_case("smtp"))
                            {
                                server = Some(ServerBuilder::new(ServerKind::Smtp));
                            }
                        }
                        _ => {}
                    }
                } else if depth == 3 && server.is_some() {
                    let field = match name {
                        "hostname" => Some(ActiveField::Hostname),
                        "port" => Some(ActiveField::Port),
                        "socketType" => Some(ActiveField::SocketType),
                        "authentication" => Some(ActiveField::Authentication),
                        "username" => Some(ActiveField::Username),
                        _ => None,
                    };
                    if let Some(field) = field {
                        active_field = Some((field, depth + 1));
                        field_buf.clear();
                        field_corrupted = false;
                    }
                }
                depth += 1;
            }
            Event::Empty(node) => {
                let name = node.local_name();
                let name = name.as_ref();
                if active_field.is_some() {
                    field_corrupted = true;
                }
                if depth == 0 {
                    if root_seen || name != "clientConfig" {
                        return None;
                    }
                    root_seen = true;
                } else if depth == 3 {
                    if let Some(current) = server.as_mut() {
                        match name {
                            "hostname" => {
                                ServerBuilder::set_once(
                                    &mut current.hostname,
                                    &mut current.malformed,
                                    String::new(),
                                );
                            }
                            "port" => {
                                ServerBuilder::set_once(
                                    &mut current.port,
                                    &mut current.malformed,
                                    String::new(),
                                );
                            }
                            "socketType" => {
                                ServerBuilder::set_once(
                                    &mut current.socket_type,
                                    &mut current.malformed,
                                    String::new(),
                                );
                            }
                            "username" => {
                                ServerBuilder::set_once(
                                    &mut current.username,
                                    &mut current.malformed,
                                    String::new(),
                                );
                            }
                            _ => {}
                        }
                    }
                }
            }
            Event::Text(text) => {
                if depth == 0 && !text.as_ref().chars().all(char::is_whitespace) {
                    return None;
                }
                if let Some((_, field_depth)) = active_field {
                    if depth == field_depth && !field_corrupted {
                        let chunk = text.as_ref();
                        if field_buf.len().saturating_add(chunk.len()) > MAX_FIELD_BYTES {
                            field_corrupted = true;
                        } else {
                            field_buf.push_str(chunk);
                        }
                    }
                }
            }
            Event::CData(cdata) => {
                if active_field.is_some() {
                    if let Some((_, field_depth)) = active_field {
                        if depth == field_depth && !field_corrupted {
                            let chunk = cdata.as_ref();
                            if field_buf.len().saturating_add(chunk.len()) > MAX_FIELD_BYTES {
                                field_corrupted = true;
                            } else {
                                field_buf.push_str(chunk);
                            }
                        }
                    }
                }
            }
            Event::GeneralRef(_) => {
                if active_field.is_some() {
                    field_corrupted = true;
                }
            }
            Event::End(_) => {
                if depth == 0 {
                    return None;
                }
                if let Some((field, field_depth)) = active_field {
                    if depth == field_depth {
                        let value = std::mem::take(&mut field_buf);
                        active_field = None;
                        if field == ActiveField::Domain {
                            if !field_corrupted {
                                let normalized = value.trim().to_ascii_lowercase();
                                if !normalized.is_empty() {
                                    if let Some(current) = provider.as_mut() {
                                        current.domains.push(normalized);
                                    }
                                }
                            }
                        } else if let Some(current) = server.as_mut() {
                            if field_corrupted {
                                current.malformed = true;
                            } else {
                                current.record_field(field, value);
                            }
                        }
                        field_corrupted = false;
                    }
                }
                if depth == 3 {
                    if let (Some(current_provider), Some(finished_server)) =
                        (provider.as_mut(), server.take())
                    {
                        current_provider.finish_server(finished_server);
                    }
                } else if depth == 2 {
                    if let Some(finished_provider) = provider.take() {
                        if matched.is_none() {
                            matched = finished_provider.into_settings(&expected_domain);
                        }
                    }
                }
                depth -= 1;
            }
            Event::Eof => break,
            _ => {}
        }
    }

    if !root_seen || depth != 0 {
        return None;
    }
    matched
}

#[cfg(test)]
#[path = "discover_tests.rs"]
mod tests;
