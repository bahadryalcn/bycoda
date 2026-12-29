//! The WebKit page. WebKit offers no DevTools connection, so only the person uses it and an agent
//! keeps its page on the Host browser. It is always private: stored sign-ins stay with the Host.

#[path = "navigation.rs"]
mod navigation;

use super::*;
use serde_json::{json, Value};
use tauri::AppHandle;
use wry::{WebView, WebViewExtMacOS};

pub(super) const SUPPORTED: bool = true;

pub(super) struct Native {
    view: WebView,
    _navigation: objc2::rc::Retained<navigation::PageNavigation>,
}

impl Native {
    pub(super) fn view(&self) -> &WebView {
        &self.view
    }

    pub(super) fn load(&self, url: &str) -> Result<(), String> {
        self.view.load_url(url).map_err(|_| FAILED.into())
    }

    pub(super) fn address(&self) -> Option<String> {
        navigation::address(&self.view)
    }

    pub(super) fn profile_id(&self) -> Option<&str> {
        None
    }
}

/// A stored profile, asked for or set as the owner's default, needs the Host browser.
pub(super) async fn check_profile(
    app: &AppHandle,
    id: Option<String>,
    url: &Url,
) -> Result<(), String> {
    if let Some(id) = id {
        return if id == "isolated" {
            Ok(())
        } else {
            Err(PROFILE.into())
        };
    }
    // The Host applies the same split between a page under development and any other page.
    let default = match url.host_str() {
        Some("localhost" | "127.0.0.1" | "[::1]") => "developmentProfileId",
        _ => "defaultProfileId",
    };
    let app = app.clone();
    let settings = tauri::async_runtime::spawn_blocking(move || {
        crate::remote::local_host_call(&app, "browser.profiles.list", json!({}))
    })
    .await
    .map_err(|_| FAILED)?;
    match settings {
        Ok(settings) if settings[default] != Value::Null => Err(PROFILE.into()),
        _ => Ok(()),
    }
}

pub(super) fn start(page: &Rc<Page>, url: &Url, _profile_id: Option<String>) {
    let native = build(page, url).map(|native| {
        page.native.replace(Some(Rc::new(native)));
        false
    });
    page.ready.send_replace(Some(native));
}

fn build(page: &Rc<Page>, url: &Url) -> Result<Native, String> {
    let view = configure(WebViewBuilder::new(), page)
        .with_incognito(true)
        .with_visible(false)
        .with_download_started_handler(|_, _| false)
        .build_as_child(&page.window)
        .map_err(|_| FAILED)?;
    let on = |handle: fn(&Page, String)| -> Box<dyn Fn(String)> {
        let page = Rc::downgrade(page);
        Box::new(move |value| {
            if let Some(page) = page.upgrade() {
                handle(&page, value);
            }
        })
    };
    let admit = Rc::downgrade(page);
    let navigation = navigation::attach(
        &view,
        navigation::Rules {
            admit: Box::new(move |address| {
                admit.upgrade().is_some_and(|page| {
                    let allowed = page.admit(&address);
                    if allowed && address != "about:blank" {
                        page.moved(&address);
                    }
                    allowed
                })
            }),
            download: on(|page, address| page.blocked("download", &address)),
            failed: on(|page, reason| page.emit("failed", reason)),
            crashed: on(|page, _| page.emit("crashed", ())),
        },
    )
    .ok_or(FAILED)?;
    let native = Native {
        view,
        _navigation: navigation,
    };
    // Attach and retain the delegate before the first navigation so immediate provisional load
    // failures are reported rather than dropped.
    native.load(url.as_str())?;
    Ok(native)
}

fn page_top(view: &WebView) -> i32 {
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

pub(super) fn place(page: &Rc<Page>) -> Result<(), String> {
    let Some(native) = page.native() else {
        return Ok(());
    };
    let view = &native.view;
    let placed = match page.bounds.get() {
        Some(at) => view
            .set_bounds(Rect {
                position: PhysicalPosition::new(at.x, at.y + page_top(view)).into(),
                ..page.rect()
            })
            .and_then(|()| view.set_visible(true)),
        None => view.set_visible(false),
    };
    placed.map_err(|_| FAILED.into())
}

pub(super) fn title_changed(_page: &Page, _title: &str) {}

/// No Host knows this page, so the desktop ends it when it stays hidden.
pub(super) fn watched(_page: &Page) -> bool {
    false
}

pub(super) fn rest(_page: &Rc<Page>) {}
