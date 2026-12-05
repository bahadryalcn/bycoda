//! Limits what one crafted mail can make `mail-parser` do. The parser builds nested messages
//! without a depth limit, and both dropping them and copying encoded ones recurse once per
//! level; each copied level also holds its whole message. That can overflow the stack or use
//! up the memory, which ends the app. Nothing inside a nested message is shown, so the parser
//! never gets to see one: its type is changed before parsing. Encoded messages and digests
//! are covered too, because the parser opens them only for these types.
use mail_parser::parsers::MessageStream;
use mail_parser::{HeaderName, HeaderValue, Message as Parsed, MessageParser};
use std::borrow::Cow;

/// Most parts in one mail, because each one takes memory even if it is empty. A mail is cut
/// to this number only when it has more than `SPARE_PARTS` too many. `repair` can add up to
/// one closing delimiter per multipart, and these must not cause another cut.
const MAX_PARTS: usize = 10_000;
const SPARE_PARTS: usize = 2 * MAX_MULTIPARTS;
/// The headers that decide how the parser reads a part.
const NAMES: [&[u8]; 3] = [
    b"content-type",
    b"content-disposition",
    b"content-transfer-encoding",
];
/// Longest such header that is read; some of the parser's work on parameters is quadratic.
const MAX_HEADER: usize = 4 * 1024;
/// Most bytes of these headers in one mail. Headers that overlap in crafted text count in
/// full each time, because each one is read in full.
const MAX_HEADER_BYTES: usize = 256 * 1024;
/// Most of these headers in one mail. For each base64 part, the parser reserves memory for
/// the rest of the mail.
const MAX_HEADERS: usize = 2_000;
/// Most multiparts in one mail.
const MAX_MULTIPARTS: usize = 100;
/// Most bytes searched for boundaries that may be missing. The parser can search the rest of
/// the mail for each multipart, so each one counts with everything after it.
const MAX_SEARCHED: usize = 32 * 1024 * 1024;
/// Longest boundary that is used (RFC 2046 allows 70). The parser can compare the whole
/// boundary at every `--`.
const MAX_BOUNDARY: usize = 128;

/// A message that is safe to parse: no part is a nested message, and the limits above hold.
pub(super) struct Flat<'a> {
    raw: Cow<'a, [u8]>,
    /// The end is missing, because of the byte limit of the fetch or one of the limits above.
    pub(super) cut: bool,
    /// A header was over a limit and is not used, so raw source may be shown.
    pub(super) ignored: bool,
}

impl<'a> Flat<'a> {
    pub(super) fn new(mut raw: Cow<'a, [u8]>, cut: bool) -> Self {
        let work = flatten(&mut raw);
        Flat {
            raw,
            cut: cut || work.is_over(),
            ignored: work.ignored,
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
            .header_raw(HeaderName::ContentId)
            .default_header_ignore()
            .parse(self.raw())
    }
}

/// What the parser may have to do for one mail. The mail is cut before the header that goes
/// over a limit, so neither we nor the parser read that header.
#[derive(Default)]
struct Work {
    headers: usize,
    header_bytes: usize,
    multiparts: usize,
    searched: usize,
    too_many_parts: bool,
    ignored: bool,
}

impl Work {
    fn is_over(&self) -> bool {
        self.headers > MAX_HEADERS
            || self.header_bytes > MAX_HEADER_BYTES
            || self.multiparts > MAX_MULTIPARTS
            || self.searched > MAX_SEARCHED
            || self.too_many_parts
    }
}

enum Kind {
    Part,
    /// With the first byte of its boundary.
    Multipart(Option<u8>),
    /// The parser would open the part as nested messages.
    Nested,
    /// A multipart whose boundary is too long.
    LongBoundary,
}

/// The message was cut if the work is over a limit.
fn flatten(raw: &mut Cow<'_, [u8]>) -> Work {
    let mut boundary_starts = [false; 256];
    let mut work = limit_headers(raw, &mut boundary_starts);
    if let Some(end) = parts_end(raw, &boundary_starts) {
        cut_at(raw, end);
        work.too_many_parts = true;
    }
    work
}

fn cut_at(raw: &mut Cow<'_, [u8]>, end: usize) {
    match raw {
        Cow::Borrowed(bytes) => {
            let whole = *bytes;
            *bytes = &whole[..end];
        }
        Cow::Owned(bytes) => bytes.truncate(end),
    }
}

/// Where to cut a mail with too many parts. The headers of each part end with a line break
/// after its delimiter, so a mail cannot have more parts than lines with a possible delimiter,
/// plus the message itself. Checking only the first byte of the boundaries keeps this one pass.
fn parts_end(raw: &[u8], boundary_starts: &[bool; 256]) -> Option<usize> {
    let (mut lines, mut offset, mut end) = (0, 0, 0);
    for line in raw.split_inclusive(|byte| *byte == b'\n') {
        let possible = line
            .windows(3)
            .any(|bytes| bytes.starts_with(b"--") && boundary_starts[usize::from(bytes[2])]);
        if possible {
            lines += 1;
            if lines == MAX_PARTS {
                end = offset;
            }
            if lines >= MAX_PARTS + SPARE_PARTS {
                return Some(end);
            }
        }
        offset += line.len();
    }
    None
}

/// Looks at everything the parser could read as one of these headers, also in body text, so
/// that no boundary trick can hide one. Marks the first byte of each boundary it finds.
fn limit_headers(raw: &mut Cow<'_, [u8]>, boundary_starts: &mut [bool; 256]) -> Work {
    let mut work = Work::default();
    let mut start = 0;
    while let Some(colon) = raw[start..].iter().position(|byte| *byte == b':') {
        let colon = start + colon;
        start = colon + 1;
        let Some(name) = NAMES
            .iter()
            .position(|name| ends_with_name(&raw[..colon], name))
        else {
            continue;
        };
        let end = header_end(raw, start);
        work.headers += 1;
        work.header_bytes += end.map_or(MAX_HEADER, |end| end - start);
        let kind = match end {
            Some(end) if name == 0 && !work.is_over() => kind(&raw[start..end]),
            _ => Kind::Part,
        };
        if let Kind::Multipart(first) = &kind {
            work.multiparts += 1;
            work.searched += raw.len() - start;
            if let Some(first) = first {
                boundary_starts[usize::from(*first)] = true;
            }
        }
        if work.is_over() {
            cut_at(raw, colon);
            return work;
        }
        match (end, kind) {
            // Without its colon, the parser no longer sees this header. Removing the slash is
            // not enough for a long boundary: a plain `multipart` type also uses it.
            (None, _) | (_, Kind::LongBoundary) => {
                raw.to_mut()[colon] = b'_';
                work.ignored = true;
            }
            // Without a slash there is no subtype, so the part is an ordinary file.
            (Some(end), Kind::Nested) => raw.to_mut()[start..end]
                .iter_mut()
                .filter(|byte| **byte == b'/')
                .for_each(|byte| *byte = b'-'),
            _ => {}
        }
    }
    work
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

/// Uses the parser's own code, so both always read the type and boundary in the same way.
fn kind(value: &[u8]) -> Kind {
    let HeaderValue::ContentType(kind) = MessageStream::new(value).parse_content_type() else {
        return Kind::Part;
    };
    match (kind.ctype(), kind.subtype()) {
        ("message", Some("rfc822" | "global")) | ("multipart", Some("digest")) => Kind::Nested,
        ("multipart", _) => match kind.attribute("boundary") {
            Some(boundary) if boundary.len() > MAX_BOUNDARY => Kind::LongBoundary,
            boundary => Kind::Multipart(boundary.and_then(|text| text.bytes().next())),
        },
        _ => Kind::Part,
    }
}

#[cfg(test)]
#[path = "flat_tests.rs"]
mod tests;
