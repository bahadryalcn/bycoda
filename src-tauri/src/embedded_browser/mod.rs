//! Native web pages inside the app's windows. On Windows this computer's Host connects to the same
//! page, so the conversation's agent acts on what the person sees; on macOS only the person uses it.
//!
//! The documents are untrusted, so they stay outside Tauri's webview manager, which would add the
//! application IPC and the local-file asset protocol to every webview it creates.
#![cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))] // -- no native page on Linux; the commands only refuse there.

mod address;
#[cfg(windows)]
mod link;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod native;
#[cfg(windows)]
#[path = "windows.rs"]
mod native;
#[cfg(not(any(windows, target_os = "macos")))]
#[path = "unsupported.rs"]
mod native;
#[cfg(windows)]
mod profiles;
#[cfg(windows)]
mod protocol;

use crate::remote::embedded_browser::{is_local, Scope};
use native::Native;
use serde::{Deserialize, Serialize};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, Window};
use tokio::sync::watch;
use url::Url;
use uuid::Uuid;
use wry::{
    dpi::{PhysicalPosition, PhysicalSize},
    NewWindowResponse, Rect, WebViewBuilder,
};

/// Each page keeps a renderer process; the oldest hidden one makes room for a new one.
const MAX_PAGES: usize = 12;
/// A hidden page that no Host watches ends after the same time as a Host page.
const IDLE: Duration = Duration::from_secs(5 * 60);
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);
/// Size of a page before the panel first laid it out.
const FIRST_SIZE: (u32, u32) = (1280, 720);
const CLOSED: &str = "EMBEDDED_CLOSED: The page is closed";
const FAILED: &str = "EMBEDDED_FAILED: The page could not start";
const HELD: &str = "EMBEDDED_CONTROL_HELD: An agent controls this page";
const PROFILE: &str = "EMBEDDED_PROFILE: This browser profile needs the Host browser";
const UNSUPPORTED: &str = "EMBEDDED_UNSUPPORTED: This page cannot open inside the app";

type Key = (String, Uuid);
/// True when an agent can act on the page.
type Ready = Option<Result<bool, String>>;

thread_local! {
    static PAGES: RefCell<HashMap<Key, Rc<Page>>> = RefCell::default();
}

struct Page {
    id: Uuid,
    window: Window,
    scope: Scope,
    /// The last web address the page showed.
    address: RefCell<String>,
    title: RefCell<String>,
    native: RefCell<Option<Rc<Native>>>,
    /// Where the panel shows the page; none while it is hidden.
    bounds: Cell<Option<Bounds>>,
    size: Cell<(u32, u32)>,
    hidden_since: Cell<Instant>,
    /// An agent controls the page, so the person's input is refused.
    locked: Cell<bool>,
    #[cfg(windows)]
    link: RefCell<Option<crate::remote::embedded_browser::Outbox>>,
    /// Dropped with the page, which also ends its background task.
    ready: watch::Sender<Ready>,
}

impl Page {
    fn key(&self) -> Key {
        (self.window.label().to_owned(), self.id)
    }

    fn native(&self) -> Option<Rc<Native>> {
        self.native.borrow().clone()
    }

    fn emit(&self, event: &str, value: impl Serialize + Clone) {
        let _ = self.window.emit_to(
            self.window.label(),
            &format!("embedded-browser-{event}"),
            (self.id, value),
        );
    }

    fn blocked(&self, reason: &str, address: &str) {
        self.emit(
            "blocked",
            serde_json::json!({"reason": reason, "address": address}),
        );
    }

    fn moved(&self, address: &str) {
        self.address.replace(address.to_owned());
        self.emit("url", address);
    }

    /// Decides about a new address of the page itself; embedded frames never reach this.
    fn admit(&self, address: &str) -> bool {
        if address == "about:blank" {
            return true;
        }
        if address::parse(address).is_err() {
            self.blocked("address", address);
            return false;
        }
        true
    }

    fn rect(&self) -> Rect {
        let (width, height) = self.size.get();
        // Without a place in the panel the page waits outside the window, where it still paints.
        let (x, y) = self.bounds.get().map_or((-30_000, 0), |at| (at.x, at.y));
        Rect {
            position: PhysicalPosition::new(x, y).into(),
            size: PhysicalSize::new(width, height).into(),
        }
    }
}

/// What every page gets on every platform.
fn configure<'a>(builder: WebViewBuilder<'a>, page: &Rc<Page>) -> WebViewBuilder<'a> {
    let (popup, title) = (Rc::downgrade(page), Rc::downgrade(page));
    builder
        .with_focused(false)
        .with_initialization_script(
            // WebView2 goes back on an unhandled mouseup, so one press would move twice.
            "for (const type of ['mouseup', 'auxclick']) addEventListener(type, event => { if (event.button !== 3 && event.button !== 4) return; event.preventDefault(); if (type === 'auxclick') history.go(event.button === 3 ? -1 : 1); }, true);",
        )
        // The panel has one page: a link to a new window opens in place.
        .with_new_window_req_handler(move |address, _| {
            let Some(page) = popup.upgrade() else {
                return NewWindowResponse::Deny;
            };
            if let Ok(url) = address::parse(&address) {
                let (window, id) = (page.window.clone(), page.id);
                tauri::async_runtime::spawn(async move {
                    let _ = with_page(&window, id, move |page| {
                        page.native().ok_or(CLOSED)?.load(url.as_str())
                    })
                    .await;
                });
            } else {
                page.blocked("address", &address);
            }
            NewWindowResponse::Deny
        })
        .with_document_title_changed_handler(move |value| {
            if let Some(page) = title.upgrade() {
                page.title.replace(value.clone());
                native::title_changed(&page, &value);
                page.emit("title", value);
            }
        })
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
        .map_err(|_| CLOSED)?;
    receive.await.map_err(|_| CLOSED)?
}

fn page(key: &Key) -> Option<Rc<Page>> {
    PAGES.with_borrow(|pages| pages.get(key).cloned())
}

async fn with_page<T: Send + 'static>(
    window: &Window,
    id: Uuid,
    work: impl FnOnce(&Rc<Page>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let key = (window.label().to_owned(), id);
    on_main(window, move || work(&page(&key).ok_or(CLOSED)?)).await
}

/// Ends matching pages. A view is destroyed outside the borrow because that runs window code.
fn remove(matches: impl Fn(&Page) -> bool) -> Vec<Rc<Page>> {
    PAGES.with_borrow_mut(|pages| {
        let keys: Vec<Key> = pages
            .iter()
            .filter(|(_, page)| matches(page))
            .map(|(key, _)| key.clone())
            .collect();
        keys.iter().filter_map(|key| pages.remove(key)).collect()
    })
}

fn close(key: &Key, reason: &str) {
    for page in remove(|page| page.key() == *key) {
        page.emit("closed", reason);
    }
}

fn make_room() {
    let oldest = PAGES.with_borrow(|pages| {
        (pages.len() >= MAX_PAGES)
            .then(|| {
                pages
                    .iter()
                    .filter(|(_, page)| page.bounds.get().is_none() && !page.locked.get())
                    .min_by_key(|(_, page)| page.hidden_since.get())
                    .map(|(key, _)| key.clone())
            })
            .flatten()
    });
    if let Some(key) = oldest {
        close(&key, "limit");
    }
}

/// Regular upkeep of a page: idle ones end, and hidden ones stop painting.
fn tick(page: &Rc<Page>) {
    if page.bounds.get().is_some() || page.native().is_none() {
        return;
    }
    if !native::watched(page) && page.hidden_since.get().elapsed() > IDLE {
        return close(&page.key(), "idle");
    }
    native::rest(page);
}

async fn upkeep(window: Window, id: Uuid) {
    loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let ticked = with_page(&window, id, |page| {
            tick(page);
            Ok(())
        });
        if ticked.await.is_err() {
            return;
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Opened {
    id: Uuid,
    address: String,
    reused: bool,
    agent: bool,
}

#[tauri::command]
pub(crate) async fn embedded_browser_open(
    window: Window,
    id: Uuid,
    address: String,
    profile_id: Option<String>,
    scope: Scope,
) -> Result<Opened, String> {
    let url = address::parse(&address)?;
    let profile_id = profile_id.filter(|profile| !profile.is_empty());
    if !native::SUPPORTED || !is_local(window.app_handle(), &scope).await {
        return Err(UNSUPPORTED.into());
    }
    native::check_profile(window.app_handle(), profile_id.clone(), &url).await?;
    let (parent, wanted) = (window.clone(), scope.clone());
    let (id, reused, mut ready) = on_main(&window, move || {
        let same = |page: &Page| page.window.label() == parent.label() && page.scope == wanted;
        // Another profile was asked for, so the live page cannot be kept.
        remove(|page| {
            same(page)
                && profile_id.is_some()
                && page.native().is_some_and(|native| {
                    native.profile_id().unwrap_or("isolated") != profile_id.as_deref().unwrap()
                })
        });
        let live = PAGES.with_borrow(|pages| pages.values().find(|page| same(page)).cloned());
        if let Some(page) = live {
            return Ok((page.id, true, page.ready.subscribe()));
        }
        let key = (parent.label().to_owned(), id);
        if page(&key).is_some() {
            return Err(FAILED.into());
        }
        make_room();
        let page = Rc::new(Page {
            id,
            window: parent.clone(),
            scope: wanted.clone(),
            address: RefCell::new(url.to_string()),
            title: RefCell::default(),
            native: RefCell::default(),
            bounds: Cell::new(None),
            size: Cell::new(FIRST_SIZE),
            hidden_since: Cell::new(Instant::now()),
            locked: Cell::new(false),
            #[cfg(windows)]
            link: RefCell::default(),
            ready: watch::Sender::new(None),
        });
        let ready = page.ready.subscribe();
        PAGES.with_borrow_mut(|pages| pages.insert(key, page.clone()));
        native::start(&page, &url, profile_id);
        tauri::async_runtime::spawn(upkeep(parent.clone(), id));
        Ok((id, false, ready))
    })
    .await?;
    let outcome = tokio::time::timeout(OPEN_TIMEOUT, ready.wait_for(Option::is_some))
        .await
        .map_err(|_| FAILED.to_owned())
        .and_then(|value| value.map_err(|_| CLOSED.to_owned()))
        .and_then(|value| value.clone().unwrap_or(Err(FAILED.into())));
    let label = window.label().to_owned();
    on_main(&window, move || match outcome {
        Ok(agent) => {
            // The newest window shows the page. The Host already ended the others it knew.
            for other in remove(|page| page.scope == scope && page.window.label() != label) {
                other.emit("closed", "replaced");
            }
            let page = page(&(label, id)).ok_or(CLOSED)?;
            let address = page.address.borrow().clone();
            Ok(Opened {
                id,
                address,
                reused,
                agent,
            })
        }
        Err(error) => {
            remove(|page| page.key() == (label.clone(), id));
            Err(error)
        }
    })
    .await
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub(crate) struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[tauri::command]
pub(crate) async fn embedded_browser_layout(
    window: Window,
    id: Uuid,
    bounds: Option<Bounds>,
) -> Result<(), String> {
    with_page(&window, id, move |page| {
        if page.bounds.get().is_some() && bounds.is_none() {
            page.hidden_since.set(Instant::now());
        }
        page.bounds.set(bounds);
        if let Some(Bounds { width, height, .. }) = bounds {
            page.size.set((width.max(1), height.max(1)));
        }
        native::place(page)
    })
    .await
}

/// Address, reload and history act for the person, so they wait for an agent like a click does.
async fn as_person(
    window: &Window,
    id: Uuid,
    work: impl FnOnce(&Native) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    with_page(window, id, move |page| {
        if page.locked.get() {
            return Err(HELD.into());
        }
        work(&*page.native().ok_or(CLOSED)?)
    })
    .await
}

#[tauri::command]
pub(crate) async fn embedded_browser_navigate(
    window: Window,
    id: Uuid,
    address: String,
) -> Result<(), String> {
    let url = address::parse(&address)?;
    as_person(&window, id, move |native| native.load(url.as_str())).await
}

#[tauri::command]
pub(crate) async fn embedded_browser_reload(window: Window, id: Uuid) -> Result<(), String> {
    as_person(&window, id, |native| {
        native.view().reload().map_err(|_| FAILED.into())
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum HistoryDirection {
    Back,
    Forward,
}

#[tauri::command]
pub(crate) async fn embedded_browser_history(
    window: Window,
    id: Uuid,
    direction: HistoryDirection,
) -> Result<(), String> {
    as_person(&window, id, move |native| {
        match direction {
            HistoryDirection::Back => native.view().go_back(),
            HistoryDirection::Forward => native.view().go_forward(),
        }
        .map_err(|_| FAILED.into())
    })
    .await
}

#[tauri::command]
pub(crate) async fn embedded_browser_location(window: Window, id: Uuid) -> Result<String, String> {
    let address = with_page(&window, id, |page| {
        page.native()
            .ok_or(CLOSED)?
            .address()
            .ok_or_else(|| "EMBEDDED_ADDRESS: The page has no address".into())
    })
    .await?;
    Ok(address::parse(&address)?.into())
}

#[tauri::command]
pub(crate) async fn embedded_browser_close(window: Window, id: Uuid) -> Result<(), String> {
    let key = (window.label().to_owned(), id);
    on_main(&window, move || {
        remove(|page| page.key() == key);
        Ok(())
    })
    .await
}

/// The window closed or loads its interface again, so nothing shows its pages any more.
pub(crate) fn detach_window(label: &str) {
    remove(|page| page.window.label() == label);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_starts_below_an_opaque_title_bar_only() {
        assert_eq!(title_bar_inset(760.0, 732.0, false), 28.0);
        // The main window draws its own title bar, and full screen has none.
        assert_eq!(title_bar_inset(760.0, 732.0, true), 0.0);
        assert_eq!(title_bar_inset(760.0, 760.0, false), 0.0);
    }
}
