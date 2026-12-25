//! Email provider: IMAP (INBOX, read-only except `owner`) and SMTP replies over rustls.
mod config;
mod discover;
mod flat;
mod imap;
mod mime;
mod net;
mod outgoing;
pub(super) mod owner;
pub(super) mod previews;
mod repair;
mod smtp;
mod threads;

use super::types::{
    now_ms, Account, Attachment, EmailContent, MailDraft, Message, MessagePage, Provider, Secret,
    Thread,
};
use config::{Credential, EmailConfig};
pub(crate) use discover::discover_email_settings;
use imap::{parse_internal_date, Fetched, Imap};
use mail_parser::PartType;
use previews::{Folder, Previews};
use serde_json::Value;
use smtp::Smtp;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use threads::{Mailbox, Summary, HEADER_FIELDS};

/// Messages scanned for thread_messages and reply; list_threads scans min(limit * 4, this).
const SCAN_MAX: u32 = 400;
const VERIFY_DEADLINE: Duration = Duration::from_secs(60);
const OPERATION_DEADLINE: Duration = Duration::from_secs(120);
/// Messages fetched in full per conversation page.
const THREAD_PAGE_SIZE: usize = 50;
const MAX_MESSAGE_BYTES: u64 = 2 * 1024 * 1024;
/// Bytes of message bodies fetched per conversation page, well under the IMAP reader's
/// 96 MiB cap on one command's responses, so a page of large mails still loads.
const THREAD_PAGE_BYTES: u64 = 48 * 1024 * 1024;
/// Enough to reach the text behind the style block of most HTML-only newsletters.
const PREVIEW_BYTES: usize = 16 * 1024;
/// Second try for a mail whose HTML text starts after `PREVIEW_BYTES`.
const LONG_PREVIEW_BYTES: usize = 96 * 1024;
/// A cut mail whose preview has fewer characters gets the second try.
const SHORT_PREVIEW_CHARS: usize = 200;
/// Once the mails of one page or list have taken this long to parse, the rest are skipped.
/// This is a second limit: `Flat` already limits the work per mail. It is checked between
/// mails on the thread that parses them, so nothing keeps running afterwards.
const PARSE_TIME: Duration = Duration::from_secs(10);
/// More than a list row shows; the row cuts between graphemes, which this limit does not.
const PREVIEW_CHARS: usize = 320;
const MAX_BODY_CHARS: usize = 200_000;
/// Most attachments listed for one mail.
const MAX_ATTACHMENTS: usize = 200;
/// Bound the HTML and embedded image content sent to the renderer per page.
const EMAIL_CONTENT_PAGE_BYTES: usize = 2 * 1024 * 1024;

pub(crate) fn normalize_config(config: &Value) -> Result<Value, String> {
    Ok(EmailConfig::parse(config)?.to_value())
}

pub(crate) fn verify(config: &Value, secret: &mut Secret) -> Result<String, String> {
    let config = EmailConfig::parse(config)?;
    let credential = Credential::load(&config, secret)?;
    let deadline = Instant::now() + VERIFY_DEADLINE;
    let hint = config.sign_in_hint();
    let mut imap = Imap::connect(&config, deadline).map_err(incoming)?;
    imap.login(&credential, hint).map_err(incoming)?;
    imap.examine_inbox().map_err(incoming)?;
    imap.logout();
    let mut smtp = Smtp::connect(&config, deadline).map_err(outgoing)?;
    smtp.login(&credential, hint).map_err(outgoing)?;
    smtp.quit();
    Ok(config.address)
}

pub(crate) fn list_threads(
    account: &Account,
    secret: &mut Secret,
    limit: usize,
    previews_version: u64,
) -> Result<Vec<Thread>, String> {
    let window = (limit.saturating_mul(4) as u32).clamp(1, SCAN_MAX);
    let (config, mut imap) = signed_in(account, secret)?;
    let result = (|| {
        let scan = scan(&mut imap, window, Some(account), Some(previews_version))?;
        let groups: Vec<_> = threads::group(&scan.summaries)
            .into_iter()
            .take(limit)
            .collect();
        let newest: Vec<usize> = groups
            .iter()
            .filter_map(|group| group.members.last().copied())
            .collect();
        let folder = scan.uid_validity.map(|uid_validity| Folder {
            account_id: account.id.clone(),
            updated_at: account.updated_at,
            uid_validity,
        });
        let mut finished = folder
            .as_ref()
            .map(|folder| previews::cache().get(folder))
            .unwrap_or_default();
        let mut fetch = |command: &str| imap.fetch(command);
        let previews = load_previews(&mut fetch, &scan, &newest, &mut finished);
        if let Some(folder) = folder {
            previews::cache().put(folder, finished, previews_version);
        }
        owner::learn_actions(account, &mut imap);
        Ok(groups
            .iter()
            .map(|group| thread_view(account, &config, &scan.summaries, group, &previews))
            .collect())
    })();
    imap.logout();
    result.map_err(incoming)
}

pub(crate) fn thread_messages(
    account: &Account,
    secret: &mut Secret,
    thread_id: &str,
    before: Option<&str>,
) -> Result<MessagePage, String> {
    let before = match before {
        Some(cursor) => Some(cursor.parse::<u32>().map_err(|_| {
            "This conversation page is invalid. Reload the conversation.".to_string()
        })?),
        None => None,
    };
    let (config, mut imap) = signed_in(account, secret)?;
    let result = (|| {
        let scan = scan(&mut imap, SCAN_MAX, Some(account), None)?;
        let all = threads::members_of(&scan.summaries, thread_id);
        if all.is_empty() {
            return Err(gone());
        }
        let (members, earlier) = member_page(&scan.summaries, &all, before);
        if members.is_empty() {
            return Ok(MessagePage {
                messages: Vec::new(),
                earlier: None,
            });
        }
        let uids: Vec<u32> = members
            .iter()
            .map(|index| scan.summaries[*index].uid)
            .collect();
        let fetched = imap.fetch(&format!(
            "UID FETCH {} (UID INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.{MAX_MESSAGE_BYTES}>)",
            uid_set(&uids)
        ))?;
        let by_uid: HashMap<u32, &Fetched> = fetched
            .iter()
            .map(|message| (message.uid, message))
            .collect();
        let mails = members
            .iter()
            .filter_map(|index| {
                let summary = &scan.summaries[*index];
                Some((summary, *by_uid.get(&summary.uid)?))
            })
            .collect();
        Ok(MessagePage {
            messages: full_messages(&config, thread_id, mails, PARSE_TIME),
            earlier,
        })
    })();
    imap.logout();
    result.map_err(incoming)
}

/// One page of a thread's members (oldest first): the newest `THREAD_PAGE_SIZE` before the
/// member whose UID is `before`, fewer when their bodies would pass `THREAD_PAGE_BYTES`, with
/// the first member's UID as the cursor for the page before it.
/// A cursor that is no longer in the scanned window ends the history instead of failing.
fn member_page(
    summaries: &[Summary],
    members: &[usize],
    before: Option<u32>,
) -> (Vec<usize>, Option<String>) {
    let end = match before {
        None => members.len(),
        Some(uid) => members
            .iter()
            .position(|index| summaries[*index].uid == uid)
            .unwrap_or(0),
    };
    let mut start = end;
    let mut bytes = 0;
    while start > 0 && end - start < THREAD_PAGE_SIZE {
        // A body is fetched up to MAX_MESSAGE_BYTES; an unknown size counts as that much.
        let size = summaries[members[start - 1]]
            .size
            .map_or(MAX_MESSAGE_BYTES, |size| size.min(MAX_MESSAGE_BYTES));
        if start < end && bytes + size > THREAD_PAGE_BYTES {
            break;
        }
        bytes += size;
        start -= 1;
    }
    let earlier = (start > 0).then(|| summaries[members[start]].uid.to_string());
    (members[start..end].to_vec(), earlier)
}

/// Changes whenever previews are forgotten; read it before a list load starts.
pub(crate) fn previews_version() -> u64 {
    previews::cache().version()
}

/// Forgets the list previews of one account, or of all accounts.
pub(crate) fn forget_previews(account_id: Option<&str>) {
    previews::cache().forget(account_id);
}

pub(crate) fn send(
    account: &Account,
    secret: &mut Secret,
    thread_id: Option<&str>,
    body: &str,
    draft: &MailDraft,
) -> Result<Message, String> {
    let mut mail = outgoing::OutgoingMail::validate(draft)?;
    if thread_id.is_none() && mail.addresses().is_empty() {
        return Err("Enter at least one recipient.".into());
    }
    let config = EmailConfig::parse(&account.config)?;
    let credential = Credential::load(&config, secret)?;
    let deadline = Instant::now() + OPERATION_DEADLINE;
    let parent = if let Some(thread_id) = thread_id {
        let mut imap = Imap::connect(&config, deadline).map_err(incoming)?;
        let result = (|| {
            imap.login(&credential, config.sign_in_hint())?;
            let scan = scan(&mut imap, SCAN_MAX, None, None)?;
            let members = threads::members_of(&scan.summaries, thread_id);
            let own = |summary: &&Summary| is_own(&config, summary.from.as_ref());
            let parent = members
                .iter()
                .rev()
                .map(|index| &scan.summaries[*index])
                .find(|summary| !own(summary))
                .or_else(|| members.last().map(|index| &scan.summaries[*index]))
                .cloned();
            parent.ok_or_else(gone)
        })();
        imap.logout();
        Some(result.map_err(incoming)?)
    } else {
        None
    };
    if let Some(parent) = parent.as_ref().filter(|_| draft.to.is_none()) {
        mail.to = reply_recipients(parent)?;
    }
    let addresses = mail.addresses();
    if addresses.is_empty() || addresses.len() > 50 {
        return Err("Use between 1 and 50 recipients.".into());
    }
    let from = Mailbox {
        name: Some(config.display_name.clone()).filter(|name| !name.is_empty()),
        address: config.address.clone(),
    };
    let domain = config.address.rsplit('@').next().unwrap_or("localhost");
    let message_id = format!("{}@{domain}", uuid::Uuid::new_v4().simple());
    let in_reply_to = parent
        .as_ref()
        .and_then(|parent| parent.message_id.as_deref());
    let references = parent
        .as_ref()
        .map(|parent| mime::reply_references(&parent.references, in_reply_to))
        .unwrap_or_default();
    let default_subject = parent
        .as_ref()
        .map(|parent| mime::reply_subject(&parent.subject))
        .unwrap_or_default();
    let now = now_ms();
    let date = mime::rfc5322_date((now / 1000) as i64);
    let data = mime::build_reply(&mime::Reply {
        from: &from,
        to: &mail.to,
        cc: &mail.cc,
        subject: mail.subject.unwrap_or(&default_subject),
        in_reply_to,
        references: &references,
        message_id: &message_id,
        date: &date,
        body,
        html: mail.html,
        attachments: &mail.attachments,
    });
    let mut smtp = Smtp::connect(&config, deadline).map_err(outgoing)?;
    smtp.login(&credential, config.sign_in_hint())
        .map_err(outgoing)?;
    smtp.send(&config.address, &addresses, &data)
        .map_err(outgoing)?;
    smtp.quit();
    let id = threads::message_key(Some(&message_id), 0);
    let email_content = if mail.html.is_some() && data.len() as u64 <= MAX_MESSAGE_BYTES {
        let raw = repair::repair(&data, false);
        let mut remaining = EMAIL_CONTENT_PAGE_BYTES;
        raw.parse()
            .and_then(|parsed| mime::email_content(&parsed, &mut remaining))
    } else {
        None
    };
    Ok(Message {
        thread_id: thread_id.unwrap_or(&id).to_string(),
        id,
        author: from.label(),
        author_address: Some(config.address.clone()),
        body: body.to_string(),
        email_content,
        reply_to: Vec::new(),
        at: now,
        outbound: true,
        attachments: mail
            .attachments
            .into_iter()
            .map(|file| Attachment {
                name: file.filename,
                size: Some(file.bytes.len() as u64),
            })
            .collect(),
    })
}

fn incoming(error: String) -> String {
    format!("Incoming mail (IMAP): {error}")
}

fn outgoing(error: String) -> String {
    format!("Outgoing mail (SMTP): {error}")
}

fn gone() -> String {
    "This conversation is no longer in the inbox. Refresh the list.".into()
}

fn signed_in(account: &Account, secret: &mut Secret) -> Result<(EmailConfig, Imap), String> {
    let config = EmailConfig::parse(&account.config)?;
    let credential = Credential::load(&config, secret)?;
    let mut imap = Imap::connect(&config, Instant::now() + OPERATION_DEADLINE).map_err(incoming)?;
    // The scan opens INBOX (EXAMINE) itself.
    match imap.login(&credential, config.sign_in_hint()) {
        Ok(()) => Ok((config, imap)),
        Err(error) => {
            imap.logout();
            Err(incoming(error))
        }
    }
}

struct Scan {
    summaries: Vec<Summary>,
    /// Raw fetched header block per summary, reused for previews.
    headers: Vec<Vec<u8>>,
    uid_validity: Option<u32>,
}

/// Finish credential rotation before the long wait, outside the account store lock.
pub(super) fn prepare_watch(
    account: &Account,
    secret: &mut Secret,
) -> Result<Option<MailboxWatch>, String> {
    let (_, mut imap) = signed_in(account, secret)?;
    if !imap.has_capability("IDLE") {
        imap.logout();
        return Ok(None);
    }
    imap.examine_inbox()?;
    Ok(Some(MailboxWatch(imap)))
}

pub(super) struct MailboxWatch(Imap);

impl MailboxWatch {
    pub(super) fn socket(&self) -> Result<std::net::TcpStream, String> {
        self.0.cancellation_socket()
    }

    pub(super) fn wait(mut self) -> Result<bool, String> {
        self.0.wait_for_change()
    }
}

/// Always reconcile flags and membership in the requested window. Only headers are immutable.
fn read_window(
    start: u32,
    exists: u32,
    cached: &HashMap<u32, Fetched>,
    mut fetch: impl FnMut(&str) -> Result<Vec<Fetched>, String>,
) -> Result<Vec<Fetched>, String> {
    let fields =
        format!("(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})])");
    let full = format!("FETCH {start}:{exists} {fields}");
    if cached.is_empty() {
        return fetch(&full);
    }
    let mut rows = fetch(&format!("FETCH {start}:{exists} (UID FLAGS)"))?;
    rows.sort_unstable_by_key(|row| row.uid);
    if rows.len() != (exists - start + 1) as usize
        || rows.first().is_some_and(|row| row.uid == 0)
        || rows.windows(2).any(|pair| pair[0].uid == pair[1].uid)
    {
        return fetch(&full);
    }
    let missing: Vec<_> = rows
        .iter()
        .map(|row| row.uid)
        .filter(|uid| !cached.contains_key(uid))
        .collect();
    let mut fresh = HashMap::new();
    if !missing.is_empty() {
        for mail in fetch(&format!("UID FETCH {} {fields}", uid_set(&missing)))? {
            if mail.section("BODY[HEADER").is_some() {
                fresh.insert(mail.uid, mail);
            }
        }
    }
    for row in &mut rows {
        if let Some(mut header) = cached.get(&row.uid).cloned() {
            header.flags = std::mem::take(&mut row.flags);
            *row = header;
        } else if let Some(mail) = fresh.remove(&row.uid) {
            *row = mail;
        } else {
            return fetch(&full);
        }
    }
    Ok(rows)
}

/// Header scan of the newest `window` messages. EXAMINE + BODY.PEEK never set \Seen.
fn scan(
    imap: &mut Imap,
    window: u32,
    account: Option<&Account>,
    write_version: Option<u64>,
) -> Result<Scan, String> {
    let (exists, uid_validity) = imap.examine_inbox()?;
    if exists == 0 {
        return Ok(Scan {
            summaries: Vec::new(),
            headers: Vec::new(),
            uid_validity,
        });
    }
    let start = exists.saturating_sub(window.saturating_sub(1)).max(1);
    let scope = account
        .zip(uid_validity.filter(|id| *id != 0))
        .map(|(account, uid_validity)| Folder {
            account_id: account.id.clone(),
            updated_at: account.updated_at,
            uid_validity,
        });
    let cached = scope
        .as_ref()
        .map(|key| previews::cache().headers(key))
        .unwrap_or_default();
    let fetched = read_window(start, exists, &cached, |command| imap.fetch(command))?;
    if let Some((folder, version)) = scope.zip(write_version) {
        previews::cache().remember_headers(folder, &fetched, version);
    }
    let mut summaries = Vec::with_capacity(fetched.len());
    let mut headers = Vec::with_capacity(fetched.len());
    for message in fetched {
        let header = message.section("BODY[HEADER").unwrap_or_default();
        let header = threads::limit_fields(header);
        let header = repair::join_encoded_words(&header).into_owned();
        let internal = message
            .internal_date
            .as_deref()
            .and_then(parse_internal_date);
        let mut summary = threads::parse_headers(&header)
            .map(|parsed| threads::summarize(&parsed, message.uid, internal))
            .unwrap_or_else(|| Summary {
                uid: message.uid,
                at: internal
                    .filter(|secs| *secs > 0)
                    .map(|secs| secs as u64 * 1000)
                    .unwrap_or(0),
                ..Summary::default()
            });
        summary.seen = message.seen();
        summary.size = message.size;
        summaries.push(summary);
        headers.push(header);
    }
    Ok(Scan {
        summaries,
        headers,
        uid_validity,
    })
}

/// Short previews for the given summaries from the first bytes of their text. Best effort.
/// `finished` holds previews from earlier loads, which are not fetched again. Afterwards it
/// holds all finished previews of these summaries and no others, so it cannot keep growing.
fn load_previews(
    fetch: &mut dyn FnMut(&str) -> Result<Vec<Fetched>, String>,
    scan: &Scan,
    indexes: &[usize],
    finished: &mut Previews,
) -> Previews {
    let mut pending: HashMap<u32, &[u8]> = indexes
        .iter()
        .map(|index| (scan.summaries[*index].uid, scan.headers[*index].as_slice()))
        .collect();
    finished.retain(|uid, _| pending.remove(uid).is_some());
    let mut partial = Previews::new();
    let mut spent = Duration::ZERO;
    'limits: for limit in [PREVIEW_BYTES, LONG_PREVIEW_BYTES] {
        if pending.is_empty() {
            break;
        }
        let uids: Vec<u32> = pending.keys().copied().collect();
        let Ok(fetched) = fetch(&format!(
            "UID FETCH {} (UID BODY.PEEK[TEXT]<0.{limit}>)",
            uid_set(&uids)
        )) else {
            break;
        };
        let mut unfinished = HashMap::new();
        for message in &fetched {
            let (Some(header), Some(text)) =
                (pending.get(&message.uid), message.section("BODY[TEXT]"))
            else {
                continue;
            };
            if spent >= PARSE_TIME {
                break 'limits;
            }
            let started = Instant::now();
            let (preview, needs_more) = preview(header, text, limit);
            spent += started.elapsed();
            if needs_more && limit < LONG_PREVIEW_BYTES {
                partial.insert(message.uid, preview);
                unfinished.insert(message.uid, *header);
            } else {
                finished.insert(message.uid, preview);
            }
        }
        pending = unfinished;
    }
    partial.extend(finished.clone());
    // Without a preview, the list shows the subject.
    partial.retain(|_, preview| !preview.is_empty());
    partial
}

/// Preview of one message from its header block and the first `limit` bytes of its text, and
/// whether its HTML was cut before enough of its text.
fn preview(header: &[u8], text: &[u8], limit: usize) -> (String, bool) {
    let raw = [header, text].concat();
    let raw = repair::repair(&raw, text.len() >= limit);
    let Some(parsed) = raw.parse() else {
        return Default::default();
    };
    let preview = threads::preview_text(&mime::body_text(&parsed, raw.cut), PREVIEW_CHARS);
    let needs_more = raw.cut
        && preview.chars().count() < SHORT_PREVIEW_CHARS
        && matches!(parsed.parts.last(), Some(part) if matches!(part.body, PartType::Html(_)));
    (preview, needs_more)
}

fn uid_set(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

fn is_own(config: &EmailConfig, from: Option<&Mailbox>) -> bool {
    from.is_some_and(|mailbox| mailbox.address.eq_ignore_ascii_case(&config.address))
}

fn thread_view(
    account: &Account,
    config: &EmailConfig,
    summaries: &[Summary],
    group: &threads::Group,
    previews: &HashMap<u32, String>,
) -> Thread {
    let members: Vec<&Summary> = group
        .members
        .iter()
        .map(|index| &summaries[*index])
        .collect();
    let newest = group.newest(summaries);
    let title = members
        .iter()
        .map(|summary| summary.subject.as_str())
        .find(|subject| !subject.is_empty())
        .unwrap_or("(no subject)")
        .to_string();
    let mut participants: Vec<String> = Vec::new();
    for summary in &members {
        if let Some(from) = &summary.from {
            let label = from.label();
            if !is_own(config, Some(from))
                && !participants.contains(&label)
                && participants.len() < 10
            {
                participants.push(label);
            }
        }
    }
    if participants.is_empty() {
        let own = Mailbox {
            name: Some(config.display_name.clone()).filter(|name| !name.is_empty()),
            address: config.address.clone(),
        };
        participants.push(own.label());
    }
    Thread {
        id: group.id.clone(),
        account_id: account.id.clone(),
        provider: Provider::Email,
        title,
        participants,
        preview: previews
            .get(&newest.uid)
            .cloned()
            .unwrap_or_else(|| newest.subject.clone()),
        updated_at: newest.at,
        unread: members.iter().any(|summary| !summary.seen),
        url: None,
    }
}

/// The messages of one page, oldest first. The smallest are parsed first, so that large
/// crafted mails cannot keep ordinary ones from being shown.
fn full_messages(
    config: &EmailConfig,
    thread_id: &str,
    mut mails: Vec<(&Summary, &Fetched)>,
    time: Duration,
) -> Vec<Message> {
    mails.sort_by_key(|(_, fetched)| fetched.section("BODY[]").map_or(0, <[u8]>::len));
    let started = Instant::now();
    let mut formatted_budget = EMAIL_CONTENT_PAGE_BYTES;
    let mut messages: Vec<(u32, Message)> = mails
        .into_iter()
        .map(|(summary, fetched)| {
            let (body, attachments, email_content) = if started.elapsed() < time {
                content(summary, fetched, &mut formatted_budget)
            } else {
                let note =
                    "[This message is not shown because this conversation takes too long to read.]";
                (note.to_string(), Vec::new(), None)
            };
            let message =
                full_message(config, thread_id, summary, body, attachments, email_content);
            (summary.uid, message)
        })
        .collect();
    messages.sort_by_key(|(uid, message)| (message.at, *uid));
    messages.into_iter().map(|(_, message)| message).collect()
}

/// The readable text, attachments and optional rich MIME alternative.
fn content(
    summary: &Summary,
    fetched: &Fetched,
    formatted_budget: &mut usize,
) -> (String, Vec<Attachment>, Option<EmailContent>) {
    let raw = fetched.section("BODY[]").unwrap_or_default();
    let complete = fetched
        .size
        .or(summary.size)
        .is_some_and(|size| size <= MAX_MESSAGE_BYTES);
    let raw = repair::repair(raw, !complete);
    let parsed = raw.parse();
    let mut body = parsed
        .as_ref()
        .map(|parsed| mime::body_text(parsed, raw.cut))
        .unwrap_or_default();
    let mut attachments = parsed
        .as_ref()
        .map(|parsed| mime::attachments(parsed, !raw.cut))
        .unwrap_or_default();
    let long = body.chars().count() > MAX_BODY_CHARS;
    if long {
        body = body.chars().take(MAX_BODY_CHARS).collect::<String>() + "\n…";
    }
    let incomplete = raw.cut || raw.ignored || long || attachments.len() > MAX_ATTACHMENTS;
    if incomplete {
        body.push_str("\n\n[Only part of this message is shown.]");
    }
    attachments.truncate(MAX_ATTACHMENTS);
    let email_content = if incomplete {
        None
    } else {
        parsed
            .as_ref()
            .and_then(|parsed| mime::email_content(parsed, formatted_budget))
    };
    (body, attachments, email_content)
}

fn full_message(
    config: &EmailConfig,
    thread_id: &str,
    summary: &Summary,
    body: String,
    attachments: Vec<Attachment>,
    email_content: Option<EmailContent>,
) -> Message {
    Message {
        id: threads::message_key(summary.message_id.as_deref(), summary.uid),
        thread_id: thread_id.to_string(),
        author: summary
            .from
            .as_ref()
            .map(Mailbox::label)
            .unwrap_or_else(|| "Unknown sender".into()),
        author_address: summary.from.as_ref().map(|from| from.address.clone()),
        body,
        email_content,
        reply_to: reply_recipients(summary)
            .unwrap_or_default()
            .into_iter()
            .map(|mailbox| mailbox.address)
            .collect(),
        at: summary.at,
        outbound: is_own(config, summary.from.as_ref()),
        attachments,
    }
}

/// Reply-To, else From, de-duplicated and checked so no address can inject SMTP commands.
fn reply_recipients(parent: &Summary) -> Result<Vec<Mailbox>, String> {
    let candidates = if parent.reply_to.is_empty() {
        parent.from.iter().cloned().collect::<Vec<_>>()
    } else {
        parent.reply_to.clone()
    };
    let mut recipients: Vec<Mailbox> = Vec::new();
    for mailbox in candidates {
        if !config::valid_address(&mailbox.address) {
            continue;
        }
        if !recipients
            .iter()
            .any(|existing| existing.address.eq_ignore_ascii_case(&mailbox.address))
        {
            recipients.push(mailbox);
        }
    }
    if recipients.is_empty() {
        return Err("This conversation has no address to reply to.".into());
    }
    Ok(recipients)
}

#[cfg(test)]
#[path = "email_tests.rs"]
mod tests;
