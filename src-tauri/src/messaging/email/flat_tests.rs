use super::super::mime::{attachments, body_text};
use super::super::repair::repair;
use super::*;
use base64::Engine as _;
use mail_parser::PartType;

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

#[test]
fn an_oversized_header_is_not_read() {
    let raw = format!(
        "Content-Type: {}\n message/rfc822\n\nText",
        "x\n ".repeat(MAX_HEADER)
    );
    let mut flat = Cow::Borrowed(raw.as_bytes());
    assert!(!flatten(&mut flat));
    assert!(flat.starts_with(b"Content-Type_ x"));
    read(raw.as_bytes());
}
