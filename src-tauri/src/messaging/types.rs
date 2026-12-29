use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Provider-owned secret fields (password, bot token, OAuth tokens). Never sent to the UI.
pub(crate) type Secret = Map<String, Value>;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Email,
    Slack,
    Discord,
    Teams,
}

/// Stored, non-secret account record.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub provider: Provider,
    pub label: String,
    pub identity: String,
    pub config: Value,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub id: String,
    pub provider: Provider,
    pub label: String,
    pub identity: String,
    pub config: Value,
    pub connected: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveAccountInput {
    pub id: Option<String>,
    pub provider: Provider,
    pub label: Option<String>,
    #[serde(default)]
    pub config: Value,
    pub secret: Option<Secret>,
    pub auth_handle: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MailDraft {
    pub to: Option<Vec<String>>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: Option<String>,
    pub html: Option<String>,
    pub attachments: Vec<MailAttachment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAttachment {
    pub filename: String,
    pub content_type: String,
    pub base64: String,
    pub content_id: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub account_id: String,
    pub provider: Provider,
    pub title: String,
    pub participants: Vec<String>,
    pub preview: String,
    /// Milliseconds since the Unix epoch.
    pub updated_at: u64,
    pub unread: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// Thread listing result with an optional partial-refresh warning alongside healthy rows.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadList {
    pub threads: Vec<Thread>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// Owner changes an account's provider can make. Reads never perform any of them.
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountActions {
    pub mark_read: bool,
    pub archive: bool,
    /// The provider reports where archived messages went, so they can be moved back.
    pub undo_archive: bool,
}

/// A conversation the owner acts on, up to the newest message the owner could see.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ThreadTarget {
    pub thread_id: String,
    /// Milliseconds since the Unix epoch; messages after it are left alone.
    pub through: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveResult {
    pub thread_ids: Vec<String>,
    /// Passed back to undo this archive; absent when it cannot be reversed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmailInlineImage {
    pub content_id: String,
    pub data_url: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmailContent {
    /// Untrusted MIME alternative. The renderer projects only approved elements and attributes.
    pub html: String,
    pub inline_images: Vec<EmailInlineImage>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub thread_id: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_address: Option<String>,
    /// Readable native extraction, also used as the plain-text fallback for email.
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_content: Option<EmailContent>,
    /// Addresses a reply to this mail goes to, shown before the owner confirms one.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub reply_to: Vec<String>,
    /// Milliseconds since the Unix epoch.
    pub at: u64,
    pub outbound: bool,
    pub attachments: Vec<Attachment>,
}

/// One page of a conversation, oldest first. `earlier` is the provider's opaque cursor to
/// pass back as `before` for the page of older messages; absent when nothing older is left.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MessagePage {
    pub messages: Vec<Message>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub earlier: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    pub handle: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
    pub message: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DevicePoll {
    /// "pending" | "done" | "expired" | "denied"
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}
