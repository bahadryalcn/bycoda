use super::*;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::time::Duration;

#[test]
fn parses_reply_lines() {
    assert_eq!(
        parse_reply_line("250-SIZE 35882577"),
        Some((250, false, "SIZE 35882577".into()))
    );
    assert_eq!(parse_reply_line("250 OK"), Some((250, true, "OK".into())));
    assert_eq!(parse_reply_line("354"), Some((354, true, String::new())));
    assert_eq!(
        parse_reply_line("535 5.7.8 Username and Password not accepted"),
        Some((535, true, "5.7.8 Username and Password not accepted".into()))
    );
    assert_eq!(parse_reply_line("OK"), None);
    assert_eq!(parse_reply_line("2x0 nope"), None);
}

#[test]
fn dot_stuffs_and_terminates_data() {
    assert_eq!(
        dot_stuff(b".hidden\r\nline\r\n..x"),
        b"..hidden\r\nline\r\n...x\r\n.\r\n".to_vec()
    );
    assert_eq!(dot_stuff(b"a\r\n"), b"a\r\n.\r\n".to_vec());
    assert_eq!(dot_stuff(b"a\r\n.\r\n"), b"a\r\n..\r\n.\r\n".to_vec());
}

#[test]
fn reply_classes() {
    let reply = |code| Reply {
        code,
        lines: vec!["x\u{7}".into()],
    };
    assert!(reply(250).positive());
    assert!(reply(354).positive());
    assert!(!reply(550).positive());
    assert_eq!(reply(550).text(), "x");
}

#[test]
fn sends_cc_and_bcc_in_smtp_envelope_and_keeps_bcc_out_of_headers() {
    use super::super::{mime, outgoing::OutgoingMail, Mailbox};
    use crate::messaging::types::MailDraft;

    let draft = MailDraft {
        to: Some(vec!["to@example.org".into()]),
        cc: vec!["copy@example.org".into()],
        bcc: vec!["blind@example.org".into()],
        ..MailDraft::default()
    };
    let mail = OutgoingMail::validate(&draft).unwrap();
    let from = Mailbox {
        name: None,
        address: "sender@example.org".into(),
    };
    let data = mime::build_reply(&mime::Reply {
        from: &from,
        to: &mail.to,
        cc: &mail.cc,
        subject: "New message",
        in_reply_to: None,
        references: &[],
        message_id: "new@example.org",
        date: "Thu, 01 Jan 1970 00:00:00 +0000",
        body: "Body",
        html: None,
        attachments: &[],
    });
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let timeout = Duration::from_secs(5);
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream.set_read_timeout(Some(timeout)).unwrap();
        let mut stream = BufReader::new(stream);
        let mut line = String::new();
        for (command, response) in [
            (
                "MAIL FROM:<sender@example.org>\r\n",
                b"250 ok\r\n".as_slice(),
            ),
            ("RCPT TO:<to@example.org>\r\n", b"250 ok\r\n"),
            ("RCPT TO:<copy@example.org>\r\n", b"250 ok\r\n"),
            ("RCPT TO:<blind@example.org>\r\n", b"250 ok\r\n"),
            ("DATA\r\n", b"354 continue\r\n"),
        ] {
            line.clear();
            stream.read_line(&mut line).unwrap();
            assert_eq!(line, command);
            stream.get_mut().write_all(response).unwrap();
        }
        let mut wire = String::new();
        loop {
            line.clear();
            assert!(stream.read_line(&mut line).unwrap() > 0);
            if line == ".\r\n" {
                break;
            }
            wire.push_str(&line);
        }
        stream.get_mut().write_all(b"250 accepted\r\n").unwrap();
        assert!(wire.contains("Cc: <copy@example.org>\r\n"));
        assert!(!wire.contains("blind@example.org"));
    });
    let mut smtp = Smtp {
        conn: Conn::connect("127.0.0.1", port, false, Instant::now() + timeout).unwrap(),
        host: "127.0.0.1".into(),
        extensions: Vec::new(),
    };
    smtp.send(&from.address, &mail.addresses(), &data).unwrap();
    server.join().unwrap();
}

#[test]
fn xoauth2_missing_mechanism_reports_provider_neutral_oauth_error() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let timeout = Duration::from_secs(5);
    let server = std::thread::spawn(move || {
        let (_stream, _) = listener.accept().unwrap();
    });
    let mut smtp = Smtp {
        conn: Conn::connect("127.0.0.1", port, false, Instant::now() + timeout).unwrap(),
        host: "smtp.gmail.com".into(),
        extensions: vec!["AUTH PLAIN LOGIN".into()],
    };
    let credential = Credential::OAuth {
        user: "ada@gmail.com".into(),
        token: "secret-token".into(),
    };
    let error = smtp.login(&credential, " Sign in again.").unwrap_err();
    assert!(
        error.contains("smtp.gmail.com does not support OAuth sign-in (XOAUTH2)"),
        "{error}"
    );
    assert!(!error.contains("Microsoft"), "{error}");
    assert!(!error.contains("secret-token"), "{error}");
    drop(smtp);
    server.join().unwrap();
}
