use super::{config::valid_address, Mailbox};
use crate::messaging::types::{MailAttachment, MailDraft};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::collections::HashSet;

const MAX_FILES: usize = 10;
const MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_HTML_BYTES: usize = 200_000;
const MAX_RECIPIENTS: usize = 50;

pub(super) struct ValidatedAttachment {
    pub filename: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub content_id: Option<String>,
}

pub(super) struct OutgoingMail<'a> {
    pub to: Vec<Mailbox>,
    pub cc: Vec<Mailbox>,
    pub bcc: Vec<Mailbox>,
    pub subject: Option<&'a str>,
    pub html: Option<&'a str>,
    pub attachments: Vec<ValidatedAttachment>,
}

impl<'a> OutgoingMail<'a> {
    pub fn validate(draft: &'a MailDraft) -> Result<Self, String> {
        let to = draft.to.as_deref().unwrap_or_default();
        if to.len() + draft.cc.len() + draft.bcc.len() > MAX_RECIPIENTS {
            return Err("Use at most 50 recipients.".into());
        }
        let mut seen = HashSet::new();
        let mut mailboxes = |addresses: &[String]| {
            let mut list = Vec::new();
            for address in addresses {
                let address = address.trim();
                if !address.is_ascii()
                    || !valid_address(address)
                    || address.matches('@').count() != 1
                {
                    return Err("Enter a valid email address for each recipient.".to_string());
                }
                if seen.insert(address.to_ascii_lowercase()) {
                    list.push(Mailbox {
                        name: None,
                        address: address.to_string(),
                    });
                }
            }
            Ok(list)
        };
        let subject = draft.subject.as_deref().map(str::trim);
        if subject.is_some_and(|value| value.len() > 500 || value.chars().any(char::is_control)) {
            return Err("Enter a subject of at most 500 bytes on one line.".into());
        }
        let html = draft
            .html
            .as_deref()
            .filter(|value| !value.trim().is_empty());
        if html.is_some_and(|value| value.len() > MAX_HTML_BYTES) {
            return Err("The formatted message is too long.".into());
        }
        Ok(Self {
            to: mailboxes(to)?,
            cc: mailboxes(&draft.cc)?,
            bcc: mailboxes(&draft.bcc)?,
            subject,
            html,
            attachments: attachments(&draft.attachments, html.is_some())?,
        })
    }

    pub fn addresses(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        self.to
            .iter()
            .chain(&self.cc)
            .chain(&self.bcc)
            .filter(|mailbox| seen.insert(mailbox.address.to_ascii_lowercase()))
            .map(|mailbox| mailbox.address.clone())
            .collect()
    }
}

fn attachments(
    files: &[MailAttachment],
    has_html: bool,
) -> Result<Vec<ValidatedAttachment>, String> {
    if files.len() > MAX_FILES {
        return Err("Attach at most 10 files.".into());
    }
    let mut remaining = MAX_BYTES;
    let mut ids = HashSet::new();
    let mut result = Vec::with_capacity(files.len());
    for file in files {
        let filename = file.filename.trim();
        if filename.is_empty()
            || filename.len() > 180
            || filename
                .chars()
                .any(|c| c.is_control() || matches!(c, '/' | '\\'))
        {
            return Err("An attachment has an invalid filename.".into());
        }
        if file.base64.len() > remaining.div_ceil(3) * 4 {
            return Err("Attachments must fit within 10 MiB in total.".into());
        }
        let bytes = STANDARD
            .decode(&file.base64)
            .map_err(|_| "An attachment could not be decoded.")?;
        remaining = remaining
            .checked_sub(bytes.len())
            .ok_or("Attachments must fit within 10 MiB in total.")?;
        let content_type = file.content_type.to_ascii_lowercase();
        let content_type = if content_type.len() <= 100
            && content_type.split_once('/').is_some_and(|(kind, subtype)| {
                [kind, subtype].iter().all(|token| {
                    !token.is_empty()
                        && token.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&byte)
                        })
                }) && !matches!(kind, "message" | "multipart")
            }) {
            content_type
        } else {
            "application/octet-stream".into()
        };
        if let Some(id) = &file.content_id {
            if !has_html
                || id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"@._+-".contains(&byte))
                || !ids.insert(id.to_ascii_lowercase())
                || !inline_image(&content_type, &bytes)
            {
                return Err("An inline image is invalid or uses an unsupported format.".into());
            }
        }
        result.push(ValidatedAttachment {
            filename: filename.into(),
            content_type,
            bytes,
            content_id: file.content_id.clone(),
        });
    }
    Ok(result)
}

fn inline_image(kind: &str, bytes: &[u8]) -> bool {
    match kind {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recipients_are_deduped_and_header_injection_fails() {
        let mut mail = MailDraft {
            to: Some(vec!["to@example.org".into()]),
            cc: vec!["TO@example.org".into(), "copy@example.org".into()],
            bcc: vec!["blind@example.org".into()],
            ..MailDraft::default()
        };
        let prepared = OutgoingMail::validate(&mail).unwrap();
        assert_eq!(
            prepared.addresses(),
            ["to@example.org", "copy@example.org", "blind@example.org"]
        );
        assert_eq!(prepared.cc.len(), 1);
        mail.bcc = vec!["a@example.org\r\nBcc: b@example.org".into()];
        assert!(OutgoingMail::validate(&mail).is_err());
    }

    #[test]
    fn inline_files_require_a_matching_image_signature_and_plain_files_fit_budget() {
        let mut mail = MailDraft {
            html: Some("<img src=\"cid:photo@bycoda\">".into()),
            attachments: vec![MailAttachment {
                filename: "photo.png".into(),
                content_type: "image/png".into(),
                base64: STANDARD.encode(b"<svg>"),
                content_id: Some("photo@bycoda".into()),
            }],
            ..MailDraft::default()
        };
        assert!(OutgoingMail::validate(&mail).is_err());
        mail.attachments[0].base64 = STANDARD.encode(b"\x89PNG\r\n\x1a\n");
        assert!(OutgoingMail::validate(&mail).is_ok());
        mail.attachments[0].content_id = None;
        mail.attachments[0].base64 = STANDARD.encode(vec![0; MAX_BYTES + 1]);
        assert!(OutgoingMail::validate(&mail).is_err());
    }
}
