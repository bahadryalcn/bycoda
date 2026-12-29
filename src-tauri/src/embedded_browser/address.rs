//! Which addresses a native page may show. The page is untrusted, so the rule is applied to the
//! first address, to every navigation the engine reports and to every requested new window.

use url::Url;

/// Hosts the application's own custom protocols answer to on Windows.
const APPLICATION_HOSTS: [&str; 4] = [
    "tauri.localhost",
    "asset.localhost",
    "ipc.localhost",
    "html-preview.localhost",
];
/// The application's development server.
const APPLICATION_PORT: u16 = 1420;

fn allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url
            .host_str()
            .is_some_and(|host| !APPLICATION_HOSTS.contains(&host.trim_end_matches('.')))
        && url.port() != Some(APPLICATION_PORT)
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= 4096
}

pub(super) fn parse(address: &str) -> Result<Url, String> {
    Url::parse(address)
        .ok()
        .filter(allowed)
        .ok_or_else(|| "EMBEDDED_ADDRESS: This address cannot open in the app's browser".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_web_pages_and_refuses_the_application_itself() {
        for address in [
            "http://localhost:3000",
            "http://127.0.0.1:8080",
            "https://[::1]:1234",
            "https://example.com/path?q=1#top",
            "http://192.168.1.5:3000",
            "http://my-app.localhost:3000",
            "http://tauri.localhost.example.com/",
        ] {
            assert!(parse(address).is_ok(), "{address}");
        }
        for address in [
            "http://localhost:1420",
            "http://127.0.0.1:1420",
            "http://127.1:1420",
            "http://[::1]:1420",
            "http://my-app.localhost:1420",
            "http://tauri.localhost/",
            "https://TAURI.localhost./index.html",
            "http://asset.localhost/C%3A/secret.txt",
            "http://ipc.localhost/command",
            "http://html-preview.localhost/",
            "http://user@localhost:3000",
            "https://user:secret@example.com",
            "tauri://localhost",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "data:text/html,hello",
            "about:blank",
            "",
        ] {
            assert!(parse(address).is_err(), "{address}");
        }
        assert!(parse(&format!("https://example.com/{}", "a".repeat(4096))).is_err());
    }
}
