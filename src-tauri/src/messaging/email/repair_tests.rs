use super::super::mime::{attachments, body_text};
use super::super::threads::{parse_headers, summarize};
use super::*;
use base64::Engine as _;

fn read(raw: &[u8], cut: bool) -> String {
    let raw = repair(raw, cut);
    let parsed = MessageParser::default().parse(&*raw).unwrap();
    body_text(&parsed, cut)
}

/// Every possible cut must give the start of the text, never encoded or broken characters.
fn assert_every_cut_is_readable(raw: &str, body: &str) {
    let start = raw.find("\r\n\r\n").unwrap() + 4;
    for end in start..=raw.len() {
        let text = read(&raw.as_bytes()[..end], true);
        assert!(body.starts_with(&text), "cut at {end}: {text:?}");
    }
    assert_eq!(read(raw.as_bytes(), false), body);
}

#[test]
fn nested_quoted_printable_is_readable_at_every_cut() {
    let raw = concat!(
        "Content-Type: multipart/mixed; boundary=\"outer\"\r\n\r\n",
        "This is a multipart message.\r\n",
        "--outer\r\n",
        "Content-Type: multipart/alternative; boundary=\"outer-in\"\r\n\r\n",
        "--outer-in\r\n",
        "Content-Type: text/plain; charset=utf-8\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\n",
        "G=C3=BCnayd=C4=B1n, sipari=\r\n=C5=9Finiz haz=C4=\r\n=B1r =F0=9F=8E=89 a=3Db\r\n",
        "--outer-in\r\n",
        "Content-Type: text/html; charset=utf-8\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\n",
        "<p>HTML =C4=B1</p>\r\n",
        "--outer-in--\r\n",
        "--outer--\r\n",
    );
    assert_every_cut_is_readable(raw, "Günaydın, siparişiniz hazır 🎉 a=b");
}

#[test]
fn base64_parts_are_readable_at_every_cut() {
    let encode = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
    for (charset, data) in [
        ("utf-8", encode("Işıl için çay 🎉 hazır".as_bytes())),
        (
            "windows-1254",
            encode(b"I\xfe\xfdl i\xe7in \xe7ay haz\xfdr"),
        ),
    ] {
        let raw = format!(
            "Content-Type: multipart/alternative; boundary=b1\r\n\r\n--b1\r\n\
             Content-Type: text/plain; charset={charset}\r\n\
             Content-Transfer-Encoding: base64\r\n\r\n{data}\r\n--b1--\r\n"
        );
        let body = if charset == "utf-8" {
            "Işıl için çay 🎉 hazır"
        } else {
            "Işıl için çay hazır"
        };
        assert_every_cut_is_readable(&raw, body);
    }
}

#[test]
fn cut_html_never_shows_markup() {
    let raw = concat!(
        "Content-Type: multipart/alternative; boundary=b1\r\n\r\n--b1\r\n",
        "Content-Type: text/html; charset=utf-8\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\n",
        "<p class=3D\"x\">&Ccedil;ay ve =C5=9Feker</p><img alt=3D\"\" src=3D\"a\">\r\n",
        "--b1--\r\n",
    );
    assert_every_cut_is_readable(raw, "Çay ve şeker");
}

#[test]
fn missing_closing_boundaries_are_added_where_each_multipart_ends() {
    let raw = concat!(
        "Content-Type: multipart/mixed; boundary=b1\r\n\r\n--b1\r\n",
        "Content-Type: multipart/alternative; boundary=b2\r\n\r\n--b2\r\n",
        "Content-Type: text/plain; charset=iso-8859-9\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\nyar=FDn\r\n",
        // The outer delimiter ends the inner multipart; nothing ends the outer one.
        "--b1\r\n",
        "Content-Type: text/plain; name=\"not.txt\"\r\n",
        "Content-Disposition: attachment; filename=\"not.txt\"\r\n",
        "Content-Transfer-Encoding: base64\r\n\r\nYWJj\r\n",
    );
    assert_eq!(read(raw.as_bytes(), false), "yarın");
    let raw = repair(raw.as_bytes(), false);
    let parsed = MessageParser::default().parse(&*raw).unwrap();
    let attachments = attachments(&parsed, true);
    assert_eq!(attachments[0].name, "not.txt");
    assert_eq!(attachments[0].size, Some(3));
}

#[test]
fn invalid_quoted_printable_and_base64_are_still_decoded() {
    let quoted = concat!(
        "Content-Type: multipart/alternative; boundary=b1\r\n\r\n--b1\r\n",
        "Content-Type: text/plain; charset=utf-8\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\n",
        "=====\r\nSipari=C5=9F 1=1 tamam=\r\nland=C4=B1\r\n",
        "--b1--\r\n",
    );
    assert_eq!(
        read(quoted.as_bytes(), false),
        "=====\nSipariş 1=1 tamamlandı"
    );
    let encoded = concat!(
        "Content-Type: text/plain; charset=utf-8\r\n",
        "Content-Transfer-Encoding: base64\r\n\r\n",
        "xLHFn8Sf\r\n\r\n_____\r\nShop list: unsubscribe here\r\n",
    );
    assert_eq!(read(encoded.as_bytes(), false), "ışğ");
}

#[test]
fn a_valid_message_is_not_copied() {
    let raw = concat!(
        "Subject: Shop\r\n",
        "Content-Type: multipart/mixed; boundary=b1\r\n\r\n",
        "--b1\r\n\r\nText\r\n--b1--\r\n",
    );
    assert!(matches!(repair(raw.as_bytes(), false), Cow::Borrowed(_)));
}

#[test]
fn characters_split_between_encoded_words_are_joined() {
    let raw = concat!(
        "Subject: =?utf-8?Q?Haz=C4?=\r\n =?UTF-8?Q?=B1r?= =?utf-8?B?IMSx?= - =?utf-8?B?xLE=?=\r\n",
        "From: =?iso-8859-9?Q?I=FE=FDl?= <isil@shop.example>\r\n\r\n",
    );
    let joined = join_encoded_words(raw.as_bytes());
    let summary = summarize(&parse_headers(&joined).unwrap(), 1, None);
    assert_eq!(summary.subject, "Hazır ı - ı");
    assert_eq!(summary.from.unwrap().label(), "Işıl");
    for plain in ["Subject: a =?b?= =?x?", "=?utf-8?Q?a b?=", "=?", ""] {
        assert_eq!(&*join_encoded_words(plain.as_bytes()), plain.as_bytes());
    }
}

#[test]
fn attachment_names_split_between_encoded_words_are_joined() {
    let raw = concat!(
        "Content-Type: multipart/mixed; boundary=b1\r\n\r\n--b1\r\n\r\nText\r\n--b1\r\n",
        "Content-Type: application/pdf\r\n",
        "Content-Disposition: attachment; filename=\"=?utf-8?Q?fatura=C4?= =?utf-8?Q?=B1.pdf?=\"\r\n",
        "Content-Transfer-Encoding: base64\r\n\r\nYWJj\r\n--b1--\r\n",
    );
    let raw = repair(raw.as_bytes(), false);
    let parsed = MessageParser::default().parse(&*raw).unwrap();
    assert_eq!(attachments(&parsed, true)[0].name, "faturaı.pdf");
}
