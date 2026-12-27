//! macOS navigation rules of a local preview. wry's own delegate reports an address without its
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
    pub(super) failed: Box<dyn Fn()>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Rules]
    pub(super) struct PreviewNavigation;

    unsafe impl NSObjectProtocol for PreviewNavigation {}

    unsafe impl WKNavigationDelegate for PreviewNavigation {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_action(
            &self,
            _view: &WKWebView,
            action: &WKNavigationAction,
            decide: &Block<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            let allow = unsafe {
                if action.shouldPerformDownload() {
                    false
                } else {
                    // Without a target frame the page asks for a new window, which has its own handler.
                    match action.targetFrame() {
                        Some(frame) if frame.isMainFrame() => action
                            .request()
                            .URL()
                            .and_then(|url| url.absoluteString())
                            .is_some_and(|address| (self.ivars().admit)(address.to_string())),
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
            _view: &WKWebView,
            response: &WKNavigationResponse,
            decide: &Block<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            // A type WebKit cannot show would become a download, which previews refuse.
            decide.call((if unsafe { response.canShowMIMEType() } {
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
                (self.ivars().failed)();
            }
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn process_ended(&self, _view: &WKWebView) {
            (self.ivars().failed)();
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
pub(super) fn attach(view: &WebView, rules: Rules) -> Option<Retained<PreviewNavigation>> {
    let main = MainThreadMarker::new()?;
    let delegate = PreviewNavigation::alloc(main).set_ivars(rules);
    let delegate: Retained<PreviewNavigation> = unsafe { msg_send![super(delegate), init] };
    unsafe {
        view.webview()
            .setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    }
    Some(delegate)
}

/// wry unwraps the address, which is empty until a first load succeeds.
pub(super) fn address(view: &WebView) -> Option<String> {
    let url = unsafe { view.webview().URL() }?;
    Some(url.absoluteString()?.to_string())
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
