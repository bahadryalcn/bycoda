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
            ..Summary::default()
        })
        .collect();
    (summaries, (0..count as usize).collect())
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
        at: 9_000,
        ..Summary::default()
    };
    let message = full_message(&config(), "e:t", &summary, &fetched);
    assert_eq!(message.body, "Hi there");
    assert!(message.outbound);
    assert_eq!(message.author, "Me");
    assert_eq!(message.at, 9_000);
    assert_eq!(message.id, threads::message_key(Some("m@x"), 5));
    let large = Fetched {
        size: Some(MAX_MESSAGE_BYTES + 1),
        ..fetched
    };
    assert!(full_message(&config(), "e:t", &summary, &large)
        .body
        .ends_with("only the beginning is shown.]"));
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
    assert!(preview.starts_with("Siparişiniz yarın"), "{preview}");
    assert!(!needs_more);

    let fetched = Fetched {
        uid: 5,
        size: Some((header.len() + text.len()) as u64),
        sections: vec![("BODY[]<0>".into(), [header, text.as_bytes()].concat())],
        ..Fetched::default()
    };
    let message = full_message(&config(), "e:t", &Summary::default(), &fetched);
    assert_eq!(message.body, news.trim());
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
