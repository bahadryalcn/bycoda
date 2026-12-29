//! Platforms without a native page. `embedded_browser_open` refuses before anything here runs.

use super::*;
use tauri::AppHandle;
use wry::WebView;

pub(super) const SUPPORTED: bool = false;

pub(super) enum Native {}

impl Native {
    pub(super) fn view(&self) -> &WebView {
        match *self {}
    }
    pub(super) fn load(&self, _url: &str) -> Result<(), String> {
        match *self {}
    }
    pub(super) fn address(&self) -> Option<String> {
        match *self {}
    }
    pub(super) fn profile_id(&self) -> Option<&str> {
        match *self {}
    }
}

pub(super) async fn check_profile(
    _app: &AppHandle,
    _id: Option<String>,
    _url: &Url,
) -> Result<(), String> {
    Ok(())
}
pub(super) fn start(_page: &Rc<Page>, _url: &Url, _profile_id: Option<String>) {}
pub(super) fn place(_page: &Rc<Page>) -> Result<(), String> {
    Ok(())
}
pub(super) fn title_changed(_page: &Page, _title: &str) {}
pub(super) fn watched(_page: &Page) -> bool {
    false
}
pub(super) fn rest(_page: &Rc<Page>) {}
