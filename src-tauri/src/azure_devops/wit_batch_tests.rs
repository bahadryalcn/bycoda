use super::*;
use std::io::Write;
use std::net::TcpListener;
use std::thread;
use std::time::Instant;

fn accept_request_line(listener: TcpListener, body: String) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "batch request did not arrive");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("fixture accept failed: {error}"),
            }
        };
        // BSD/macOS accepted sockets inherit the listener's non-blocking mode.
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut request = Vec::new();
        let mut chunk = [0; 4096];
        loop {
            let size = stream.read(&mut chunk).unwrap();
            assert!(size > 0, "incomplete batch request");
            request.extend_from_slice(&chunk[..size]);
            if request.windows(4).any(|part| part == b"\r\n\r\n") {
                break;
            }
        }
        let raw = String::from_utf8(request).unwrap();
        let request_line = raw.lines().next().unwrap_or_default().to_string();
        let lower = request_line.to_ascii_lowercase();
        let combines_fields_and_expand = lower.contains("fields=")
            && (lower.contains("$expand=") || lower.contains("%24expand="));
        if combines_fields_and_expand {
            let err_body =
                r#"{"message":"The expand parameter can not be used with the fields parameter."}"#;
            write!(
                stream,
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{err_body}",
                err_body.len()
            )
            .unwrap();
        } else {
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
        request_line
    })
}

#[test]
fn wit_batch_omits_expand_with_fields_and_builds_fallback_urls() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let config = AzureDevOpsConfig {
        // Include a trailing slash to verify fallback URL assembly trims it cleanly.
        url: format!("{base}/"),
        token: "offline-fixture-token".into(),
    };
    let body = json!({
        "count": 3,
        "value": [
            {
                "id": 193,
                "fields": {
                    "System.Title": "Work item without links",
                    "System.State": "Active",
                    "System.ChangedDate": "2026-09-12T17:28:00Z",
                    "System.Tags": "inbox; ado",
                    "System.AssignedTo": { "displayName": "Maya" },
                    "System.TeamProject": "Core Platform"
                }
            },
            {
                "id": 194,
                "fields": {
                    "System.Title": "Work item with html link",
                    "System.State": "New",
                    "System.ChangedDate": "2026-09-11T10:00:00Z",
                    "System.TeamProject": "Payments"
                },
                "_links": {
                    "html": {
                        "href": "https://dev.azure.com/acme/Payments/_workitems/edit/194"
                    }
                }
            },
            {
                "id": 195,
                "fields": {
                    "System.Title": "Work item with blank html link",
                    "System.State": "Active",
                    "System.ChangedDate": "2026-09-10T10:00:00Z",
                    "System.TeamProject": "Payments"
                },
                "_links": {
                    "html": {
                        "href": "   "
                    }
                }
            }
        ]
    })
    .to_string();

    let server = accept_request_line(listener, body);
    let items = azure_fetch_wit_batch(&config, &[193, 194, 195]).unwrap();
    let request_line = server.join().unwrap();

    assert!(
        request_line.starts_with("GET /_apis/wit/workitems?ids=193,194,195&"),
        "unexpected request line: {request_line}"
    );
    assert!(
        request_line.contains("fields="),
        "expected fields= in request line: {request_line}"
    );
    assert!(
        !request_line.to_ascii_lowercase().contains("$expand")
            && !request_line.to_ascii_lowercase().contains("%24expand"),
        "batch request must never combine fields with $expand: {request_line}"
    );

    assert_eq!(items.len(), 3);
    assert_eq!(items[0].number, 193);
    assert_eq!(items[0].repo, "Core Platform");
    assert_eq!(
        items[0].url,
        format!("{base}/Core%20Platform/_workitems/edit/193")
    );
    assert_eq!(items[1].number, 194);
    assert_eq!(
        items[1].url,
        "https://dev.azure.com/acme/Payments/_workitems/edit/194"
    );
    assert_eq!(items[2].number, 195);
    assert_eq!(items[2].url, format!("{base}/Payments/_workitems/edit/195"));
}

#[test]
fn parse_wit_builds_web_url_without_links_and_preserves_existing_html_href() {
    let without_links = json!({
        "id": 77,
        "fields": {
            "System.Title": "Unicode project",
            "System.State": "Active",
            "System.ChangedDate": "2026-09-12T17:28:00Z",
            "System.TeamProject": "Café Team"
        }
    });
    let item = parse_wit(&without_links, "https://dev.azure.com/acme/").unwrap();
    assert_eq!(
        item.url,
        "https://dev.azure.com/acme/Caf%C3%A9%20Team/_workitems/edit/77"
    );

    let with_links = json!({
        "id": 78,
        "fields": {
            "System.Title": "Explicit html link",
            "System.State": "Active",
            "System.TeamProject": "Platform"
        },
        "_links": {
            "html": { "href": "https://dev.azure.com/acme/Platform/_workitems/edit/78" }
        }
    });
    let preserved = parse_wit(&with_links, "https://dev.azure.com/other").unwrap();
    assert_eq!(
        preserved.url,
        "https://dev.azure.com/acme/Platform/_workitems/edit/78"
    );

    let without_project = json!({
        "id": 79,
        "fields": {
            "System.Title": "Missing team project",
            "System.State": "Active"
        }
    });
    let org_fallback = parse_wit(&without_project, "https://dev.azure.com/acme/").unwrap();
    assert_eq!(
        org_fallback.url,
        "https://dev.azure.com/acme/_workitems/edit/79"
    );

    let no_base = parse_wit(&without_links, "   ").unwrap();
    assert_eq!(no_base.url, "");
}
