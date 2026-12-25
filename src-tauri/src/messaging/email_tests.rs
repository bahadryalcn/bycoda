use super::*;
use serde_json::json;

fn config() -> EmailConfig {
    EmailConfig::parse(
        &json!({ "preset": "gmail", "address": "me@gmail.com", "displayName": "Me" }),
    )
    .unwrap()
}

fn account() -> Account {
    Account {
        id: "acc".into(),
        provider: Provider::Email,
        label: "Me".into(),
        identity: "me@gmail.com".into(),
        config: config().to_value(),
        created_at: 0,
        updated_at: 0,
    }
}

fn mailbox(name: Option<&str>, address: &str) -> Mailbox {
    Mailbox {
        name: name.map(str::to_string),
        address: address.into(),
    }
}

#[test]
fn normalize_config_returns_the_normalized_shape() {
    let value =
        normalize_config(&json!({ "preset": "gmail", "address": " me@gmail.com " })).unwrap();
    assert_eq!(value["address"], "me@gmail.com");
    assert_eq!(value["smtpPort"], 465);
    assert!(normalize_config(&json!({})).is_err());
}

#[test]
fn reply_goes_to_reply_to_then_from() {
    let mut parent = Summary {
        from: Some(mailbox(Some("Bob"), "bob@x.org")),
        ..Summary::default()
    };
    assert_eq!(
        reply_recipients(&parent).unwrap(),
        vec![mailbox(Some("Bob"), "bob@x.org")]
    );
    parent.reply_to = vec![
        mailbox(None, "list@x.org"),
        mailbox(None, "LIST@x.org"),
        mailbox(None, "bad address@x.org"),
        mailbox(None, "inject@x.org>\r\nRCPT TO:<y@z.org"),
    ];
    assert_eq!(
        reply_recipients(&parent).unwrap(),
        vec![mailbox(None, "list@x.org")]
    );
    assert!(reply_recipients(&Summary::default()).is_err());
}

#[test]
fn thread_view_summarizes_a_group() {
    let summaries = vec![
        Summary {
            uid: 1,
            message_id: Some("a@x".into()),
            subject: "Plan".into(),
            from: Some(mailbox(Some("Bob"), "bob@x.org")),
            at: 1_000,
            seen: true,
            ..Summary::default()
        },
        Summary {
            uid: 2,
            message_id: Some("b@x".into()),
            references: vec!["a@x".into()],
            subject: "Re: Plan".into(),
            from: Some(mailbox(None, "ME@gmail.com")),
            at: 2_000,
            seen: false,
            ..Summary::default()
        },
    ];
    let groups = threads::group(&summaries);
    assert_eq!(groups.len(), 1);
    let previews = HashMap::from([(2u32, "Sounds good".to_string())]);
    let thread = thread_view(&account(), &config(), &summaries, &groups[0], &previews);
    assert_eq!(thread.title, "Plan");
    assert_eq!(thread.participants, vec!["Bob"]);
    assert_eq!(thread.preview, "Sounds good");
    assert_eq!(thread.updated_at, 2_000);
    assert!(thread.unread);
    assert_eq!(thread.account_id, "acc");
    let without_preview = thread_view(
        &account(),
        &config(),
        &summaries,
        &groups[0],
        &HashMap::new(),
    );
    assert_eq!(without_preview.preview, "Re: Plan");
}

fn numbered(count: u32) -> (Vec<Summary>, Vec<usize>) {
    let summaries = (0..count)
        .map(|index| Summary {
            uid: 100 + index,
            at: u64::from(index),
            size: Some(10_000),
            ..Summary::default()
        })
        .collect();
    (summaries, (0..count as usize).collect())
}

#[test]
fn a_page_of_large_mails_stays_under_the_byte_budget_and_walks_back() {
    let per_page = (THREAD_PAGE_BYTES / MAX_MESSAGE_BYTES) as usize;
    assert!(per_page * 2 <= THREAD_PAGE_SIZE);
    let (mut summaries, members) = numbered(per_page as u32 * 2);
    for summary in &mut summaries {
        summary.size = Some(3 * 1024 * 1024);
    }
    let (first, earlier) = member_page(&summaries, &members, None);
    assert_eq!(first, members[members.len() - per_page..]);
    let cursor = earlier.expect("older messages remain");
    assert_eq!(cursor, summaries[first[0]].uid.to_string());
    let (second, earlier) = member_page(&summaries, &members, cursor.parse().ok());
    assert_eq!(second, members[..per_page]);
    assert_eq!(earlier, None);
}

#[test]
fn member_pages_walk_back_from_the_newest_without_gaps() {
    let total = THREAD_PAGE_SIZE as u32 * 2 + 5;
    let (summaries, members) = numbered(total);
    let (first, earlier) = member_page(&summaries, &members, None);
    assert_eq!(first, members[members.len() - THREAD_PAGE_SIZE..]);
    let cursor = earlier.expect("older messages remain");
    assert_eq!(cursor, summaries[first[0]].uid.to_string());
    let (second, earlier) = member_page(&summaries, &members, cursor.parse().ok());
    assert_eq!(second.len(), THREAD_PAGE_SIZE);
    assert_eq!(second.last().copied(), first[0].checked_sub(1));
    let (third, earlier) = member_page(
        &summaries,
        &members,
        earlier.and_then(|uid| uid.parse().ok()),
    );
    assert_eq!(third, members[..5]);
    assert_eq!(earlier, None);
}

#[test]
fn a_short_thread_is_one_page_and_a_vanished_cursor_ends_history() {
    let (summaries, members) = numbered(3);
    assert_eq!(
        member_page(&summaries, &members, None),
        (members.clone(), None)
    );
    assert_eq!(
        member_page(&summaries, &members, Some(9_999)),
        (Vec::new(), None)
    );
}

#[test]
fn full_message_parses_body_and_direction() {
    let raw = b"From: Me <me@gmail.com>\r\nSubject: Hi\r\nContent-Type: text/html\r\n\r\n<p>Hi&nbsp;<i>there</i></p>\r\n";
    let fetched = Fetched {
        uid: 5,
        size: Some(raw.len() as u64),
        sections: vec![("BODY[]<0>".into(), raw.to_vec())],
        ..Fetched::default()
    };
    let summary = Summary {
        uid: 5,
        message_id: Some("m@x".into()),
        from: Some(mailbox(Some("Me"), "me@gmail.com")),
        reply_to: vec![mailbox(None, "desk@gmail.com")],
        at: 9_000,
        ..Summary::default()
    };
    let messages = full_messages(&config(), "e:t", vec![(&summary, &fetched)], PARSE_TIME);
    let message = &messages[0];
    assert_eq!(message.body, "Hi there");
    // The owner confirms the address a reply really goes to, not the sender's.
    assert_eq!(message.reply_to, ["desk@gmail.com"]);
    assert!(message.outbound);
    assert_eq!(message.author, "Me");
    assert_eq!(message.at, 9_000);
    assert_eq!(message.id, threads::message_key(Some("m@x"), 5));
    let large = Fetched {
        size: Some(MAX_MESSAGE_BYTES + 1),
        ..fetched
    };
    let mut budget = EMAIL_CONTENT_PAGE_BYTES;
    assert!(content(&summary, &large, &mut budget)
        .0
        .ends_with("\n\n[Only part of this message is shown.]"));
}

#[test]
fn a_note_tells_when_something_is_left_out() {
    let read = |raw: String| {
        let fetched = Fetched {
            size: Some(raw.len() as u64),
            sections: vec![("BODY[]<0>".into(), raw.into_bytes())],
            ..Fetched::default()
        };
        let mut budget = EMAIL_CONTENT_PAGE_BYTES;
        content(&Summary::default(), &fetched, &mut budget)
    };
    let with_files = |count: usize| {
        let file = "--b\r\nContent-Type: application/pdf; name=a.pdf\r\n\r\nx\r\n";
        format!(
            "Content-Type: multipart/mixed; boundary=b\r\n\r\n\
             --b\r\n\r\nMerhaba\r\n{}--b--\r\n",
            file.repeat(count)
        )
    };
    let note = "Merhaba\n\n[Only part of this message is shown.]";
    let (body, attachments, _) = read(with_files(MAX_ATTACHMENTS));
    assert_eq!((body.as_str(), attachments.len()), ("Merhaba", 200));
    let (body, attachments, _) = read(with_files(MAX_ATTACHMENTS + 1));
    assert_eq!((body.as_str(), attachments.len()), (note, 200));

    // This long boundary is not used, so the source is shown.
    let long = "z".repeat(200);
    let (body, _, _) = read(format!(
        "Content-Type: multipart/mixed; boundary={long}\r\n\r\n\
         --{long}\r\n\r\nMerhaba"
    ));
    assert!(body.starts_with(&format!("--{long}")), "{body}");
    assert!(body.ends_with(note), "{body}");
}

#[test]
fn complete_email_carries_markup_and_only_bounded_inline_raster() {
    use base64::Engine as _;
    use image::ImageEncoder as _;

    let inline_png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jilEAAAAASUVORK5CYII=";
    let mut wide_png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut wide_png)
        .write_image(&[0; 2049], 2049, 1, image::ExtendedColorType::L8)
        .unwrap();
    let wide_png = base64::engine::general_purpose::STANDARD.encode(wide_png);
    let raw = format!(
        "Content-Type: multipart/related; boundary=b\r\n\r\n\
         --b\r\nContent-Type: text/html\r\n\r\n<h2>News</h2><img src=\"cid:logo\">\r\n\
         --b\r\nContent-Type: image/png\r\nContent-ID: <logo>\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{inline_png}\r\n\
         --b\r\nContent-Type: image/svg+xml\r\nContent-ID: <vector>\r\n\r\n<svg />\r\n\
         --b\r\nContent-Type: image/png\r\nContent-ID: <wide>\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{wide_png}\r\n--b--\r\n"
    );
    let fetched = Fetched {
        size: Some(raw.len() as u64),
        sections: vec![("BODY[]<0>".into(), raw.into_bytes())],
        ..Fetched::default()
    };
    let mut budget = EMAIL_CONTENT_PAGE_BYTES;
    let (plain, _, formatted) = content(&Summary::default(), &fetched, &mut budget);
    let formatted = formatted.unwrap();
    assert_eq!(plain, "News");
    assert!(formatted.html.contains("<h2>News</h2>"));
    assert_eq!(formatted.inline_images.len(), 1);
    assert_eq!(formatted.inline_images[0].content_id, "logo");
    assert_eq!(
        formatted.inline_images[0].data_url,
        format!("data:image/png;base64,{inline_png}")
    );
    assert!(budget < EMAIL_CONTENT_PAGE_BYTES - formatted.html.len());

    let (plain, _, formatted) = content(&Summary::default(), &fetched, &mut 15);
    assert_eq!(plain, "News");
    assert!(formatted.is_none());
}

#[test]
fn a_page_that_takes_too_long_shows_a_note_for_the_rest() {
    let mail = |uid: u32, text: &str| Fetched {
        uid,
        size: Some(1),
        sections: vec![("BODY[]<0>".into(), format!("\r\n{text}").into_bytes())],
        ..Fetched::default()
    };
    let (summaries, _) = numbered(2);
    let fetched = [mail(100, "A longer first message"), mail(101, "Second")];
    let read = |time| -> Vec<String> {
        full_messages(
            &config(),
            "e:t",
            summaries.iter().zip(&fetched).collect(),
            time,
        )
        .into_iter()
        .map(|message| message.body)
        .collect()
    };
    // The order stays, although the smaller mail is parsed first.
    assert_eq!(read(PARSE_TIME), ["A longer first message", "Second"]);
    let skipped = read(Duration::ZERO);
    assert_eq!(skipped.len(), 2);
    assert!(skipped.iter().all(|body| body.contains("takes too long")));
}

#[test]
fn warm_scan_reconciles_flags_and_only_fetches_unknown_headers() {
    let mail = |uid, subject: &str| Fetched {
        uid,
        sections: vec![(
            "BODY[HEADER]".into(),
            format!("Subject: {subject}\r\n\r\n").into_bytes(),
        )],
        ..Default::default()
    };
    let cached = HashMap::from([(1, mail(1, "gone")), (2, mail(2, "kept"))]);
    let mut calls = vec![];
    let result = read_window(1, 2, &cached, |command| {
        calls.push(command.to_owned());
        Ok(if command.starts_with("UID FETCH") {
            vec![mail(3, "new")]
        } else {
            vec![
                Fetched {
                    uid: 2,
                    flags: vec!["\\Seen".into()],
                    ..Default::default()
                },
                Fetched {
                    uid: 3,
                    ..Default::default()
                },
            ]
        })
    })
    .unwrap();
    assert_eq!(calls[0], "FETCH 1:2 (UID FLAGS)");
    assert!(calls[1].starts_with("UID FETCH 3 ("));
    assert_eq!(result.len(), 2);
    assert_eq!(result[0].uid, 2);
    assert!(result[0].seen());
    assert_eq!(result[1].uid, 3);
}

#[test]
fn finished_previews_are_not_fetched_again() {
    let (summaries, indexes) = numbered(3);
    let scan = Scan {
        summaries,
        headers: vec![b"Content-Type: text/html\r\n\r\n".to_vec(); 3],
        uid_validity: Some(1),
    };
    // The first mail starts with a long style block, the second has no text.
    let late = format!("<style>{}</style>Yarın", "p { color: red } ".repeat(2_000));
    let texts = HashMap::from([(100, late.as_str()), (101, " "), (102, "Merhaba")]);
    let mut commands: Vec<String> = Vec::new();
    let mut fetch = |command: &str| {
        commands.push(command.to_string());
        let limit = if command.contains(&format!("<0.{PREVIEW_BYTES}>")) {
            PREVIEW_BYTES
        } else {
            LONG_PREVIEW_BYTES
        };
        let uids = command.split(' ').nth(2).unwrap_or_default();
        Ok(uids
            .split(',')
            .map(|uid| {
                let uid: u32 = uid.parse().unwrap();
                let text = texts[&uid].as_bytes();
                let text = text[..text.len().min(limit)].to_vec();
                Fetched {
                    uid,
                    sections: vec![("BODY[TEXT]<0>".into(), text)],
                    ..Fetched::default()
                }
            })
            .collect())
    };
    let mut finished = Previews::from([(7, "No longer listed".to_string())]);
    let shown = load_previews(&mut fetch, &scan, &indexes, &mut finished);
    assert_eq!(
        shown,
        Previews::from([(100, "Yarın".to_string()), (102, "Merhaba".to_string())])
    );
    assert_eq!(finished.len(), 3);
    assert!(!finished.contains_key(&7));
    let again = load_previews(&mut fetch, &scan, &indexes, &mut finished);
    assert_eq!(again, shown);
    load_previews(&mut fetch, &scan, &indexes[..1], &mut finished);
    assert_eq!(finished.len(), 1);
    // One short and one long fetch, both from the first load.
    assert_eq!(commands.len(), 2, "{commands:?}");
    assert!(commands[1].starts_with("UID FETCH 100 "), "{commands:?}");
}

#[test]
fn uid_sets_are_comma_separated() {
    assert_eq!(uid_set(&[3, 9, 12]), "3,9,12");
}

#[test]
fn a_preview_reads_on_when_the_html_text_starts_late() {
    let news = "Siparişiniz yarın kargoya veriliyor. ".repeat(12);
    let header: &[u8] = b"Content-Type: multipart/alternative; boundary=part\r\n\r\n";
    let text = format!(
        "--part\r\nContent-Type: text/plain\r\n\r\nView online: https://shop.example/mail\r\n\
         --part\r\nContent-Type: text/html; charset=utf-8\r\n\r\n\
         <style>{}</style><p>{news}</p>\r\n--part--\r\n",
        "p { color: red }\r\n".repeat(2_000)
    );
    let read = |limit: usize| {
        let end = text.len().min(limit);
        preview(header, &text.as_bytes()[..end], limit)
    };
    assert_eq!(read(PREVIEW_BYTES), ("View online:".to_string(), true));
    let (preview, needs_more) = read(LONG_PREVIEW_BYTES);
    assert!(
        preview.starts_with("View online: Siparişiniz yarın"),
        "{preview}"
    );
    assert!(!needs_more);

    let fetched = Fetched {
        uid: 5,
        size: Some((header.len() + text.len()) as u64),
        sections: vec![("BODY[]<0>".into(), [header, text.as_bytes()].concat())],
        ..Fetched::default()
    };
    let mut budget = EMAIL_CONTENT_PAGE_BYTES;
    let (body, _, _) = content(&Summary::default(), &fetched, &mut budget);
    let both = format!("View online: https://shop.example/mail\n\n{}", news.trim());
    assert_eq!(body, both);
}

#[test]
fn a_preview_cut_at_the_byte_limit_is_still_decoded() {
    let header = b"Content-Type: multipart/alternative; boundary=\"part\"\r\n\r\n";
    let mut text = String::from(
        "--part\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Content-Transfer-Encoding: quoted-printable\r\n\r\n",
    );
    while text.len() < PREVIEW_BYTES {
        text.push_str("Sipari=C5=9Finiz haz=C4=B1r ve ya=\r\nr=C4=B1n yolda. ");
    }
    let (preview, needs_more) = preview(header, &text.as_bytes()[..PREVIEW_BYTES], PREVIEW_BYTES);
    assert!(!needs_more);
    assert!(
        preview.starts_with("Siparişiniz hazır ve yarın yolda. Siparişiniz"),
        "{preview}"
    );
    assert!(!preview.contains('='), "{preview}");
}
