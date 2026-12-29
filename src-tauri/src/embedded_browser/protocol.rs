//! Messages between a native page and this computer's Host. The Host drives the page through
//! DevTools commands; this file decides which of them may reach the engine.

use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};

/// Every DevTools event the Host's automation listens to. WebView2 offers no wildcard.
pub(super) const EVENTS: &[&str] = &[
    "DOM.attributeModified",
    "DOM.attributeRemoved",
    "DOM.characterDataModified",
    "DOM.childNodeInserted",
    "DOM.childNodeRemoved",
    "DOM.documentUpdated",
    "DOM.shadowRootPopped",
    "DOM.shadowRootPushed",
    "Fetch.authRequired",
    "Fetch.requestPaused",
    "Inspector.targetCrashed",
    "Inspector.targetReloadedAfterCrash",
    "Inspector.workerScriptLoaded",
    "Log.entryAdded",
    "Network.loadingFailed",
    "Network.loadingFinished",
    "Network.requestServedFromCache",
    "Network.requestWillBeSent",
    "Network.requestWillBeSentExtraInfo",
    "Network.responseReceived",
    "Network.responseReceivedExtraInfo",
    "Network.webSocketClosed",
    "Network.webSocketCreated",
    "Network.webSocketFrameError",
    "Network.webSocketFrameReceived",
    "Network.webSocketFrameSent",
    "Network.webSocketHandshakeResponseReceived",
    "Network.webSocketWillSendHandshakeRequest",
    "Page.fileChooserOpened",
    "Page.frameAttached",
    "Page.frameDetached",
    "Page.frameNavigated",
    "Page.frameRequestedNavigation",
    "Page.javascriptDialogClosed",
    "Page.javascriptDialogOpening",
    "Page.lifecycleEvent",
    "Page.navigatedWithinDocument",
    "Page.screencastFrame",
    "Page.windowOpen",
    "Runtime.bindingCalled",
    "Runtime.consoleAPICalled",
    "Runtime.exceptionThrown",
    "Runtime.executionContextCreated",
    "Runtime.executionContextDestroyed",
    "Runtime.executionContextsCleared",
    "Target.attachedToTarget",
    "Target.detachedFromTarget",
];

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Profile {
    /// In memory, for this page only.
    Private,
    /// Its own folder on disk.
    Persistent { id: uuid::Uuid },
}

#[derive(Debug, Clone)]
pub(super) struct OpenPage {
    pub(super) profile: Profile,
    pub(super) profile_id: Option<String>,
    pub(super) url: Option<String>,
    pub(super) address: Option<String>,
    pub(super) downloads: Option<String>,
    /// The owner's persistent profiles, when the Host named them.
    pub(super) persistent_ids: Option<Vec<uuid::Uuid>>,
}

#[derive(Debug)]
pub(super) struct Command {
    pub(super) id: u64,
    pub(super) method: String,
    pub(super) params: String,
    pub(super) session: String,
}

#[derive(Debug)]
pub(super) enum HostMessage {
    Open(OpenPage),
    Command(Command),
    Navigate(String),
    Lock(bool),
    /// Where files go from now on; a page that outlived a connection learns it this way.
    Downloads(String),
    CancelDownload(String),
    Close(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw<'a> {
    r#type: String,
    id: Option<u64>,
    method: Option<String>,
    #[serde(borrow)]
    params: Option<&'a RawValue>,
    session_id: Option<String>,
    profile: Option<Profile>,
    profile_id: Option<String>,
    url: Option<String>,
    address: Option<String>,
    downloads: Option<String>,
    persistent_ids: Option<Vec<uuid::Uuid>>,
    locked: Option<bool>,
    guid: Option<String>,
    reason: Option<String>,
}

impl HostMessage {
    pub(super) fn parse(text: &str) -> Option<Self> {
        let raw: Raw = serde_json::from_str(text).ok()?;
        Some(match raw.r#type.as_str() {
            "open" => Self::Open(OpenPage {
                profile: raw.profile?,
                profile_id: raw.profile_id,
                url: raw.url,
                address: raw.address,
                downloads: Some(raw.downloads?),
                persistent_ids: raw.persistent_ids,
            }),
            "cdp" => Self::Command(Command {
                id: raw.id?,
                method: raw.method?,
                params: raw.params.map_or("{}", RawValue::get).to_owned(),
                session: raw.session_id.unwrap_or_default(),
            }),
            "navigate" => Self::Navigate(raw.url?),
            "lock" => Self::Lock(raw.locked?),
            "downloads" => Self::Downloads(raw.downloads?),
            "cancelDownload" => Self::CancelDownload(raw.guid?),
            "close" => Self::Close(raw.reason?),
            _ => return None,
        })
    }
}

/// Every page of a profile folder shares one browser process, and the engine lets any of them see
/// and attach to the others. The Host may only ever reach the page this connection was made for.
pub(super) fn command_allowed(command: &Command, own_target: &str) -> bool {
    match command.method.as_str() {
        "Target.attachToTarget" => serde_json::from_str::<Value>(&command.params)
            .is_ok_and(|params| !own_target.is_empty() && params["targetId"] == own_target),
        "Target.detachFromTarget" => true,
        "Target.setAutoAttach" => !command.session.is_empty(),
        method if method.starts_with("Target.") || method.starts_with("Browser.") => false,
        // These reach the folder's common cookie store, not the store of a private page.
        "Storage.getCookies" | "Storage.setCookies" | "Storage.clearCookies" => false,
        // Without a session a command would change the engine's own hold on the page.
        _ => !command.session.is_empty(),
    }
}

/// `params` and `result` come from the engine as JSON text and are passed on unparsed.
pub(super) fn event(method: &str, params: &str, session: &str) -> String {
    format!(
        r#"{{"type":"event","method":{},"sessionId":{},"params":{params}}}"#,
        json!(method),
        json!(session)
    )
}

pub(super) fn result(id: u64, outcome: Result<&str, &str>) -> String {
    match outcome {
        Ok(result) => {
            let result = if result.is_empty() { "{}" } else { result };
            format!(r#"{{"type":"result","id":{id},"result":{result}}}"#)
        }
        Err(message) => {
            json!({"type": "result", "id": id, "error": {"message": message}}).to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(method: &str, params: &str, session: &str) -> Command {
        Command {
            id: 1,
            method: method.into(),
            params: params.into(),
            session: session.into(),
        }
    }

    #[test]
    fn reaches_only_the_page_of_this_connection() {
        let own = r#"{"targetId":"OWN","flatten":true}"#;
        assert!(command_allowed(
            &command("Target.attachToTarget", own, ""),
            "OWN"
        ));
        assert!(command_allowed(
            &command("Page.navigate", "{}", "S1"),
            "OWN"
        ));
        assert!(command_allowed(
            &command("Target.setAutoAttach", "{}", "S1"),
            "OWN"
        ));
        for refused in [
            command("Target.attachToTarget", r#"{"targetId":"OTHER"}"#, ""),
            command("Target.attachToTarget", r#"{"targetId":"OTHER"}"#, "S1"),
            command("Target.attachToTarget", "{}", ""),
            command("Target.getTargets", "{}", "S1"),
            command("Target.createTarget", "{}", "S1"),
            command("Target.closeTarget", own, "S1"),
            command("Browser.close", "{}", "S1"),
            command("Browser.setDownloadBehavior", "{}", "S1"),
            command("Storage.getCookies", "{}", "S1"),
            command("Runtime.evaluate", "{}", ""),
        ] {
            assert!(!command_allowed(&refused, "OWN"), "{refused:?}");
        }
        // Before the engine named the page there is nothing to attach to.
        assert!(!command_allowed(
            &command("Target.attachToTarget", r#"{"targetId":""}"#, ""),
            ""
        ));
    }

    #[test]
    fn reads_host_messages_and_ignores_incomplete_ones() {
        let Some(HostMessage::Command(read)) = HostMessage::parse(
            r#"{"type":"cdp","id":7,"method":"A.b","params":{"x":[1, 2]},"sessionId":"S"}"#,
        ) else {
            panic!("command");
        };
        assert_eq!(
            (read.id, read.params.as_str(), read.session.as_str()),
            (7, r#"{"x":[1, 2]}"#, "S")
        );
        let id = uuid::Uuid::new_v4();
        let Some(HostMessage::Open(open)) = HostMessage::parse(&format!(
            r#"{{"type":"open","profile":{{"kind":"persistent","id":"{id}"}},"downloads":"d","persistentIds":["{id}"]}}"#
        )) else {
            panic!("open");
        };
        assert_eq!(open.profile, Profile::Persistent { id });
        assert_eq!(open.persistent_ids, Some(vec![id]));
        for broken in [
            "",
            "[]",
            r#"{"type":"cdp","id":1}"#,
            r#"{"type":"open","profile":{"kind":"persistent","id":"../x"},"downloads":"d"}"#,
            r#"{"type":"lock"}"#,
            r#"{"type":"unknown"}"#,
        ] {
            assert!(HostMessage::parse(broken).is_none(), "{broken}");
        }
    }

    #[test]
    fn frames_engine_json_without_changing_it() {
        let framed: Value =
            serde_json::from_str(&event("Page.a", r#"{"text":"a\"b"}"#, "S")).unwrap();
        assert_eq!(framed["params"]["text"], "a\"b");
        assert_eq!(framed["sessionId"], "S");
        let framed: Value = serde_json::from_str(&result(3, Ok(""))).unwrap();
        assert_eq!(framed["result"], json!({}));
        let framed: Value = serde_json::from_str(&result(3, Err("bad \"x\""))).unwrap();
        assert_eq!(framed["error"]["message"], "bad \"x\"");
    }
}
