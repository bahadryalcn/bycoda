//! Limits what one crafted mail can make `mail-parser` do. The parser builds nested messages
//! without a depth limit, and both dropping them and copying encoded ones recurse once per
//! level; each copied level also holds its whole message. That can overflow the stack or use
//! up the memory, which ends the app. Nothing inside a nested message is shown, so the parser
//! never gets to see one: its type is changed before parsing. Encoded messages and digests
//! are covered too, because the parser opens them only for these types.
use mail_parser::parsers::MessageStream;
use mail_parser::{HeaderName, HeaderValue, Message as Parsed, MessageParser};
use std::borrow::Cow;

/// Longest `Content-Type` or `Content-Disposition` header that is read; some of the parser's
/// work on their parameters is quadratic.
const MAX_HEADER: usize = 4 * 1024;
/// Most of these headers in one mail.
const MAX_HEADERS: usize = 5_000;
/// Most multiparts in one mail. The parser may search the rest of the mail for each one.
const MAX_MULTIPARTS: usize = 100;

/// A message that is safe to parse: no part is a nested message, and the limits above hold.
pub(super) struct Flat<'a> {
    raw: Cow<'a, [u8]>,
    /// The end is missing, because of the byte limit of the fetch or one of the limits above.
    pub(super) cut: bool,
}

impl<'a> Flat<'a> {
    pub(super) fn new(mut raw: Cow<'a, [u8]>, cut: bool) -> Self {
        let limited = flatten(&mut raw);
        Flat {
            raw,
            cut: cut || limited,
        }
    }

    pub(super) fn raw(&self) -> &[u8] {
        &self.raw
    }

    /// Reads only the headers that bodies and attachments need; `threads::parse_headers`
    /// reads the others.
    pub(super) fn parse(&self) -> Option<Parsed<'_>> {
        MessageParser::new()
            .header_content_type(HeaderName::ContentType)
            .header_content_type(HeaderName::ContentDisposition)
            .header_raw(HeaderName::ContentTransferEncoding)
            .default_header_ignore()
            .parse(self.raw())
    }
}

/// Looks at everything the parser could read as one of the two headers, also in body text, so
/// that no boundary trick can hide one. Returns whether the message had to be cut.
fn flatten(raw: &mut Cow<'_, [u8]>) -> bool {
    let (mut headers, mut multiparts, mut start) = (0, 0, 0);
    while let Some(colon) = raw[start..].iter().position(|byte| *byte == b':') {
        let colon = start + colon;
        start = colon + 1;
        let is_type = ends_with_name(&raw[..colon], b"content-type");
        if !is_type && !ends_with_name(&raw[..colon], b"content-disposition") {
            continue;
        }
        let end = header_end(raw, start);
        let (nested, multipart) = match end {
            Some(end) if is_type => kind(&raw[start..end]),
            _ => (false, false),
        };
        headers += 1;
        multiparts += usize::from(multipart);
        if headers > MAX_HEADERS || multiparts > MAX_MULTIPARTS {
            match raw {
                Cow::Borrowed(bytes) => {
                    let whole = *bytes;
                    *bytes = &whole[..colon];
                }
                Cow::Owned(bytes) => bytes.truncate(colon),
            }
            return true;
        }
        match end {
            // Without its colon, the parser no longer sees this header.
            None => raw.to_mut()[colon] = b'_',
            // Without a slash there is no subtype, so the part is an ordinary file.
            Some(end) if nested => raw.to_mut()[start..end]
                .iter_mut()
                .filter(|byte| **byte == b'/')
                .for_each(|byte| *byte = b'-'),
            Some(_) => {}
        }
    }
    false
}

/// The parser ignores white space inside header names, and a name can follow a boundary on
/// the same line, so only the end is compared. Each scan stops at the previous colon.
fn ends_with_name(before: &[u8], name: &[u8]) -> bool {
    before
        .iter()
        .rev()
        .filter(|byte| !byte.is_ascii_whitespace())
        .map(u8::to_ascii_lowercase)
        .take(name.len())
        .eq(name.iter().rev().copied())
}

/// Where the header value ends: after the first line break that no space or tab follows.
/// `None` if it is longer than `MAX_HEADER`.
fn header_end(raw: &[u8], start: usize) -> Option<usize> {
    let limit = raw.len().min(start + MAX_HEADER);
    (start..limit)
        .find(|index| raw[*index] == b'\n' && !matches!(raw.get(index + 1), Some(b' ' | b'\t')))
        .map(|index| index + 1)
        .or((limit == raw.len()).then_some(limit))
}

/// Whether the parser would open the part as nested messages, and whether it is a multipart.
/// Uses the parser's own code, so both always read the type in the same way.
fn kind(value: &[u8]) -> (bool, bool) {
    let HeaderValue::ContentType(kind) = MessageStream::new(value).parse_content_type() else {
        return (false, false);
    };
    match (kind.ctype(), kind.subtype()) {
        ("message", Some("rfc822" | "global")) => (true, false),
        ("multipart", subtype) => (subtype == Some("digest"), true),
        _ => (false, false),
    }
}

#[cfg(test)]
#[path = "flat_tests.rs"]
mod tests;
