#[cfg(target_os = "macos")]
mod navigation;

use serde::Deserialize;
use std::{cell::RefCell, collections::HashMap};
use tauri::{Emitter, Manager, Window};
use url::Url;
use uuid::Uuid;
use wry::{
    dpi::{PhysicalPosition, PhysicalSize},
    NewWindowResponse, Rect, WebView, WebViewBuilder,
};

// Keep untrusted documents outside Tauri's Webview manager. That manager adds
// the application IPC and local-file asset protocols to every managed Webview.
thread_local! {
    static VIEWS: RefCell<HashMap<(String, Uuid), Preview>> = RefCell::default();
}

struct Preview {
    view: WebView,
    #[cfg(target_os = "macos")]
    _navigation: objc2::rc::Retained<navigation::PreviewNavigation>,
}

fn allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        && url.port() != Some(1420)
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= 4096
}

fn parse_address(address: &str) -> Result<Url, String> {
    Url::parse(address)
        .ok()
        .filter(allowed)
        .ok_or_else(|| "Invalid local preview address".into())
}

async fn on_main<T: Send + 'static>(
    window: &Window,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let _ = send.send(work());
        })
        .map_err(|_| "Local preview window is closed")?;
    receive
        .await
        .map_err(|_| "Local preview window is closed")?
}

async fn with_view<T: Send + 'static>(
    window: &Window,
    id: Uuid,
    work: impl FnOnce(&WebView) -> wry::Result<T> + Send + 'static,
) -> Result<T, String> {
    let key = (window.label().to_owned(), id);
    on_main(window, move || {
        VIEWS.with_borrow(|views| {
            let view = &views.get(&key).ok_or("Local preview is closed")?.view;
            work(view).map_err(|_| "Local preview is unavailable".into())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn local_browser_preview_open(
    window: Window,
    id: Uuid,
    address: String,
) -> Result<(), String> {
    let url = parse_address(&address)?;
    if !cfg!(any(windows, target_os = "macos")) {
        return Err("Local preview is unavailable on this platform".into());
    }
    let parent = window.clone();
    on_main(&window, move || {
        let key = (parent.label().to_owned(), id);
        if VIEWS.with_borrow(|views| views.contains_key(&key)) {
            return Err("Local preview already exists".into());
        }
        let owner = key.0.clone();
        let app = parent.app_handle().clone();
        let popup = parent.clone();
        let admit = move |address: String| {
            if parse_address(&address).is_err() {
                let _ = app.emit_to(&owner, "local-browser-preview-blocked", id);
                return false;
            }
            let _ = app.emit_to(&owner, "local-browser-preview-url", (id, address));
            true
        };
        let view = WebViewBuilder::new()
            .with_url(url.as_str())
            .with_incognito(true)
            .with_visible(false)
            .with_focused(false)
            .with_initialization_script(
                // WebView2 goes back on an unhandled mouseup, so one press would move twice.
                "for (const type of ['mouseup', 'auxclick']) addEventListener(type, event => { if (event.button !== 3 && event.button !== 4) return; event.preventDefault(); if (type === 'auxclick') history.go(event.button === 3 ? -1 : 1); }, true);",
            )
            // The panel has one page: a link to a new window opens in place.
            .with_new_window_req_handler(move |address, _| {
                let window = popup.clone();
                if let Ok(url) = parse_address(&address) {
                    tauri::async_runtime::spawn(async move {
                        let _ = with_view(&window, id, move |view| view.load_url(url.as_str())).await;
                    });
                } else {
                    let _ = window.emit_to(window.label(), "local-browser-preview-blocked", id);
                }
                NewWindowResponse::Deny
            })
            .with_download_started_handler(|_, _| false);
        #[cfg(not(target_os = "macos"))]
        let view = view.with_navigation_handler(admit);
        let view = view
            .build_as_child(&parent)
            .map_err(|_| "Local preview could not start")?;
        #[cfg(target_os = "macos")]
        let _navigation = {
            let failed = parent.clone();
            navigation::attach(
                &view,
                navigation::Rules {
                    admit: Box::new(admit),
                    failed: Box::new(move || {
                        let _ = failed.emit_to(failed.label(), "local-browser-preview-failed", id);
                    }),
                },
            )
            .ok_or("Local preview could not start")?
        };
        let preview = Preview {
            view,
            #[cfg(target_os = "macos")]
            _navigation,
        };
        VIEWS.with_borrow_mut(|views| views.insert(key, preview));
        Ok(())
    })
    .await
}

/// Points the page starts below the content view's top edge. `TitleBarStyle::Visible` still
/// gives the window a full-size content view, so WebKit moves the page below an opaque title
/// bar while wry places child views from the window's top edge.
#[cfg(any(target_os = "macos", test))]
fn title_bar_inset(content_height: f64, layout_top: f64, transparent_title_bar: bool) -> f64 {
    if transparent_title_bar {
        return 0.0;
    }
    (content_height - layout_top).max(0.0)
}

#[cfg(target_os = "macos")]
fn page_top(view: &WebView) -> i32 {
    use wry::WebViewExtMacOS;
    let window = view.ns_window();
    let Some(content) = window.contentView() else {
        return 0;
    };
    let layout = window.contentLayoutRect();
    let inset = title_bar_inset(
        content.frame().size.height,
        layout.origin.y + layout.size.height,
        window.titlebarAppearsTransparent(),
    );
    (inset * window.backingScaleFactor()).round() as i32
}

#[cfg(not(target_os = "macos"))]
fn page_top(_view: &WebView) -> i32 {
    0
}

#[derive(Deserialize)]
pub(crate) struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[tauri::command]
pub(crate) async fn local_browser_preview_layout(
    window: Window,
    id: Uuid,
    bounds: Option<Bounds>,
) -> Result<(), String> {
    with_view(&window, id, move |view| match bounds {
        Some(bounds) => view
            .set_bounds(Rect {
                position: PhysicalPosition::new(bounds.x, bounds.y + page_top(view)).into(),
                size: PhysicalSize::new(bounds.width, bounds.height).into(),
            })
            .and_then(|()| view.set_visible(true)),
        None => view.set_visible(false),
    })
    .await
}

#[tauri::command]
pub(crate) async fn local_browser_preview_navigate(
    window: Window,
    id: Uuid,
    address: String,
) -> Result<(), String> {
    let url = parse_address(&address)?;
    with_view(&window, id, move |view| view.load_url(url.as_str())).await
}

#[tauri::command]
pub(crate) async fn local_browser_preview_reload(window: Window, id: Uuid) -> Result<(), String> {
    with_view(&window, id, WebView::reload).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PreviewHistoryDirection {
    Back,
    Forward,
}

#[tauri::command]
pub(crate) async fn local_browser_preview_history(
    window: Window,
    id: Uuid,
    direction: PreviewHistoryDirection,
) -> Result<(), String> {
    with_view(&window, id, move |view| match direction {
        PreviewHistoryDirection::Back => view.go_back(),
        PreviewHistoryDirection::Forward => view.go_forward(),
    })
    .await
}

#[tauri::command]
pub(crate) async fn local_browser_preview_location(
    window: Window,
    id: Uuid,
) -> Result<String, String> {
    let address = with_view(&window, id, |view| {
        #[cfg(target_os = "macos")]
        let address = navigation::address(view);
        #[cfg(not(target_os = "macos"))]
        let address = Some(view.url()?);
        Ok(address)
    })
    .await?;
    Ok(parse_address(&address.ok_or("Local preview has no page")?)?.into())
}

#[tauri::command]
pub(crate) async fn local_browser_preview_close(window: Window, id: Uuid) -> Result<(), String> {
    let key = (window.label().to_owned(), id);
    on_main(&window, move || {
        VIEWS.with_borrow_mut(|views| views.remove(&key));
        Ok(())
    })
    .await
}

pub(crate) fn detach_window(label: &str) {
    VIEWS.with_borrow_mut(|views| views.retain(|(owner, _), _| owner != label));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_starts_below_an_opaque_title_bar_only() {
        assert_eq!(title_bar_inset(760.0, 732.0, false), 28.0);
        // The main window draws its own title bar, and full screen has none.
        assert_eq!(title_bar_inset(760.0, 732.0, true), 0.0);
        assert_eq!(title_bar_inset(760.0, 760.0, false), 0.0);
    }

    #[test]
    fn accepts_loopback_and_blocks_application_or_remote_origins() {
        for address in [
            "http://localhost:3000",
            "http://127.0.0.1:8080",
            "https://[::1]:1234",
        ] {
            assert!(allowed(&Url::parse(address).unwrap()));
        }
        for address in [
            "http://localhost:1420",
            "http://127.0.0.1:1420",
            "http://localhost.example:3000",
            "http://user@localhost:3000",
            "tauri://localhost",
            "file:///localhost",
            "https://example.com",
        ] {
            assert!(!allowed(&Url::parse(address).unwrap()));
        }
    }
}
