//! macOS navigation rules of a native page. wry's own delegate reports an address without its
//! frame, so it cannot tell an embedded frame from the page, and it drops load failures.

use block2::Block;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject};
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSError, NSObjectProtocol};
use objc2_web_kit::{
    WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate,
    WKNavigationResponse, WKNavigationResponsePolicy, WKWebView,
};
use wry::{WebView, WebViewExtMacOS};

pub(super) struct Rules {
    /// Decides about a new page address. Embedded frames never reach it.
    pub(super) admit: Box<dyn Fn(String) -> bool>,
    /// A refused download, with the address of the file or of the page that opened it.
    pub(super) download: Box<dyn Fn(String)>,
    pub(super) failed: Box<dyn Fn(String)>,
    pub(super) crashed: Box<dyn Fn(String)>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Rules]
    pub(super) struct PageNavigation;

    unsafe impl NSObjectProtocol for PageNavigation {}

    unsafe impl WKNavigationDelegate for PageNavigation {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_action(
            &self,
            _view: &WKWebView,
            action: &WKNavigationAction,
            decide: &Block<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            let allow = unsafe {
                let address = || {
                    action
                        .request()
                        .URL()
                        .and_then(|url| url.absoluteString())
                        .map(|address| address.to_string())
                };
                if action.shouldPerformDownload() {
                    (self.ivars().download)(address().unwrap_or_default());
                    false
                } else {
                    // Without a target frame the page asks for a new window, which has its own handler.
                    match action.targetFrame() {
                        Some(frame) if frame.isMainFrame() => {
                            address().is_some_and(|address| (self.ivars().admit)(address))
                        }
                        _ => true,
                    }
                }
            };
            decide.call((if allow {
                WKNavigationActionPolicy::Allow
            } else {
                WKNavigationActionPolicy::Cancel
            },));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_response(
            &self,
            view: &WKWebView,
            response: &WKNavigationResponse,
            decide: &Block<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            // A type WebKit cannot show would become a download, which this page refuses.
            let shown = unsafe { response.canShowMIMEType() };
            if !shown && unsafe { response.isForMainFrame() } {
                (self.ivars().download)(view_address(view).unwrap_or_default());
            }
            decide.call((if shown {
                WKNavigationResponsePolicy::Allow
            } else {
                WKNavigationResponsePolicy::Cancel
            },));
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn load_failed(
            &self,
            _view: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            if is_load_failure(&error.domain().to_string(), error.code()) {
                (self.ivars().failed)(load_failure(error.code()).into());
            }
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn process_ended(&self, _view: &WKWebView) {
            (self.ivars().crashed)(String::new());
        }
    }
);

/// A replaced load is cancelled and a refused one is interrupted; neither is a broken page.
fn is_load_failure(domain: &str, code: isize) -> bool {
    !matches!(
        (domain, code),
        ("NSURLErrorDomain", -999) | ("WebKitErrorDomain", 102)
    )
}

/// WebKit keeps only a weak reference, so the caller holds the result as long as the view.
pub(super) fn attach(view: &WebView, rules: Rules) -> Option<Retained<PageNavigation>> {
    let main = MainThreadMarker::new()?;
    let delegate = PageNavigation::alloc(main).set_ivars(rules);
    let delegate: Retained<PageNavigation> = unsafe { msg_send![super(delegate), init] };
    unsafe {
        view.webview()
            .setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    }
    Some(delegate)
}

/// wry unwraps the address, which is empty until a first load succeeds.
pub(super) fn address(view: &WebView) -> Option<String> {
    view_address(&view.webview())
}

fn view_address(view: &WKWebView) -> Option<String> {
    let url = unsafe { view.URL() }?;
    Some(url.absoluteString()?.to_string())
}

/// The same reasons the Windows page gives.
fn load_failure(code: isize) -> &'static str {
    match code {
        -1003 | -1006 => "name-not-resolved",
        -1001 => "timeout",
        -1004 => "cannot-connect",
        -1005 | -1009 => "disconnected",
        -1206..=-1200 => "certificate",
        _ => "load",
    }
}

#[cfg(test)]
mod tests {
    use super::is_load_failure;

    #[test]
    fn only_a_broken_load_is_reported() {
        assert!(is_load_failure("NSURLErrorDomain", -1004));
        // A port WebKit refuses to use.
        assert!(is_load_failure("WebKitErrorDomain", 103));
        assert!(!is_load_failure("NSURLErrorDomain", -999));
        assert!(!is_load_failure("WebKitErrorDomain", 102));
    }
}
