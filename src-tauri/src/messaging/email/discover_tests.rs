use super::*;
use serde_json::json;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

struct SampleXml<'a> {
    domain: &'a str,
    imap_host: &'a str,
    imap_port: &'a str,
    imap_socket: &'a str,
    imap_auth: &'a str,
    imap_user: &'a str,
    smtp_host: &'a str,
    smtp_port: &'a str,
    smtp_socket: &'a str,
    smtp_auth: &'a str,
    smtp_user: &'a str,
}

impl Default for SampleXml<'_> {
    fn default() -> Self {
        Self {
            domain: "example.org",
            imap_host: "imap.example.org",
            imap_port: "993",
            imap_socket: "SSL",
            imap_auth: "password-cleartext",
            imap_user: "%EMAILADDRESS%",
            smtp_host: "smtp.example.org",
            smtp_port: "465",
            smtp_socket: "SSL",
            smtp_auth: "password-cleartext",
            smtp_user: "%EMAILADDRESS%",
        }
    }
}

impl SampleXml<'_> {
    fn render(&self) -> Vec<u8> {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="{domain}">
    <domain>{domain}</domain>
    <displayName>Example Mail</displayName>
    <incomingServer type="imap">
      <hostname>{imap_host}</hostname>
      <port>{imap_port}</port>
      <socketType>{imap_socket}</socketType>
      <authentication>{imap_auth}</authentication>
      <username>{imap_user}</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>{smtp_host}</hostname>
      <port>{smtp_port}</port>
      <socketType>{smtp_socket}</socketType>
      <authentication>{smtp_auth}</authentication>
      <username>{smtp_user}</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>"#,
            domain = self.domain,
            imap_host = self.imap_host,
            imap_port = self.imap_port,
            imap_socket = self.imap_socket,
            imap_auth = self.imap_auth,
            imap_user = self.imap_user,
            smtp_host = self.smtp_host,
            smtp_port = self.smtp_port,
            smtp_socket = self.smtp_socket,
            smtp_auth = self.smtp_auth,
            smtp_user = self.smtp_user,
        )
        .into_bytes()
    }
}

#[test]
fn validates_public_domains_and_builds_fixed_ispdb_url() {
    assert_eq!(
        validate_public_domain("  FastMail.COM ").unwrap(),
        "fastmail.com"
    );
    assert_eq!(
        validate_public_domain("sub.mail.co.uk").unwrap(),
        "sub.mail.co.uk"
    );
    assert_eq!(
        validate_public_domain("xn--mnchen-3ya.de").unwrap(),
        "xn--mnchen-3ya.de"
    );
    assert_eq!(
        ispdb_url("Example.ORG").unwrap(),
        "https://autoconfig.thunderbird.net/v1.1/example.org"
    );

    let long_label = format!("{}.com", "a".repeat(64));
    let long_domain = format!(
        "{}.{}.{}.{}.com",
        "a".repeat(60),
        "b".repeat(60),
        "c".repeat(60),
        "d".repeat(70)
    );
    for invalid in [
        "",
        "   ",
        "user@example.org",
        "https://example.org",
        "example.org/path",
        "example.org\\path",
        "example.org?query=1",
        "example.org#frag",
        "example.org:443",
        "example.org%2f..",
        "../example.org",
        ".example.org",
        "example.org.",
        "example..org",
        "-example.org",
        "example-.org",
        "a_b.example.org",
        "localhost",
        "mail.localhost",
        "mail.local",
        "mail.localdomain",
        "mail.internal",
        "mail.intranet",
        "mail.lan",
        "mail.home",
        "mail.home.arpa",
        "1.0.0.127.in-addr.arpa",
        "mail.corp",
        "mail.private",
        "mail.invalid",
        "mail.test",
        "mail.example",
        "mail.onion",
        "127.0.0.1",
        "10.0.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "::1",
        "[::1]",
        "a.b",
        "münchen.de",
        long_label.as_str(),
        long_domain.as_str(),
    ] {
        assert!(validate_public_domain(invalid).is_err(), "{invalid:?}");
    }
}

#[tokio::test]
async fn async_entrypoint_rejects_malformed_and_private_domains_without_network() {
    for bad in [
        "",
        "owner@example.org",
        "https://example.org",
        "example.org/v1.1/other",
        "localhost",
        "127.0.0.1",
        "mail.local",
    ] {
        assert!(
            discover_email_settings(bad.into()).await.is_err(),
            "{bad:?}"
        );
    }
}

#[test]
fn parses_safe_imap_ssl_and_smtp_ssl_or_starttls() {
    let ssl_xml = SampleXml {
        domain: "fastmail.com",
        imap_host: "IMAP.Fastmail.COM",
        smtp_host: "SMTP.Fastmail.COM",
        ..SampleXml::default()
    }
    .render();
    let ssl = parse_ispdb_xml("fastmail.com", &ssl_xml).unwrap();
    assert_eq!(
        ssl.to_value(),
        json!({
            "imapHost": "imap.fastmail.com",
            "imapPort": 993,
            "smtpHost": "smtp.fastmail.com",
            "smtpPort": 465,
            "smtpSecurity": "tls",
        })
    );

    let starttls_xml = SampleXml {
        imap_socket: "ssl",
        smtp_port: "587",
        smtp_socket: "STARTTLS",
        ..SampleXml::default()
    }
    .render();
    let starttls = parse_ispdb_xml("Example.ORG", &starttls_xml).unwrap();
    assert_eq!(
        starttls.to_value(),
        json!({
            "imapHost": "imap.example.org",
            "imapPort": 993,
            "smtpHost": "smtp.example.org",
            "smtpPort": 587,
            "smtpSecurity": "starttls",
        })
    );
}

#[test]
fn requires_exact_provider_domain_match_and_skips_unsupported_entries() {
    let xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="other.org">
    <domain>other.org</domain>
    <domain>*.example.org</domain>
    <incomingServer type="imap">
      <hostname>imap.other.org</hostname>
      <port>993</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.other.org</hostname>
      <port>465</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
  </emailProvider>
  <emailProvider id="example.org">
    <domain>alias.example.net</domain>
    <domain>Example.ORG</domain>
    <incomingServer type="pop3">
      <hostname>pop.example.org</hostname>
      <port>110</port>
      <socketType>plain</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.org</hostname>
      <port>143</port>
      <socketType>STARTTLS</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.org</hostname>
      <port>993</port>
      <socketType>SSL</socketType>
      <authentication>OAuth2</authentication>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.example.org</hostname>
      <port>25</port>
      <socketType>STARTTLS</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.example.org</hostname>
      <port>587</port>
      <socketType>STARTTLS</socketType>
      <authentication>OAuth2</authentication>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>"#;

    assert_eq!(
        parse_ispdb_xml("example.org", xml).unwrap().to_value(),
        json!({
            "imapHost": "imap.example.org",
            "imapPort": 993,
            "smtpHost": "smtp.example.org",
            "smtpPort": 587,
            "smtpSecurity": "starttls",
        })
    );
    assert!(parse_ispdb_xml("sub.example.org", xml).is_none());
    assert!(parse_ispdb_xml("missing.org", xml).is_none());
}

#[test]
fn rejects_oauth_only_and_unsupported_auth_ports_security_and_usernames() {
    // OAuth2-only on IMAP or SMTP
    assert!(parse_ispdb_xml(
        "example.org",
        &SampleXml {
            imap_auth: "OAuth2",
            ..SampleXml::default()
        }
        .render(),
    )
    .is_none());
    assert!(parse_ispdb_xml(
        "example.org",
        &SampleXml {
            smtp_auth: "OAuth2",
            ..SampleXml::default()
        }
        .render(),
    )
    .is_none());

    // Unsupported auth schemes
    for auth in ["password-encrypted", "none", "client-ip-address", "NTLM"] {
        assert!(
            parse_ispdb_xml(
                "example.org",
                &SampleXml {
                    imap_auth: auth,
                    ..SampleXml::default()
                }
                .render(),
            )
            .is_none(),
            "{auth}"
        );
    }

    // Unsupported IMAP socketType / port
    for (socket, port) in [
        ("STARTTLS", "143"),
        ("STARTTLS", "993"),
        ("plain", "143"),
        ("SSL", "143"),
        ("SSL", "9993"),
    ] {
        assert!(
            parse_ispdb_xml(
                "example.org",
                &SampleXml {
                    imap_port: port,
                    imap_socket: socket,
                    ..SampleXml::default()
                }
                .render(),
            )
            .is_none(),
            "{socket}:{port}"
        );
    }

    // Unsupported SMTP socketType / port
    for (socket, port) in [
        ("plain", "25"),
        ("STARTTLS", "25"),
        ("SSL", "587"),
        ("STARTTLS", "465"),
        ("SSL", "2525"),
        ("STARTTLS", "2525"),
    ] {
        assert!(
            parse_ispdb_xml(
                "example.org",
                &SampleXml {
                    smtp_port: port,
                    smtp_socket: socket,
                    ..SampleXml::default()
                }
                .render(),
            )
            .is_none(),
            "{socket}:{port}"
        );
    }

    // Non-full-email usernames
    for username in ["%EMAILLOCALPART%", "%EMAILDOMAIN%", "fixed-user", ""] {
        assert!(
            parse_ispdb_xml(
                "example.org",
                &SampleXml {
                    imap_user: username,
                    ..SampleXml::default()
                }
                .render(),
            )
            .is_none(),
            "{username:?}"
        );
    }
}

#[test]
fn rejects_unsafe_hosts_and_malformed_xml() {
    for bad_host in [
        "localhost",
        "imap.localhost",
        "127.0.0.1",
        "10.0.0.5",
        "192.168.1.5",
        "169.254.169.254",
        "::1",
        "mail.local",
        "mail.internal",
        "mail.home.arpa",
        "%EMAILDOMAIN%",
        "https://imap.example.org",
        "imap.example.org:993",
        "imap.example.org/path",
    ] {
        assert!(
            parse_ispdb_xml(
                "example.org",
                &SampleXml {
                    imap_host: bad_host,
                    ..SampleXml::default()
                }
                .render(),
            )
            .is_none(),
            "{bad_host}"
        );
    }

    // Even if a second IMAP entry is valid, a provider containing an unsafe IMAP/SMTP host is rejected.
    let poisoned = br#"<clientConfig version="1.1">
      <emailProvider id="example.org">
        <domain>example.org</domain>
        <incomingServer type="imap">
          <hostname>127.0.0.1</hostname>
          <port>993</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </incomingServer>
        <incomingServer type="imap">
          <hostname>imap.example.org</hostname>
          <port>993</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </incomingServer>
        <outgoingServer type="smtp">
          <hostname>smtp.example.org</hostname>
          <port>465</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </outgoingServer>
      </emailProvider>
    </clientConfig>"#;
    assert!(parse_ispdb_xml("example.org", poisoned).is_none());

    // DTD / XXE, truncated XML, unsupported version, duplicate singleton field, nested tag, oversized XML.
    let dtd = br#"<!DOCTYPE clientConfig [<!ENTITY x "imap.example.org">]>
      <clientConfig version="1.1"><emailProvider><domain>example.org</domain></emailProvider></clientConfig>"#;
    assert!(parse_ispdb_xml("example.org", dtd).is_none());

    let truncated = br#"<clientConfig version="1.1">
      <emailProvider>
        <domain>example.org</domain>
        <incomingServer type="imap">
          <hostname>imap.example.org</hostname>
          <port>993</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </incomingServer>
        <outgoingServer type="smtp">
          <hostname>smtp.example.org</hostname>
          <port>465</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </outgoingServer>
      </emailProvider>"#;
    assert!(parse_ispdb_xml("example.org", truncated).is_none());

    let wrong_version = br#"<clientConfig version="2.0">
      <emailProvider>
        <domain>example.org</domain>
        <incomingServer type="imap">
          <hostname>imap.example.org</hostname>
          <port>993</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </incomingServer>
        <outgoingServer type="smtp">
          <hostname>smtp.example.org</hostname>
          <port>465</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </outgoingServer>
      </emailProvider>
    </clientConfig>"#;
    assert!(parse_ispdb_xml("example.org", wrong_version).is_none());

    let duplicate_host = br#"<clientConfig version="1.1">
      <emailProvider>
        <domain>example.org</domain>
        <incomingServer type="imap">
          <hostname>imap.example.org</hostname>
          <hostname>evil.example.net</hostname>
          <port>993</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </incomingServer>
        <outgoingServer type="smtp">
          <hostname>smtp.example.org</hostname>
          <port>465</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </outgoingServer>
      </emailProvider>
    </clientConfig>"#;
    assert!(parse_ispdb_xml("example.org", duplicate_host).is_none());

    let nested_in_host = br#"<clientConfig version="1.1">
      <emailProvider>
        <domain>example.org</domain>
        <incomingServer type="imap">
          <hostname>imap.<x/>example.org</hostname>
          <port>993</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </incomingServer>
        <outgoingServer type="smtp">
          <hostname>smtp.example.org</hostname>
          <port>465</port>
          <socketType>SSL</socketType>
          <authentication>password-cleartext</authentication>
          <username>%EMAILADDRESS%</username>
        </outgoingServer>
      </emailProvider>
    </clientConfig>"#;
    assert!(parse_ispdb_xml("example.org", nested_in_host).is_none());

    let oversized = vec![b' '; MAX_BODY_BYTES + 1];
    assert!(parse_ispdb_xml("example.org", &oversized).is_none());
}

fn spawn_one_shot_http(response: Vec<u8>) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut req = [0u8; 2048];
        let n = stream.read(&mut req).unwrap_or(0);
        let _ = stream.write_all(&response);
        let _ = stream.flush();
        String::from_utf8_lossy(&req[..n]).into_owned()
    });
    (format!("http://{addr}/v1.1/example.org"), handle)
}

#[test]
fn http_fetch_handles_200_404_rejects_redirects_and_enforces_body_cap() {
    let body = SampleXml {
        smtp_port: "587",
        smtp_socket: "STARTTLS",
        ..SampleXml::default()
    }
    .render();
    let mut ok_response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/xml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    ok_response.extend_from_slice(&body);
    let (url, req_handle) = spawn_one_shot_http(ok_response);
    let fetched = fetch_ispdb_from_url(&url, Duration::from_secs(2), MAX_BODY_BYTES)
        .unwrap()
        .unwrap();
    let raw_request = req_handle.join().unwrap();
    assert!(raw_request.starts_with("GET /v1.1/example.org HTTP/1.1\r\n"));
    assert_eq!(
        parse_ispdb_xml("example.org", &fetched).unwrap().to_value(),
        json!({
            "imapHost": "imap.example.org",
            "imapPort": 993,
            "smtpHost": "smtp.example.org",
            "smtpPort": 587,
            "smtpSecurity": "starttls",
        })
    );

    // 404 returns Ok(None)
    let (url_404, handle_404) = spawn_one_shot_http(
        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
    );
    assert_eq!(
        fetch_ispdb_from_url(&url_404, Duration::from_secs(2), MAX_BODY_BYTES).unwrap(),
        None
    );
    let _ = handle_404.join();

    // 302 redirect is rejected and never followed
    let target_listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let target_addr = target_listener.local_addr().unwrap();
    target_listener.set_nonblocking(true).unwrap();
    let target_hit = Arc::new(AtomicBool::new(false));
    let target_hit_clone = Arc::clone(&target_hit);
    let redirect_response = format!(
        "HTTP/1.1 302 Found\r\nLocation: http://{target_addr}/redirected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .into_bytes();
    let (url_302, handle_302) = spawn_one_shot_http(redirect_response);
    let err = fetch_ispdb_from_url(&url_302, Duration::from_secs(2), MAX_BODY_BYTES).unwrap_err();
    assert!(err.contains("redirect"));
    let _ = handle_302.join();
    if target_listener.accept().is_ok() {
        target_hit_clone.store(true, Ordering::SeqCst);
    }
    assert!(!target_hit.load(Ordering::SeqCst));

    // Body exceeding cap is rejected
    let big_body = vec![b'x'; 256];
    let mut big_response = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
    big_response.extend_from_slice(&big_body);
    let (url_big, handle_big) = spawn_one_shot_http(big_response);
    let err = fetch_ispdb_from_url(&url_big, Duration::from_secs(2), 128).unwrap_err();
    assert!(err.contains("too large"));
    let _ = handle_big.join();
}

#[test]
fn read_capped_body_enforces_byte_limit_and_deadline() {
    let data = vec![b'a'; 128];
    assert_eq!(
        read_capped_body(&data[..], 128, Instant::now() + Duration::from_secs(5)).unwrap(),
        data
    );
    assert!(
        read_capped_body(&data[..], 127, Instant::now() + Duration::from_secs(5))
            .unwrap_err()
            .contains("too large")
    );
    assert!(read_capped_body(&data[..], 1024, Instant::now())
        .unwrap_err()
        .contains("timed out"));
}
