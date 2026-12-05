use super::*;
use mail_parser::MessageParser;

#[test]
fn html_to_text_drops_markup_scripts_and_styles() {
    let html = concat!(
        "<html><head><title>T</title><style>p{color:red}</style></head><body>",
        "<script type=\"text/javascript\">alert('x<y')</script>",
        "<p>Hello&nbsp;<b>Ada</b> &amp; team,</p><!-- hidden -->",
        "<div>Line one<br>Line two</div>",
        "<ul><li>First</li><li>Second &#8211; &#x263A;</li></ul>",
        "<p>Visit <a href=\"https://example.org/x?a=1&amp;b=2\">our site</a>.</p>",
        "<p><a href='https://example.org'>https://example.org</a></p>",
        "<pre>  keep   spacing</pre>",
        "</body></html>",
    );
    let text = html_to_text(html);
    assert!(!text.contains('<') || text.contains("<https://"), "{text}");
    assert!(!text.contains("alert"));
    assert!(!text.contains("color"));
    assert!(!text.contains("hidden"));
    assert_eq!(
        text,
        "Hello Ada & team,\nLine one\nLine two\n- First\n- Second – ☺\n\
Visit our site <https://example.org/x?a=1&b=2>.\nhttps://example.org\n  keep   spacing"
    );
}

#[test]
fn html_to_text_handles_broken_markup() {
    assert_eq!(html_to_text("a < b and c"), "a < b and c");
    assert_eq!(html_to_text("<p>unclosed <script>evil()"), "unclosed");
    assert_eq!(
        html_to_text("&unknown; &amp &lt;tag&gt;"),
        "&unknown; &amp <tag>"
    );
    assert_eq!(html_to_text("<P>One</P>\n\n\n<P>Two</P>"), "One\nTwo");
    assert_eq!(html_to_text("<img alt=\"Logo\" src=x>"), "Logo");
    assert_eq!(html_to_text("1 < 2 and <b>3</b> > 2"), "1 < 2 and 3 > 2");
    assert_eq!(html_to_text("<p title=it's>Text</p>"), "Text");
    assert_eq!(html_to_text("Text <a href=\"https://shop.exam"), "Text");
}

/// Each input has 300,000 repeats, so work that grows with the square of the input takes
/// more than 10^10 steps.
#[test]
fn html_to_text_stays_linear_for_crafted_html() {
    const REPEATS: usize = 300_000;
    html_to_text(&"<a \">\" ".repeat(REPEATS));
    html_to_text(&"<style></style>".repeat(REPEATS));
    let nested = format!(
        "{}{}",
        "<a href=https://shop.example/a>x".repeat(REPEATS),
        "</a>".repeat(REPEATS)
    );
    assert!(html_to_text(&nested).starts_with("x <https://shop.example/a>x <"));
    for piece in ["<", "&", "<!--", "</", "<script>", "href =", "\u{200b}\n"] {
        html_to_text(&piece.repeat(REPEATS));
    }
}

#[test]
fn html_to_text_survives_unbalanced_quotes_and_style_case() {
    assert_eq!(
        html_to_text("<p title=it's>One</p><STYLE>x</Style><b>Two</b>"),
        "One\nTwo"
    );
}

fn alternative(plain: &str, html: &str) -> String {
    let raw = format!(
        "Content-Type: multipart/alternative; boundary=b1\r\n\r\n\
         --b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{plain}\r\n\
         --b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{html}\r\n--b1--\r\n"
    );
    body_text(
        &MessageParser::default().parse(raw.as_bytes()).unwrap(),
        false,
    )
}

#[test]
fn html_comes_with_a_short_plain_text() {
    let news = "Siparişiniz hazırlandı ve yarın kargoya veriliyor. ".repeat(8);
    for stub in [
        "View this online: https://shop.example/mail",
        "Bu e-postayı tarayıcıda görüntüleyin\r\nhttps://shop.example/mail",
        "https://shop.example/mail",
    ] {
        // The plain text is left out only if the HTML repeats all of it, with its link.
        let text = alternative(stub, &format!("<p>{stub}</p><p>{news}</p>"));
        assert!(text.ends_with(news.trim()), "{text}");
        assert_eq!(text.matches("https://").count(), 1, "{text}");
        let text = alternative(stub, &format!("<p>{news}</p>"));
        let both = format!("{stub}\n\n{}", news.trim());
        assert_eq!(text, both.replace("\r\n", "\n"));
    }
}

#[test]
fn real_plain_text_is_never_hidden() {
    let news = "Siparişiniz hazırlandı ve yarın kargoya veriliyor. ".repeat(8);
    for plain in [
        "Room changed to 4, start 15:00",
        "Room 4. View online: https://shop.example/a",
        // The words are in the HTML, but not together.
        "Yarın\nView online: https://shop.example/mail",
        "https://shop.example/invoice",
        "👍",
        ":)",
    ] {
        let html = format!("<p>View online: https://shop.example/mail</p><p>{news}</p>");
        let text = alternative(plain, &html);
        assert!(text.starts_with(plain), "{plain}: {text}");
        assert!(text.ends_with(news.trim()), "{plain}: {text}");
    }
}

#[test]
fn html_is_never_hidden_by_a_short_plain_text() {
    let details = "Two shirts, one bag, paid by card. ".repeat(10);
    let text = alternative("Order 1042", &format!("<p>Order 1042</p><p>{details}</p>"));
    assert_eq!(text, format!("Order 1042\n{}", details.trim()));
    assert_eq!(
        alternative("Open in a browser", "<p>Your code is 4821</p>"),
        "Open in a browser\n\nYour code is 4821"
    );
    let link = "https://shop.example/a";
    for blank in ["", " \r\n "] {
        assert_eq!(alternative(blank, &format!("<a href='{link}'></a>")), link);
        assert_eq!(alternative(blank, "<p>👍</p>"), "👍");
    }
    // The plain text has all of the HTML, or there is no HTML text.
    for html in ["<p>Tamam</p>", "<img src='x'>"] {
        assert_eq!(alternative("Tamam, yarın", html), "Tamam, yarın");
    }
}

#[test]
fn outlooks_own_plain_text_is_shown_once() {
    let address = "<a href='mailto:ada@shop.example'>ada@shop.example</a>";
    for (plain, html, shown) in [
        (
            "See you at 10. Ada ada@shop.example<mailto:ada@shop.example>",
            format!("<p>See you at 10. Ada {address}</p>"),
            "See you at 10.",
        ),
        (
            "Write to <ada@shop.example<mailto:ada@shop.example>>, thanks",
            format!("<p>Write to &lt;{address}&gt;, thanks</p>"),
            "Write to",
        ),
        (
            "Get Outlook for iOS<https://link.example>",
            "<p>Get <a href='https://link.example'>Outlook for iOS</a></p>".to_string(),
            "Outlook for iOS",
        ),
        (
            "Regards [cid:image001.png@01D] Ada",
            "<p>Regards <img src='cid:image001.png@01D'> Ada</p>".to_string(),
            "Regards",
        ),
    ] {
        let text = alternative(plain, &html);
        assert_eq!(text.matches(shown).count(), 1, "{text}");
    }
}

#[test]
fn a_link_only_in_outlooks_plain_text_still_appears() {
    for (plain, html) in [
        ("Ada<mailto:ada@shop.example>", "<p>Ada</p><p>More</p>"),
        (
            "ada@shop.example<mailto:other@shop.example>",
            "<p>ada@shop.example</p><p>More</p>",
        ),
        (
            "ada@shop.example<mailto:ada@shop.example?subject=Order>",
            "<p>ada@shop.example</p><p>More</p>",
        ),
        (
            "Invoice<https://shop.example/a>",
            "<p>Invoice</p><p>More</p>",
        ),
        ("[https://shop.example/logo.png]", "<p>Logo</p><p>More</p>"),
    ] {
        let text = alternative(plain, html);
        assert!(text.starts_with(plain), "{text}");
        assert!(text.ends_with("More"), "{text}");
    }
}

/// Without a space between them, the links are one long word.
#[test]
fn many_joined_links_are_split_in_one_pass() {
    let links = "a<https://shop.example/a>".repeat(30_000);
    let text = alternative(&links, "<p>More</p>");
    assert!(text.ends_with("a>"), "long text needs no HTML");
    assert_eq!(super::words(&links).split_whitespace().count(), 60_000);
    let open = "<".repeat(200_000);
    assert_eq!(super::words(&open).trim(), "");
}

/// One search per link would take more than 10^10 steps.
#[test]
fn many_links_are_compared_in_one_search() {
    let news = "Siparişiniz yarın kargoya veriliyor. ".repeat(20_000);
    let links = "https://shop.example/a\r\n".repeat(30_000);
    let text = alternative(&links, &format!("<p>{news}</p>"));
    assert!(text.starts_with("https://shop.example/a\n"));
    assert!(text.ends_with(news.trim()));
}

#[test]
fn html_without_optional_tags_keeps_its_text() {
    assert_eq!(html_to_text("<head><title>x</title><body>Hello"), "Hello");
    assert_eq!(
        html_to_text(
            "<html><head><meta charset=utf-8><style>p{}</style><p>Merhaba<p>Yarın\
             <ul><li>Bir<li>İki</ul><dl><dt>A<dd>B</dl>\
             <table><tr><td>1<td>2<tr><td>3</table>Son"
        ),
        "Merhaba\nYarın\n- Bir\n- İki\nA\nB\n1 2\n3\nSon"
    );
}

#[test]
fn a_short_message_is_not_repeated_when_its_html_has_a_long_footer() {
    let footer = "This message is confidential and only for its recipient. ".repeat(8);
    for plain in [
        "Tamam, yarın görüşürüz.",
        "*Tamam*, belge burada: https://shop.example/a",
    ] {
        let html = format!("<p>{}</p><p>{footer}</p>", plain.replace('*', ""));
        let both = format!("{}\n{}", plain.replace('*', ""), footer.trim());
        assert_eq!(alternative(plain, &html), both);
    }
    assert_eq!(
        alternative("Tamam", "<p>Evet, olur.</p>"),
        "Tamam\n\nEvet, olur."
    );
}

#[test]
fn html_entities_cover_names_and_old_numeric_codes() {
    assert_eq!(
        html_to_text("&Ccedil;i&ccedil;ek&ccedil;i &scedil;&imath;k &Gbreve;&Idot; &#305;&#x15F;"),
        "Çiçekçi şık Ğİ ış"
    );
    assert_eq!(
        html_to_text("it&#146;s &amp;lt; &; &#0; &nosuch;"),
        "it’s &lt; &; &#0; &nosuch;"
    );
}

#[test]
fn invisible_filler_lines_count_as_blank() {
    assert_eq!(
        html_to_text("Merhaba<br>&zwnj;&nbsp;&#847; &shy;<br>&zwnj;<br><br>Son"),
        "Merhaba\n\nSon"
    );
}

#[test]
fn each_part_uses_its_own_charset() {
    for (charset, bytes) in [
        ("utf-8", "=C4=B1=C5=9F=C4=9F"),
        ("windows-1254", "=FD=FE=F0"),
        ("ISO-8859-9", "=FD=FE=F0"),
    ] {
        let raw = format!(
            "Content-Type: text/plain; charset={charset}\r\n\
             Content-Transfer-Encoding: Quoted-Printable\r\n\r\n{bytes}\r\n"
        );
        let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
        assert_eq!(body_text(&parsed, false), "ışğ", "{charset}");
    }
    let raw = "Content-Type: text/plain; charset=shift_jis\r\n\
               Content-Transfer-Encoding: base64\r\n\r\nk/qWew==\r\n";
    let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
    assert_eq!(body_text(&parsed, false), "日本");
}

#[test]
fn body_starts_with_plain_text_and_decodes_charsets() {
    let raw = concat!(
        "From: a@example.org\r\n",
        "Content-Type: multipart/alternative; boundary=\"b\"\r\n\r\n",
        "--b\r\n",
        "Content-Type: text/plain; charset=iso-8859-9\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\n",
        "G=FCnayd=FDn, toplant=FD yar=FDn.\r\n",
        "--b\r\n",
        "Content-Type: text/html; charset=utf-8\r\n\r\n",
        "<p>HTML version</p>\r\n",
        "--b--\r\n",
    );
    let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
    assert_eq!(
        body_text(&parsed, false),
        "Günaydın, toplantı yarın.\n\nHTML version"
    );
}

#[test]
fn html_only_body_is_converted_to_text() {
    let raw = concat!(
        "From: a@example.org\r\n",
        "Content-Type: text/html; charset=windows-1252\r\n",
        "Content-Transfer-Encoding: base64\r\n\r\n",
        "PHA+SGkgPGI+dGhlcmU8L2I+IJY8L3A+PHNjcmlwdD54KCk8L3NjcmlwdD4=\r\n",
    );
    let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
    assert_eq!(body_text(&parsed, false), "Hi there –");
}

#[test]
fn attachments_report_names_and_sizes() {
    let raw = concat!(
        "From: a@example.org\r\n",
        "Content-Type: multipart/mixed; boundary=\"m\"\r\n\r\n",
        "--m\r\n",
        "Content-Type: text/plain\r\n\r\n",
        "See attached.\r\n",
        "--m\r\n",
        "Content-Type: application/pdf; name=\"report.pdf\"\r\n",
        "Content-Disposition: attachment; filename=\"report.pdf\"\r\n",
        "Content-Transfer-Encoding: base64\r\n\r\n",
        "AAECAwQF\r\n",
        "--m--\r\n",
    );
    let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
    assert_eq!(body_text(&parsed, false), "See attached.");
    let complete = attachments(&parsed, true);
    assert_eq!(
        complete,
        vec![Attachment {
            name: "report.pdf".into(),
            size: Some(6)
        }]
    );
    assert_eq!(attachments(&parsed, false)[0].size, None);
}

#[test]
fn reply_subject_does_not_stack() {
    assert_eq!(reply_subject("Plan"), "Re: Plan");
    assert_eq!(reply_subject("Re: Plan"), "Re: Plan");
    assert_eq!(reply_subject("RE: Plan"), "RE: Plan");
    assert_eq!(reply_subject("re[2]: Plan"), "re[2]: Plan");
    assert_eq!(reply_subject("  "), "Re:");
    assert_eq!(reply_subject("Fwd: Plan"), "Re: Fwd: Plan");
}

#[test]
fn reply_references_append_parent_and_cap() {
    let parent = vec!["a@x".to_string(), "b@x".to_string()];
    assert_eq!(
        reply_references(&parent, Some("c@x")),
        vec!["a@x", "b@x", "c@x"]
    );
    assert_eq!(reply_references(&parent, Some("b@x")), vec!["a@x", "b@x"]);
    assert_eq!(reply_references(&[], None), Vec::<String>::new());
    let long: Vec<String> = (0..30).map(|n| format!("{n}@x")).collect();
    let capped = reply_references(&long, Some("new@x"));
    assert_eq!(capped.len(), 20);
    assert_eq!(capped[0], "0@x");
    assert_eq!(capped.last().unwrap(), "new@x");
}

#[test]
fn formats_dates_and_mailboxes() {
    assert_eq!(rfc5322_date(0), "Thu, 01 Jan 1970 00:00:00 +0000");
    assert_eq!(rfc5322_date(837_596_665), "Wed, 17 Jul 1996 09:44:25 +0000");
    let mailbox = |name: Option<&str>| Mailbox {
        name: name.map(str::to_string),
        address: "a@x.org".into(),
    };
    assert_eq!(format_mailbox(&mailbox(None)), "<a@x.org>");
    assert_eq!(
        format_mailbox(&mailbox(Some("Ada Lovelace"))),
        "Ada Lovelace <a@x.org>"
    );
    assert_eq!(
        format_mailbox(&mailbox(Some("Lovelace, Ada"))),
        "\"Lovelace, Ada\" <a@x.org>"
    );
    assert!(format_mailbox(&mailbox(Some("Çağrı"))).starts_with("=?UTF-8?B?"));
}

#[test]
fn builds_a_parseable_reply_without_header_injection() {
    let from = Mailbox {
        name: Some("Ada Yılmaz".into()),
        address: "ada@example.org".into(),
    };
    let to = vec![Mailbox {
        name: Some("Bob".into()),
        address: "bob@example.org".into(),
    }];
    let references = vec!["root@x".to_string(), "parent@x".to_string()];
    let data = build_reply(&Reply {
        from: &from,
        to: &to,
        cc: &[],
        subject: "Re: Toplantı\r\nBcc: evil@example.org",
        in_reply_to: Some("parent@x"),
        references: &references,
        message_id: "new@example.org",
        date: "Thu, 01 Jan 1970 00:00:00 +0000",
        body: "Merhaba,\n.\nGörüşürüz",
        html: None,
        attachments: &[],
    });
    let text = String::from_utf8(data.clone()).unwrap();
    assert!(!text.lines().any(|line| line.starts_with("Bcc:")));
    assert!(text.contains("In-Reply-To: <parent@x>\r\n"));
    assert!(text.contains("References: <root@x>\r\n <parent@x>\r\n"));
    assert!(text.contains("Content-Transfer-Encoding: base64\r\n"));
    assert!(text.lines().all(|line| line.len() <= 998));
    let parsed = MessageParser::default().parse(&data).unwrap();
    assert_eq!(parsed.subject(), Some("Re: Toplantı Bcc: evil@example.org"));
    assert_eq!(parsed.message_id(), Some("new@example.org"));
    assert_eq!(
        parsed.from().unwrap().first().unwrap().name(),
        Some("Ada Yılmaz")
    );
    assert_eq!(
        parsed.to().unwrap().first().unwrap().address(),
        Some("bob@example.org")
    );
    assert_eq!(
        body_text(&parsed, false),
        "Merhaba,\r\n.\r\nGörüşürüz".replace("\r\n", "\n")
    );
}

#[test]
fn ascii_reply_uses_seven_bit() {
    let from = Mailbox {
        name: None,
        address: "a@x.org".into(),
    };
    let data = build_reply(&Reply {
        from: &from,
        to: std::slice::from_ref(&from),
        cc: &[],
        subject: "Re: Hi",
        in_reply_to: None,
        references: &[],
        message_id: "m@x.org",
        date: "Thu, 01 Jan 1970 00:00:00 +0000",
        body: "Plain\nreply",
        html: None,
        attachments: &[],
    });
    let text = String::from_utf8(data).unwrap();
    assert!(text.contains("Content-Transfer-Encoding: 7bit\r\n\r\nPlain\r\nreply\r\n"));
    assert!(!text.contains("In-Reply-To"));
    assert!(!text.contains("References"));
}

#[test]
fn formatted_mail_round_trips_with_related_image_and_mixed_attachment() {
    let sender = Mailbox {
        name: None,
        address: "sender@example.org".into(),
    };
    let inline = super::super::outgoing::ValidatedAttachment {
        filename: "preview.png".into(),
        content_type: "image/png".into(),
        bytes: b"image bytes".to_vec(),
        content_id: Some("preview@bycoda".into()),
    };
    let file = super::super::outgoing::ValidatedAttachment {
        filename: "çalışma.txt".into(),
        content_type: "text/plain".into(),
        bytes: b"file bytes".to_vec(),
        content_id: None,
    };
    let data = build_reply(&Reply {
        from: &sender,
        to: &[],
        cc: &[],
        subject: "New mail",
        in_reply_to: None,
        references: &[],
        message_id: "new@example.org",
        date: "Thu, 01 Jan 1970 00:00:00 +0000",
        body: "Plain version",
        html: Some("<p><strong>Formatted</strong><img src=\"cid:preview@bycoda\"></p>"),
        attachments: &[inline, file],
    });
    let wire = String::from_utf8(data.clone()).unwrap();
    assert!(wire.contains("multipart/mixed"));
    assert!(wire.contains("multipart/alternative"));
    assert!(wire.contains("multipart/related"));
    assert!(wire.contains("Content-ID: <preview@bycoda>"));
    let parsed = MessageParser::default().parse(&data).unwrap();
    assert!(parsed.body_text(0).unwrap().contains("Plain version"));
    assert!(parsed
        .body_html(0)
        .unwrap()
        .contains("<strong>Formatted</strong>"));
    assert!(parsed.attachments().any(|part| {
        part.attachment_name() == Some("çalışma.txt") && part.contents() == b"file bytes"
    }));
}
