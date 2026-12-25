use super::super::imap::tests::{loopback, serve};
use super::*;
use crate::messaging::types::Provider;

const EXAMINED: &[u8] = b"* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\nA1 OK [READ-ONLY] done\r\n";

fn account(id: &str) -> Account {
    Account {
        id: id.into(),
        provider: Provider::Email,
        label: "Mail".into(),
        identity: "ada@example.org".into(),
        config: serde_json::json!({}),
        created_at: 1,
        updated_at: 2,
    }
}

/// Three separate mails: unread, read, and one that arrived after the owner looked.
fn headers(tag: &str) -> &'static [u8] {
    let mut out = String::new();
    for (sequence, (uid, flags, day)) in [(10, "", 1), (11, "\\Seen", 1), (12, "", 5)]
        .into_iter()
        .enumerate()
    {
        let header = format!(
            "Message-ID: <m{uid}@x>\r\nSubject: s{uid}\r\nFrom: a@x.org\r\nDate: {day} Jan 2026 00:00:00 +0000\r\n\r\n"
        );
        out.push_str(&format!(
            "* {} FETCH (UID {uid} FLAGS ({flags}) INTERNALDATE \"0{day}-Jan-2026 00:00:00 +0000\" RFC822.SIZE 9 BODY[HEADER.FIELDS (X)] {{{}}}\r\n{header})\r\n",
            sequence + 1,
            header.len(),
        ));
    }
    out.push_str(&format!("{tag} OK done\r\n"));
    Box::leak(out.into_bytes().into_boxed_slice())
}

fn targets() -> Vec<ThreadTarget> {
    [10, 11, 12]
        .map(|uid| ThreadTarget {
            thread_id: threads::thread_id(&format!("id:m{uid}@x")),
            // 2 January 2026.
            through: 1_767_312_000_000,
        })
        .to_vec()
}

#[test]
fn mark_read_stores_seen_only_on_unread_mail_the_owner_saw() {
    let (port, server) = serve(vec![
        EXAMINED,
        headers("A2"),
        b"* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\nA3 OK [READ-WRITE] done\r\n",
        b"* 1 FETCH (UID 10 FLAGS (\\Seen))\r\nA4 OK done\r\n",
    ]);
    let mut imap = loopback(port, &[]);
    let found = mark_read_in(&mut imap, &account("mark"), &targets()).unwrap();
    assert_eq!(found.len(), 3);
    let seen = server.join().unwrap();
    assert_eq!(seen[0], "A1 EXAMINE INBOX");
    assert_eq!(seen[2], "A3 SELECT \"INBOX\"");
    assert_eq!(seen[3], "A4 UID STORE 10 +FLAGS (\\Seen)");
}

#[test]
fn a_changed_inbox_is_never_written() {
    let (port, server) = serve(vec![
        EXAMINED,
        headers("A2"),
        b"* OK [UIDVALIDITY 8] ok\r\nA3 OK [READ-WRITE] done\r\n",
    ]);
    let mut imap = loopback(port, &[]);
    let error = mark_read_in(&mut imap, &account("changed"), &targets()).unwrap_err();
    assert!(error.contains("inbox changed"), "{error}");
    assert_eq!(server.join().unwrap().len(), 3);
}

#[test]
fn archive_moves_to_the_special_use_mailbox_and_undo_moves_it_back() {
    let (port, server) = serve(vec![
        b"* LIST (\\HasNoChildren) \"/\" \"Archive\"\r\n* LIST (\\Archive) \"/\" \"Old mail\"\r\nA1 OK done\r\n",
        b"* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\nA2 OK [READ-ONLY] done\r\n",
        headers("A3"),
        b"* OK [UIDVALIDITY 7] ok\r\nA4 OK [READ-WRITE] done\r\n",
        b"* OK [COPYUID 44 10:11 90:91] Moved\r\n* 1 EXPUNGE\r\n* 1 EXPUNGE\r\nA5 OK done\r\n",
        b"* OK [UIDVALIDITY 44] ok\r\nA6 OK [READ-WRITE] done\r\n",
        b"* OK [COPYUID 7 90:91 20:21] Moved\r\nA7 OK done\r\n",
    ]);
    let mut imap = loopback(port, &["MOVE", "UIDPLUS"]);
    let account = account("archive");
    let result = archive_in(&mut imap, &account, &targets()).unwrap();
    let token = result.undo.unwrap();

    let mut saved_again = account.clone();
    saved_again.updated_at += 1;
    assert!(find_undo(&saved_again, &token).is_err());
    unarchive_in(&mut imap, &find_undo(&account, &token).unwrap()).unwrap();
    assert!(find_undo(&account, &token).is_err());

    let seen = server.join().unwrap();
    assert_eq!(seen[4], "A5 UID MOVE 10,11 \"Old mail\"");
    assert_eq!(seen[5], "A6 SELECT \"Old mail\"");
    assert_eq!(seen[6], "A7 UID MOVE 90,91 \"INBOX\"");
}

#[test]
fn archive_offers_no_undo_without_the_new_message_numbers() {
    let (port, server) = serve(vec![
        b"* LIST (\\Archive) \"/\" Archive\r\nA1 OK done\r\n",
        b"* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\nA2 OK [READ-ONLY] done\r\n",
        headers("A3"),
        b"* OK [UIDVALIDITY 7] ok\r\nA4 OK [READ-WRITE] done\r\n",
        b"A5 OK done\r\n",
    ]);
    let mut imap = loopback(port, &["MOVE"]);
    let result = archive_in(&mut imap, &account("no-undo"), &targets()).unwrap();
    assert_eq!(result.undo, None);
    server.join().unwrap();
}

#[test]
fn capabilities_come_from_the_server_and_belong_to_one_account_revision() {
    let mut account = account("actions");
    assert_eq!(actions(&account), AccountActions::default());

    let (port, server) = serve(vec![
        b"* LIST (\\All \\HasNoChildren) \"/\" \"[Gmail]/All Mail\"\r\nA1 OK done\r\n",
    ]);
    let mut gmail = loopback(
        port,
        &[
            "MOVE",
            "UIDPLUS",
            "X-GM-EXT-1",
            "SPECIAL-USE",
            "LIST-EXTENDED",
        ],
    );
    learn_actions(&account, &mut gmail);
    let learned = actions(&account);
    assert!(learned.mark_read && learned.archive && learned.undo_archive);
    assert_eq!(
        server.join().unwrap(),
        ["A1 LIST \"\" \"*\" RETURN (SPECIAL-USE)"]
    );
    account.updated_at += 1;
    assert_eq!(actions(&account), AccountActions::default());

    // `\All` is an archive only on Gmail; elsewhere it would file mail in the wrong place.
    let (port, server) = serve(vec![b"* LIST (\\All) \"/\" \"All\"\r\nA1 OK done\r\n"]);
    let plain = read_actions(&mut loopback(port, &["MOVE"])).unwrap();
    assert!(plain.mark_read && !plain.archive && !plain.undo_archive);
    server.join().unwrap();
}
