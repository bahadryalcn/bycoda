//! Plain-text extraction from parsed mail and RFC 5322 reply construction.
use super::threads::{is_link, Mailbox};
use crate::messaging::types::{Attachment, EmailContent, EmailInlineImage};
use base64::Engine as _;
use mail_parser::decoders::{charsets::map::charset_decoder, html::add_html_token};
use mail_parser::{Message as Parsed, MessagePart, MimeHeaders, PartType};
use std::io::Cursor;

/// Longest `&name;` (without the `;`) the entity table knows, rounded up.
const MAX_ENTITY: usize = 34;
/// Most letters and digits of a plain text part that may leave out some of the HTML part.
const MAX_STUB: usize = 160;
const MAX_HTML_BYTES: usize = 256 * 1024;
const MAX_INLINE_IMAGE_BYTES: usize = 256 * 1024;
const MAX_INLINE_IMAGES: usize = 8;
const MAX_INLINE_DIMENSION: u32 = 2048;

/// Converts HTML to readable plain text: drops scripts, styles and comments, decodes
/// entities and keeps block structure as line breaks. Never returns markup. The work must
/// stay linear: one mail can hold 2 MiB of crafted HTML.
pub(super) fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut rest = html;
    let mut pre = 0usize;
    let mut link: Option<(usize, Option<String>)> = None;
    let mut balanced = true;
    while !rest.is_empty() {
        let Some(open) = rest.find('<') else {
            push_text(&mut out, rest, pre > 0);
            break;
        };
        push_text(&mut out, &rest[..open], pre > 0);
        rest = &rest[open..];
        if let Some(after) = rest.strip_prefix("<!--") {
            rest = after.find("-->").map(|end| &after[end + 3..]).unwrap_or("");
            continue;
        }
        // As in HTML, `<` is text unless a tag name, `/`, `!` or `?` follows it.
        if !rest[1..].starts_with(|c: char| c.is_ascii_alphabetic() || "/!?".contains(c)) {
            push_text(&mut out, "<", pre > 0);
            rest = &rest[1..];
            continue;
        }
        // An unbalanced quote must not swallow the rest; a tag that never ends was cut off.
        // The quote-aware search reads to the end when it fails, so it may fail only once.
        let quoted_end = if balanced { tag_end(rest) } else { None };
        balanced = quoted_end.is_some();
        let Some(close) = quoted_end.or_else(|| rest.find('>')) else {
            break;
        };
        let tag = &rest[1..close];
        rest = &rest[close + 1..];
        let closing = tag.starts_with('/');
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        match name.as_str() {
            // Not `head`: HTML lets its end tag be left out. Nothing else in it is text.
            "script" | "style" | "title" | "template" | "noscript" if !closing => {
                let end_tag = format!("</{name}");
                rest = find_ci(rest, &end_tag)
                    .map(|index| {
                        let after = &rest[index..];
                        after.find('>').map(|gt| &after[gt + 1..]).unwrap_or("")
                    })
                    .unwrap_or("");
            }
            "br" => out.push('\n'),
            "p" | "div" | "tr" | "table" | "ul" | "ol" | "h1" | "h2" | "h3" | "h4" | "h5"
            | "h6" | "blockquote" | "section" | "article" | "header" | "footer" | "dl" | "dt"
            | "dd" => {
                newline(&mut out);
            }
            "hr" => {
                newline(&mut out);
                out.push_str("---\n");
            }
            "li" if !closing => {
                newline(&mut out);
                out.push_str("- ");
            }
            "td" | "th" if !closing => {
                if !out.ends_with(['\n', ' ']) && !out.is_empty() {
                    out.push(' ');
                }
            }
            "pre" => {
                newline(&mut out);
                pre = if closing {
                    pre.saturating_sub(1)
                } else {
                    pre + 1
                };
            }
            // As in HTML, links do not nest: a new one ends the open one.
            "a" => {
                close_link(&mut out, link.take());
                if !closing {
                    let href = attribute(tag, "href").map(|href| decode_entities(&href));
                    link = Some((out.len(), href));
                }
            }
            "img" if !closing => {
                if let Some(alt) = attribute(tag, "alt").filter(|alt| !alt.trim().is_empty()) {
                    push_text(&mut out, &alt, false);
                }
            }
            _ => {}
        }
    }
    close_link(&mut out, link);
    tidy(&out)
}

/// Appends ` <url>` after link text when the text does not already show the URL.
fn close_link(out: &mut String, link: Option<(usize, Option<String>)>) {
    let Some((start, Some(href))) = link else {
        return;
    };
    let href = href.trim().to_string();
    if !(href.starts_with("http://") || href.starts_with("https://")) {
        return;
    }
    let text = out.get(start..).unwrap_or("");
    if text.trim().is_empty() {
        out.push_str(&href);
    } else if !text.contains(&href) {
        out.push_str(&format!(" <{href}>"));
    }
}

fn tag_end(input: &str) -> Option<usize> {
    let mut quote = None;
    for (index, c) in input.char_indices().skip(1) {
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => return Some(index),
            _ => {}
        }
    }
    None
}

/// Finds an end tag such as `</style` without copying the rest of the mail.
fn find_ci(haystack: &str, end_tag: &str) -> Option<usize> {
    haystack
        .match_indices("</")
        .map(|(index, _)| index)
        .find(|index| {
            haystack
                .as_bytes()
                .get(*index..*index + end_tag.len())
                .is_some_and(|found| found.eq_ignore_ascii_case(end_tag.as_bytes()))
        })
}

fn attribute(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut search = 0;
    while let Some(found) = lower[search..].find(name) {
        let start = search + found;
        search = start + name.len();
        let boundary = start == 0 || lower.as_bytes()[start - 1].is_ascii_whitespace();
        let after = lower[search..].trim_start();
        if !boundary || !after.starts_with('=') {
            continue;
        }
        let value_start = tag.len() - after.len() + 1;
        let value = tag[value_start..].trim_start();
        return Some(match value.chars().next() {
            Some(q @ ('"' | '\'')) => value[1..].split(q).next().unwrap_or("").to_string(),
            _ => value
                .split(|c: char| c.is_whitespace() || c == '>')
                .next()
                .unwrap_or("")
                .to_string(),
        });
    }
    None
}

fn newline(out: &mut String) {
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn push_text(out: &mut String, raw: &str, preformatted: bool) {
    let decoded = decode_entities(raw);
    if preformatted {
        out.push_str(&decoded);
        return;
    }
    for c in decoded.chars() {
        if c.is_whitespace() && c != '\u{a0}' {
            if !out.is_empty() && !out.ends_with([' ', '\n']) {
                out.push(' ');
            }
        } else {
            out.push(if c == '\u{a0}' { ' ' } else { c });
        }
    }
}

/// Trims each line and collapses runs of blank lines to one.
fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut blank = 0;
    for line in text.lines() {
        let line = line.trim_end_matches([' ', '\t']);
        if line.chars().all(invisible) {
            blank += 1;
            if blank > 1 {
                continue;
            }
            out.push('\n');
            continue;
        }
        blank = 0;
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

pub(super) fn decode_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let end = rest[1..]
            .find(|c: char| c == ';' || c == '&' || c.is_whitespace())
            .map(|i| i + 1);
        let decoded = end
            .filter(|end| rest.as_bytes().get(*end) == Some(&b';') && *end <= MAX_ENTITY)
            .and_then(|end| entity(&rest[1..end]).map(|c| (c, end)));
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn entity(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        // HTML reads these control codes as windows-1252, so `&#146;` is a closing quote.
        if let Ok(byte @ 0x80..=0x9f) = u8::try_from(code) {
            return charset_decoder(b"windows-1252")?(&[byte]).chars().next();
        }
        return char::from_u32(code).filter(|c| *c != '\0');
    }
    if name.is_empty() || !name.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return None;
    }
    // An unknown entity comes back unchanged, so it is longer than one character.
    let mut decoded = String::new();
    add_html_token(&mut decoded, format!("&{name};").as_bytes(), false);
    let mut chars = decoded.chars();
    let first = chars.next();
    first.filter(|_| chars.next().is_none())
}

/// Whitespace and the zero-width filler newsletters use to pad their preview text.
pub(super) fn invisible(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '\u{ad}' | '\u{34f}' | '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}'
        )
}

/// Drops a character whose bytes were only partly received.
fn without_cut_char(text: &str) -> &str {
    text.trim_end().trim_end_matches('\u{fffd}')
}

/// Drops a tag opener or entity that was only partly received.
fn without_cut_markup(html: &str) -> &str {
    let html = html.trim_end_matches('<');
    match html.rfind('&') {
        Some(start)
            if html.len() - start <= MAX_ENTITY
                && html[start + 1..]
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'#') =>
        {
            &html[..start]
        }
        _ => html,
    }
}

/// The readable body: text/plain parts, else HTML converted to text. A short plain text comes
/// with the HTML text unless one of them has all of the other. `cut` marks a message fetched
/// only up to a limit.
pub(super) fn body_text(parsed: &Parsed, cut: bool) -> String {
    let mut text = join_texts(parsed.text_bodies(), cut);
    if letters(&text).chars().count() <= MAX_STUB {
        text = with_html(text, join_texts(parsed.html_bodies(), cut));
    }
    text.trim_end().to_string()
}

/// Carries complete HTML parts separately from the plain-text fallback. The caller
/// shares the remaining IPC budget across a page of messages.
pub(super) fn email_content(parsed: &Parsed, remaining: &mut usize) -> Option<EmailContent> {
    let mut html = String::new();
    for part in parsed.html_bodies() {
        if let PartType::Html(text) = &part.body {
            if html.len() + text.len() + 1 > MAX_HTML_BYTES.min(*remaining) {
                return None;
            }
            html.push_str(text);
            html.push('\n');
        }
    }
    if html.trim().is_empty() {
        return None;
    }
    *remaining -= html.len();
    let inline_images = parsed
        .attachments()
        .filter_map(|part| inline_image(part, remaining))
        .take(MAX_INLINE_IMAGES)
        .collect();
    Some(EmailContent {
        html,
        inline_images,
    })
}

fn inline_image(part: &MessagePart, remaining: &mut usize) -> Option<EmailInlineImage> {
    let content_id = part
        .content_id()?
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>');
    if content_id.is_empty() || content_id.len() > 255 {
        return None;
    }
    let (PartType::Binary(bytes) | PartType::InlineBinary(bytes)) = &part.body else {
        return None;
    };
    if bytes.len() > MAX_INLINE_IMAGE_BYTES
        || part
            .content_disposition()
            .is_some_and(|disposition| disposition.is_attachment())
    {
        return None;
    }
    let format = image::guess_format(bytes).ok()?;
    let mime = match format {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::Jpeg => "image/jpeg",
        image::ImageFormat::WebP => "image/webp",
        image::ImageFormat::Gif => "image/gif",
        _ => return None,
    };
    let data_url_size = bytes.len().div_ceil(3) * 4 + mime.len() + 13;
    if data_url_size + content_id.len() > *remaining {
        return None;
    }
    let mut reader = image::ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_INLINE_DIMENSION);
    limits.max_image_height = Some(MAX_INLINE_DIMENSION);
    limits.max_alloc = Some(32 * 1024 * 1024);
    reader.limits(limits);
    reader.into_dimensions().ok()?;
    *remaining -= data_url_size + content_id.len();
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(EmailInlineImage {
        content_id: content_id.into(),
        data_url: format!("data:{mime};base64,{data}"),
    })
}

fn join_texts<'a>(parts: impl Iterator<Item = &'a MessagePart<'a>>, cut: bool) -> String {
    parts
        .filter_map(|part| part_text(part, cut))
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn part_text(part: &MessagePart, cut: bool) -> Option<String> {
    match &part.body {
        PartType::Text(text) if cut => Some(without_cut_char(text).replace("\r\n", "\n")),
        PartType::Text(text) => Some(text.replace("\r\n", "\n")),
        PartType::Html(html) if cut => {
            Some(html_to_text(without_cut_markup(without_cut_char(html))))
        }
        PartType::Html(html) => Some(html_to_text(html)),
        _ => None,
    }
}

/// Shows both texts unless one has all of the other. A repeated line is better than a hidden
/// order number, code, link or emoji. A blank text is always part of the other.
fn with_html(plain: String, html: String) -> String {
    if has_all(&plain, &html) {
        plain
    } else if has_all(&html, &plain) {
        html
    } else {
        format!("{}\n\n{html}", plain.trim_end())
    }
}

/// Whether `text` has all of `part`, in one piece. One search for the whole part: one per
/// line or link would be quadratic.
fn has_all(text: &str, part: &str) -> bool {
    let part_words = words(part);
    if part_words.trim().is_empty() {
        // Only punctuation, such as `:)`, or nothing at all.
        return text.contains(part.trim());
    }
    words(text).contains(&part_words)
}

/// Where the next word with a link starts. Outlook writes `label<link>` without a space.
fn link_start(word: &str) -> Option<usize> {
    word.match_indices('<').map(|(at, _)| at).find(|at| {
        let target = &word[at + 1..];
        ["http://", "https://", "mailto:"]
            .iter()
            .any(|scheme| target.starts_with(scheme))
    })
}

/// Splits `label<link>rest` at the link, and after its `>`.
fn split_links(mut word: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        if word.is_empty() {
            return None;
        }
        let end = match link_start(word) {
            Some(0) => word.find('>').map_or(word.len(), |end| end + 1),
            Some(start) => start,
            None => word.len(),
        };
        let (part, rest) = word.split_at(end);
        word = rest;
        Some(part)
    })
}

/// `<mailto:…>` that only repeats the address before it. One with more, such as a subject, stays.
fn repeats_address(word: &str, before: &str) -> bool {
    let edges = |c: char| !c.is_alphanumeric();
    word.strip_prefix("<mailto:")
        .and_then(|rest| rest.strip_suffix('>'))
        .is_some_and(|address| {
            !address.is_empty() && address.eq_ignore_ascii_case(before.trim_matches(edges))
        })
}

/// Words in lower case without punctuation, between single spaces. Links and emoji stay. What
/// Outlook adds to its plain text, `[cid:…]` and a repeated `<mailto:…>`, does not.
fn words(text: &str) -> String {
    let mut out = String::from(" ");
    let mut before = "";
    for word in text.split_whitespace().flat_map(split_links) {
        let added = repeats_address(word, before)
            || word
                .strip_prefix("[cid:")
                .and_then(|rest| rest.strip_suffix(']'))
                .is_some_and(|id| !id.contains(['[', ']']));
        before = word;
        if added {
            continue;
        }
        let start = out.len();
        if is_link(word) {
            let opening = ['<', '(', '['];
            let closing = ['>', ')', ']', '.', ','];
            out.push_str(word.trim_start_matches(opening).trim_end_matches(closing));
        } else {
            out.extend(
                word.chars()
                    .filter(|c| c.is_alphanumeric() || !(c.is_ascii() || invisible(*c)))
                    .flat_map(char::to_lowercase),
            );
        }
        if out.len() > start {
            out.push(' ');
        }
    }
    out
}

/// Lower-case letters and digits without links, to compare texts with different formatting.
fn letters(text: &str) -> String {
    text.split_whitespace()
        .filter(|word| !is_link(word))
        .flat_map(str::chars)
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// A nested message or digest, which `Flat` keeps closed under these type names.
fn is_nested(part: &MessagePart) -> bool {
    part.content_type().is_some_and(|kind| {
        matches!(
            kind.ctype(),
            "message-rfc822" | "message-global" | "multipart-digest"
        )
    })
}

/// Attachment names and decoded sizes; sizes only when the message was fetched whole.
pub(super) fn attachments(parsed: &Parsed, complete: bool) -> Vec<Attachment> {
    parsed
        .attachments()
        .filter(|part| !is_nested(part) || part.attachment_name().is_some())
        .map(|part| Attachment {
            name: part
                .attachment_name()
                .map(str::to_string)
                .unwrap_or_else(|| "attachment".to_string()),
            size: complete.then(|| part.len() as u64),
        })
        .collect()
}

/// Replaces control-character runs with one space so header values cannot inject new lines.
fn header_safe(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        if !c.is_control() {
            out.push(c);
        } else if !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.trim().to_string()
}

/// RFC 2047 encoded words (UTF-8, base64), each at most 75 characters.
fn encode_words(value: &str) -> String {
    let mut words = Vec::new();
    let mut chunk = String::new();
    for c in value.chars() {
        if chunk.len() + c.len_utf8() > 45 {
            words.push(std::mem::take(&mut chunk));
        }
        chunk.push(c);
    }
    if !chunk.is_empty() {
        words.push(chunk);
    }
    words
        .iter()
        .map(|word| {
            format!(
                "=?UTF-8?B?{}?=",
                base64::engine::general_purpose::STANDARD.encode(word)
            )
        })
        .collect::<Vec<_>>()
        .join("\r\n ")
}

/// Unstructured header text (Subject): ASCII as is, otherwise encoded words.
pub(super) fn encode_text(value: &str) -> String {
    let value = header_safe(value);
    if value.is_ascii() && value.len() <= 900 {
        value
    } else {
        encode_words(&value)
    }
}

/// `Name <address>` with the display name quoted or encoded as needed.
pub(super) fn format_mailbox(mailbox: &Mailbox) -> String {
    let address = header_safe(&mailbox.address);
    let Some(name) = mailbox
        .name
        .as_deref()
        .map(header_safe)
        .filter(|name| !name.is_empty())
    else {
        return format!("<{address}>");
    };
    if !name.is_ascii() {
        return format!("{} <{address}>", encode_words(&name));
    }
    let atom = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == ' ' || "!#$%&'*+-/=?^_`{|}~".contains(c));
    if atom {
        format!("{name} <{address}>")
    } else {
        format!(
            "\"{}\" <{address}>",
            name.replace('\\', "\\\\").replace('"', "\\\"")
        )
    }
}

/// `Re: subject` without stacking prefixes.
pub(super) fn reply_subject(subject: &str) -> String {
    let subject = subject.trim();
    let lower = subject.to_ascii_lowercase();
    if lower.starts_with("re:") || lower.starts_with("re[") || lower.starts_with("re :") {
        return subject.to_string();
    }
    if subject.is_empty() {
        "Re:".to_string()
    } else {
        format!("Re: {subject}")
    }
}

/// References for a reply: the parent's chain plus the parent, capped to keep the first id.
pub(super) fn reply_references(
    parent_references: &[String],
    parent_id: Option<&str>,
) -> Vec<String> {
    let mut references: Vec<String> = parent_references.to_vec();
    if let Some(id) = parent_id {
        if !references.iter().any(|existing| existing == id) {
            references.push(id.to_string());
        }
    }
    if references.len() > 20 {
        let first = references[0].clone();
        let tail = references.split_off(references.len() - 19);
        references = std::iter::once(first).chain(tail).collect();
    }
    references
}

/// RFC 5322 date for a Unix time in UTC.
pub(super) fn rfc5322_date(unix_secs: i64) -> String {
    let date = time::OffsetDateTime::from_unix_timestamp(unix_secs)
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    const DAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    format!(
        "{}, {:02} {} {} {:02}:{:02}:{:02} +0000",
        DAYS[date.weekday().number_days_from_monday() as usize],
        date.day(),
        MONTHS[date.month() as usize - 1],
        date.year(),
        date.hour(),
        date.minute(),
        date.second()
    )
}

pub(super) struct Reply<'a> {
    pub from: &'a Mailbox,
    pub to: &'a [Mailbox],
    pub cc: &'a [Mailbox],
    pub subject: &'a str,
    pub in_reply_to: Option<&'a str>,
    pub references: &'a [String],
    pub message_id: &'a str,
    pub date: &'a str,
    pub body: &'a str,
    pub html: Option<&'a str>,
    pub attachments: &'a [super::outgoing::ValidatedAttachment],
}

/// Builds the reply as CRLF text; the body is 7bit when plain ASCII, else base64 UTF-8.
pub(super) fn build_reply(reply: &Reply) -> Vec<u8> {
    let mut out = String::new();
    let mut header = |name: &str, value: &str| {
        out.push_str(name);
        out.push_str(": ");
        out.push_str(value);
        out.push_str("\r\n");
    };
    header("Date", reply.date);
    header("From", &format_mailbox(reply.from));
    for (name, mailboxes) in [("To", reply.to), ("Cc", reply.cc)] {
        if !mailboxes.is_empty() {
            header(
                name,
                &mailboxes
                    .iter()
                    .map(format_mailbox)
                    .collect::<Vec<_>>()
                    .join(",\r\n "),
            );
        }
    }
    header("Subject", &encode_text(reply.subject));
    header(
        "Message-ID",
        &format!("<{}>", header_safe(reply.message_id)),
    );
    if let Some(parent) = reply.in_reply_to {
        header("In-Reply-To", &format!("<{}>", header_safe(parent)));
    }
    if !reply.references.is_empty() {
        let refs: Vec<String> = reply
            .references
            .iter()
            .map(|id| format!("<{}>", header_safe(id)))
            .collect();
        header("References", &refs.join("\r\n "));
    }
    header("MIME-Version", "1.0");
    let (inline, files): (Vec<_>, Vec<_>) = reply
        .attachments
        .iter()
        .partition(|file| file.content_id.is_some());
    let mixed = (!files.is_empty()).then(|| start_multipart(&mut out, "mixed"));
    if let Some(boundary) = &mixed {
        part(&mut out, boundary);
    }
    if let Some(html) = reply.html {
        let alternative = start_multipart(&mut out, "alternative");
        part(&mut out, &alternative);
        plain_part(&mut out, reply.body);
        part(&mut out, &alternative);
        let related = (!inline.is_empty()).then(|| start_multipart(&mut out, "related"));
        if let Some(boundary) = &related {
            part(&mut out, boundary);
        }
        out.push_str("Content-Type: text/html; charset=utf-8\r\n");
        base64_part(&mut out, html.as_bytes());
        if let Some(boundary) = &related {
            for file in inline {
                part(&mut out, boundary);
                file_part(&mut out, file);
            }
            end_multipart(&mut out, boundary);
        }
        end_multipart(&mut out, &alternative);
    } else {
        plain_part(&mut out, reply.body);
    }
    if let Some(boundary) = &mixed {
        for file in files {
            part(&mut out, boundary);
            file_part(&mut out, file);
        }
        end_multipart(&mut out, boundary);
    }
    out.into_bytes()
}

fn start_multipart(out: &mut String, subtype: &str) -> String {
    let boundary = format!("bycoda-{}", uuid::Uuid::new_v4().simple());
    out.push_str(&format!(
        "Content-Type: multipart/{subtype}; boundary=\"{boundary}\"\r\n\r\n"
    ));
    boundary
}

fn part(out: &mut String, boundary: &str) {
    out.push_str(&format!("--{boundary}\r\n"));
}

fn end_multipart(out: &mut String, boundary: &str) {
    out.push_str(&format!("--{boundary}--\r\n"));
}

fn file_part(out: &mut String, file: &super::outgoing::ValidatedAttachment) {
    use std::fmt::Write as _;

    let (disposition, content_id) = file
        .content_id
        .as_deref()
        .map_or(("attachment", String::new()), |id| {
            ("inline", format!("Content-ID: <{id}>\r\n"))
        });
    let mut filename = String::new();
    for byte in file.filename.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._".contains(&byte) {
            filename.push(byte as char);
        } else {
            let _ = write!(filename, "%{byte:02X}");
        }
    }
    out.push_str(&format!(
        "Content-Type: {}\r\n{content_id}Content-Disposition: {disposition};\r\n filename*=UTF-8''{filename}\r\n",
        file.content_type
    ));
    base64_part(out, &file.bytes);
}

fn plain_part(out: &mut String, body: &str) {
    out.push_str("Content-Type: text/plain; charset=utf-8\r\n");
    let body = body.replace("\r\n", "\n").replace('\r', "\n");
    let seven_bit = body
        .bytes()
        .all(|byte| matches!(byte, b'\t' | b'\n' | b' '..=b'~'))
        && body.lines().all(|line| line.len() <= 990);
    if seven_bit {
        out.push_str("Content-Transfer-Encoding: 7bit\r\n\r\n");
        out.push_str(&body.replace('\n', "\r\n"));
    } else {
        base64_part(out, body.replace('\n', "\r\n").as_bytes());
    }
    if !out.ends_with("\r\n") {
        out.push_str("\r\n");
    }
}

fn base64_part(out: &mut String, bytes: &[u8]) {
    out.push_str("Content-Transfer-Encoding: base64\r\n\r\n");
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    for line in encoded.as_bytes().chunks(76) {
        out.push_str(std::str::from_utf8(line).unwrap_or_default());
        out.push_str("\r\n");
    }
}

#[cfg(test)]
#[path = "mime_tests.rs"]
mod tests;
