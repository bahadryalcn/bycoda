use super::super::mime::{attachments, body_text};
use super::super::repair::repair;
use super::*;
use base64::Engine as _;
use mail_parser::{MimeHeaders, PartType};

const FULL: usize = 2 * 1024 * 1024;

/// Repairs, parses and drops the mail, and checks that nothing in it is nested.
fn read(raw: &[u8]) -> (String, usize, bool) {
    let raw = repair(raw, false);
    let parsed = raw.parse().unwrap();
    assert!(!parsed
        .parts
        .iter()
        .any(|part| matches!(part.body, PartType::Message(_))));
    (
        body_text(&parsed, raw.cut),
        attachments(&parsed, !raw.cut).len(),
        raw.cut,
    )
}

/// Every way the parser accepts the type, repeated up to the size limit. Without the change
/// of type, each line is one more level.
#[test]
fn a_full_size_mail_of_nested_messages_stays_flat() {
    for level in [
        "Content-Type:message/rfc822\n\n",
        "CONTENT-TYPE : Message / RFC822\r\n\r\n",
        "Con tent-Type:(a/b) message(c)/(d)global; name=x\n\n",
        "Content-Type: text\n message/rfc822\n\n",
    ] {
        read(level.repeat(FULL / level.len()).as_bytes());
    }
}

#[test]
fn encoded_nested_messages_and_digests_stay_closed() {
    let level = "Content-Type: message/rfc822\n\n";
    let deep = base64::engine::general_purpose::STANDARD.encode(level.repeat(40_000));
    let raw = format!(
        "Content-Type: multipart/mixed; boundary=b1\r\n\r\n--b1\r\n\r\nMerhaba\r\n\
         --b1\r\nContent-Type: message/rfc822\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{deep}\r\n\
         --b1\r\nContent-Type: multipart/digest; boundary=d1\r\n\r\n\
         --d1\r\n\r\nSubject: One\r\n\r\nDigest =C4=B1\r\n--d1--\r\n--b1--\r\n"
    );
    assert_eq!(read(raw.as_bytes()), ("Merhaba".to_string(), 0, false));

    let mut digests = String::new();
    while digests.len() < FULL {
        digests.push_str("Content-Type: multipart/digest; boundary=d1\n\n--d1\n\n");
    }
    assert!(read(digests.as_bytes()).2);
}

#[test]
fn a_forwarded_message_is_one_attachment() {
    let raw = concat!(
        "Content-Type: multipart/mixed; boundary=b1\r\n\r\n",
        "--b1\r\n\r\nContent-Type and message/rfc822 are only words here: a/b\r\n",
        "--b1\r\nContent-Type: message/rfc822; name=\"sipari.eml\"\r\n\r\n",
        "Subject: Shop\r\nContent-Type: multipart/mixed; boundary=in\r\n\r\n",
        "--in\r\n\r\nInner text\r\n--in--\r\n",
        "--b1--\r\n",
    );
    let raw = repair(raw.as_bytes(), false);
    let parsed = raw.parse().unwrap();
    assert_eq!(
        body_text(&parsed, false),
        "Content-Type and message/rfc822 are only words here: a/b"
    );
    let attachments = attachments(&parsed, true);
    assert_eq!(attachments.len(), 1);
    assert_eq!(attachments[0].name, "sipari.eml");
}

/// The parser searches the rest of the mail for every boundary that never appears. Without
/// the limit, this mail takes more than 10^10 steps.
#[test]
fn a_mail_with_too_many_multiparts_is_cut() {
    let mut raw = String::from("Content-Type: multipart/mixed; boundary=b\n\n--b\n\nMerhaba\n");
    while raw.len() < FULL {
        raw.push_str("--b\nContent-Type:multipart/x;boundary=q\n\n");
    }
    let (text, _, cut) = read(raw.as_bytes());
    assert!(text.starts_with("Merhaba"), "{text}");
    assert!(cut);
}

/// Counts the work instead of measuring time. The header that goes over a limit is counted
/// but not read.
fn limited_work(raw: &str) -> Work {
    let work = flatten(&mut Cow::Borrowed(raw.as_bytes()));
    assert!(work.headers <= MAX_HEADERS + 1);
    assert!(work.header_bytes <= MAX_HEADER_BYTES + MAX_HEADER);
    assert!(work.multiparts <= MAX_MULTIPARTS + 1);
    assert!(work.searched <= MAX_SEARCHED + raw.len());
    read(raw.as_bytes());
    work
}

/// The parser would compare a boundary of 4,000 bytes at every dash, once per multipart.
#[test]
fn long_boundaries_are_not_searched() {
    let boundary = format!("{}z", "-".repeat(4_000));
    for kind in ["multipart/x", "multipart"] {
        let mut raw = String::from("Content-Type: multipart/mixed; boundary=b\n\n--b\n");
        for _ in 0..99 {
            raw.push_str(&format!(
                "Content-Type: {kind}; boundary={boundary}\n\n--b\n"
            ));
        }
        raw.push_str(&"-".repeat(FULL - raw.len()));
        assert_eq!(limited_work(&raw).multiparts, 1, "{kind}");
        let flat = Flat::new(Cow::Borrowed(raw.as_bytes()), false);
        let parsed = flat.parse().unwrap();
        assert!(parsed.parts.iter().all(|part| {
            part.content_type()
                .and_then(|kind| kind.attribute("boundary"))
                .is_none_or(|boundary| boundary.len() <= MAX_BOUNDARY)
        }));
    }
}

/// Each name starts a header that has the rest of the line in its value, so without the limit
/// the same unfinished encoded words are read 100 times per line.
#[test]
fn overlapping_headers_count_in_full() {
    let line = format!(
        "{}{}\n\n",
        "content-type:".repeat(100),
        " =?ab?q?".repeat(340)
    );
    assert!(line.len() < MAX_HEADER);
    let work = limited_work(&line.repeat(FULL / line.len()));
    assert!(work.header_bytes > MAX_HEADER_BYTES);
    assert!(work.headers < 200, "{}", work.headers);
}

#[test]
fn searches_for_missing_boundaries_share_one_limit() {
    let mut raw = String::from("Content-Type: multipart/mixed; boundary=b\n\n--b\n");
    for _ in 0..99 {
        raw.push_str("Content-Type: multipart/x; boundary=q\n\n--b\n");
    }
    raw.push_str(&"-".repeat(FULL - raw.len()));
    let work = limited_work(&raw);
    assert!(work.searched > MAX_SEARCHED);
    assert!(work.multiparts < 20, "{}", work.multiparts);
}

/// For each base64 part, the parser reserves memory for the rest of the mail.
#[test]
fn a_mail_with_too_many_encoded_parts_is_cut() {
    let mut raw = String::from("Content-Type: multipart/mixed; boundary=b\n\n");
    while raw.len() < FULL {
        raw.push_str("--b\nContent-Transfer-Encoding:base64\n\n");
    }
    assert!(limited_work(&raw).headers > MAX_HEADERS);
    assert!(read(raw.as_bytes()).2);
}

/// Without the limit, 2 MiB can hold more than 400,000 parts.
#[test]
fn a_mail_with_too_many_empty_parts_is_cut() {
    for delimiter in ["--b\n\n", "x--b\n\n"] {
        let mut raw = String::from("Content-Type: multipart/mixed; boundary=b\n\n--b\n\nMerhaba\n");
        while raw.len() < FULL {
            raw.push_str(delimiter);
        }
        let flat = repair(raw.as_bytes(), false);
        let parsed = flat.parse().unwrap();
        assert!(parsed.parts.len() > MAX_PARTS / 2);
        assert!(parsed.parts.len() <= MAX_PARTS + SPARE_PARTS + 1);
        assert!(flat.cut);
        assert!(body_text(&parsed, true).starts_with("Merhaba"));
    }
}

#[test]
fn dashes_in_ordinary_text_are_not_parts() {
    let lines = "-- a comment, <!-- another -->\n".repeat(50_000);
    for raw in [
        format!("Content-Type: text/plain\n\n{lines}"),
        format!(
            "Content-Type: multipart/mixed; boundary=\"----=_Next\"\n\n\
             ------=_Next\n\n{lines}\n------=_Next--\n"
        ),
    ] {
        let (text, _, cut) = read(raw.as_bytes());
        assert!(text.starts_with("-- a comment"));
        assert!(!cut);
    }
}

#[test]
fn a_large_mail_with_ordinary_multiparts_is_not_cut() {
    let mut raw = String::from("Content-Type: multipart/mixed; boundary=b0\n\n");
    for level in 1..8 {
        raw.push_str(&format!(
            "--b{}\nContent-Type: multipart/mixed; boundary=b{level}\n\n",
            level - 1
        ));
    }
    raw.push_str("--b7\n\nMerhaba\n");
    for level in (0..8).rev() {
        raw.push_str(&format!("--b{level}--\n"));
    }
    raw.push_str(&"x".repeat(FULL - raw.len()));
    let (text, _, cut) = read(raw.as_bytes());
    assert_eq!(text, "Merhaba");
    assert!(!cut);
}

#[test]
fn an_oversized_header_is_not_read() {
    let raw = format!(
        "Content-Type: {}\n message/rfc822\n\nText",
        "x\n ".repeat(MAX_HEADER)
    );
    let mut flat = Cow::Borrowed(raw.as_bytes());
    assert!(!flatten(&mut flat).is_over());
    assert!(flat.starts_with(b"Content-Type_ x"));
    read(raw.as_bytes());
}
