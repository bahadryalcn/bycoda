//! Makes incomplete or slightly malformed mail decodable. `mail-parser` returns a part's still
//! encoded bytes when its closing boundary is missing (every cut preview, some senders) or
//! when its quoted-printable or base64 data is invalid, so both are fixed before parsing.
use mail_parser::{Encoding, Message as Parsed, MessageParser, MessagePart, MimeHeaders, PartType};
use std::borrow::Cow;
use std::ops::Range;

/// Byte ranges of a message and what replaces them.
type Edits = Vec<(Range<usize>, Vec<u8>)>;

/// Returns `raw` ready for the parser. `cut` marks a message fetched only up to a byte limit.
pub(super) fn repair(raw: &[u8], cut: bool) -> Cow<'_, [u8]> {
    let mut message = Cow::Borrowed(if cut { without_cut_tail(raw) } else { raw });
    // Boundaries first: without them the parser cannot tell where a damaged part ends.
    let passes: [fn(&[u8], &Parsed, &mut Edits); 2] = [boundary_edits, part_edits];
    for find in passes {
        let mut edits = Edits::new();
        if let Some(parsed) = MessageParser::default().parse(&*message) {
            find(&message, &parsed, &mut edits);
        }
        if !edits.is_empty() {
            message = Cow::Owned(apply(&message, edits));
        }
    }
    message
}

fn apply(raw: &[u8], mut edits: Edits) -> Vec<u8> {
    edits.sort_by_key(|(range, _)| range.start);
    let mut out = Vec::with_capacity(raw.len() + 256);
    let mut position = 0;
    for (range, replacement) in edits {
        if range.start < position {
            continue;
        }
        out.extend_from_slice(&raw[position..range.start]);
        out.extend_from_slice(&replacement);
        position = range.end;
    }
    out.extend_from_slice(&raw[position..]);
    out
}

/// Drops a half-received delimiter line or quoted-printable escape (`=`, `=C`) at the end.
fn without_cut_tail(raw: &[u8]) -> &[u8] {
    let line = raw
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map_or(0, |index| index + 1);
    if raw[line..].starts_with(b"--") || raw[line..] == *b"-" {
        return &raw[..line];
    }
    match raw {
        [head @ .., b'='] => head,
        [head @ .., b'=', digit] if digit.is_ascii_hexdigit() => head,
        _ => raw,
    }
}

/// Calls `visit` for every part whose offsets refer to the fetched bytes; parts inside a
/// transfer-encoded message do not.
fn visit_parts(parsed: &Parsed, visit: &mut dyn FnMut(&MessagePart)) {
    for part in &parsed.parts {
        visit(part);
        if let (PartType::Message(nested), Encoding::None) = (&part.body, part.encoding) {
            visit_parts(nested, visit);
        }
    }
}

/// Ends every multipart that started but has no closing delimiter.
fn boundary_edits(raw: &[u8], parsed: &Parsed, edits: &mut Edits) {
    let mut declared: Vec<(usize, Vec<u8>)> = Vec::new();
    visit_parts(parsed, &mut |part| {
        let boundary = part
            .content_type()
            .filter(|content_type| content_type.ctype().eq_ignore_ascii_case("multipart"))
            .and_then(|content_type| content_type.attribute("boundary"))
            .filter(|boundary| !boundary.is_empty());
        if let Some(boundary) = boundary {
            declared.push((part.offset_body as usize, boundary.as_bytes().to_vec()));
        }
    });
    declared.sort_by_key(|(start, _)| *start);
    let mut declared = declared.into_iter().peekable();
    // Enclosing multiparts, outermost first, and whether their first delimiter was seen.
    let mut open: Vec<(Vec<u8>, bool)> = Vec::new();
    let mut offset = 0;
    for line in raw.split_inclusive(|byte| *byte == b'\n') {
        while let Some((_, boundary)) = declared.next_if(|(start, _)| *start <= offset) {
            open.push((boundary, false));
        }
        if let Some(delimiter) = line.strip_prefix(b"--").map(<[u8]>::trim_ascii_end) {
            let find = |name: &[u8]| open.iter().rposition(|(boundary, _)| boundary == name);
            let next = find(delimiter);
            let last = delimiter.strip_suffix(b"--").and_then(find);
            if let Some(index) = next.or(last) {
                // An outer delimiter also ends every multipart inside it.
                let missing = closing(open.drain(index + 1..));
                if !missing.is_empty() {
                    edits.push((offset..offset, missing));
                }
                if next.is_some() {
                    open[index].1 = true;
                } else {
                    open.pop();
                }
            }
        }
        offset += line.len();
    }
    let missing = closing(open.drain(..));
    if !missing.is_empty() {
        // The blank line also ends part headers that were cut off.
        let end = [&b"\r\n\r\n"[..], &missing[..]].concat();
        edits.push((raw.len()..raw.len(), end));
    }
}

/// Closing delimiters of the multiparts that started, innermost first.
fn closing(open: impl DoubleEndedIterator<Item = (Vec<u8>, bool)>) -> Vec<u8> {
    open.rev()
        .filter(|(_, started)| *started)
        .flat_map(|(boundary, _)| [&b"--"[..], &boundary[..], &b"--\r\n"[..]].concat())
        .collect()
}

/// Joins split encoded words in part headers and fixes part bodies the parser cannot decode.
fn part_edits(raw: &[u8], parsed: &Parsed, edits: &mut Edits) {
    visit_parts(parsed, &mut |part| {
        let body_start = part.offset_body as usize;
        let header = part.offset_header as usize..body_start;
        if let Some(Cow::Owned(joined)) = raw.get(header.clone()).map(join_encoded_words) {
            edits.push((header, joined));
        }
        if part.is_encoding_problem {
            let body = body_start..part.offset_end as usize;
            let fixed = raw
                .get(body.clone())
                .zip(part.content_transfer_encoding())
                .and_then(|(bytes, encoding)| valid_body(bytes, encoding));
            if let Some(fixed) = fixed {
                edits.push((body, fixed));
            }
        }
    });
}

fn valid_body(body: &[u8], encoding: &str) -> Option<Vec<u8>> {
    let fixed = if encoding.eq_ignore_ascii_case("quoted-printable") {
        valid_quoted_printable(body)
    } else if encoding.eq_ignore_ascii_case("base64") {
        valid_base64(body)
    } else {
        return None;
    };
    (fixed != body).then_some(fixed)
}

/// Escapes every `=` that starts neither an escape nor a soft line break. A line break after
/// a run of `=`, such as a divider line, is a real one.
fn valid_quoted_printable(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len());
    let mut rest = body;
    let mut after_literal = false;
    while let Some((byte, tail)) = rest.split_first() {
        out.push(*byte);
        rest = tail;
        let in_run = std::mem::take(&mut after_literal);
        if *byte != b'=' {
            continue;
        }
        if let [first, second, after @ ..] = tail {
            if first.is_ascii_hexdigit() && second.is_ascii_hexdigit() {
                out.extend_from_slice(&[*first, *second]);
                rest = after;
                continue;
            }
        }
        let soft_break = tail
            .iter()
            .find(|byte| !matches!(byte, b' ' | b'\t' | b'\r'))
            .is_none_or(|byte| *byte == b'\n');
        if in_run || !soft_break {
            out.extend_from_slice(b"3D");
            after_literal = true;
        }
    }
    out
}

/// Keeps the base64 lines and drops others, such as a footer a mailing list appended.
fn valid_base64(body: &[u8]) -> Vec<u8> {
    body.split_inclusive(|byte| *byte == b'\n')
        .filter(|line| {
            line.trim_ascii()
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
        })
        .flatten()
        .copied()
        .collect()
}

/// Joins adjacent encoded words of one charset and encoding. Some senders split a character's
/// bytes between two words, and the parser decodes each word on its own.
pub(super) fn join_encoded_words(header: &[u8]) -> Cow<'_, [u8]> {
    let mut out = Vec::with_capacity(header.len());
    let mut joined = false;
    // Prefix (`=?charset?B?`) of the word just written and where its `?=` starts in `out`.
    let mut previous: Option<(&[u8], usize)> = None;
    let mut rest = header;
    while let Some((byte, tail)) = rest.split_first() {
        let Some((prefix, data)) = encoded_word(rest) else {
            if !byte.is_ascii_whitespace() {
                previous = None;
            }
            out.push(*byte);
            rest = tail;
            continue;
        };
        match previous {
            Some((other, end)) if other.eq_ignore_ascii_case(prefix) => {
                out.truncate(end);
                joined = true;
            }
            _ => out.extend_from_slice(prefix),
        }
        out.extend_from_slice(data);
        previous = Some((prefix, out.len()));
        out.extend_from_slice(b"?=");
        rest = &rest[prefix.len() + data.len() + 2..];
    }
    if joined {
        Cow::Owned(out)
    } else {
        Cow::Borrowed(header)
    }
}

/// Splits the encoded word at the start of `input` into its prefix and its data.
fn encoded_word(input: &[u8]) -> Option<(&[u8], &[u8])> {
    let charset = input.strip_prefix(b"=?")?;
    let end = charset
        .iter()
        .position(|byte| *byte == b'?' || !byte.is_ascii_graphic())?;
    let [b'?', b'b' | b'B' | b'q' | b'Q', b'?', data @ ..] = &charset[end..] else {
        return None;
    };
    let length = data
        .iter()
        .position(|byte| *byte == b'?' || !byte.is_ascii_graphic())?;
    data[length..]
        .starts_with(b"?=")
        .then(|| (&input[..end + 5], &data[..length]))
}

#[cfg(test)]
#[path = "repair_tests.rs"]
mod tests;
