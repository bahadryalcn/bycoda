//! Slack message content (blocks, mrkdwn and legacy attachments) as readable plain text.
use super::{non_empty, valid_user_id};
use serde_json::Value;

/// Display names by user or channel ID.
pub(super) type Names<'a> = &'a dyn Fn(&str) -> Option<String>;

/// What Slack itself shows: the blocks, else `text`, else legacy attachments. An app's `text`
/// is only a notification summary when blocks exist.
pub(super) fn message_text(raw: &Value, names: Names) -> String {
    let text = raw.get("text").and_then(Value::as_str).unwrap_or("");
    let (blocks, complete) = blocks_text(raw.get("blocks"), names);
    if !blocks.is_empty() && (complete || text.trim().is_empty()) {
        return blocks;
    }
    if !text.trim().is_empty() {
        return mrkdwn_to_plain(text, names);
    }
    join(
        items(raw.get("attachments")).filter_map(|attachment| {
            non_empty(attachment.get("text"))
                .map(|text| mrkdwn_to_plain(&text, names))
                .or_else(|| {
                    let (blocks, _) = blocks_text(attachment.get("blocks"), names);
                    Some(blocks).filter(|blocks| !blocks.is_empty())
                })
                .or_else(|| {
                    non_empty(attachment.get("fallback")).map(|text| mrkdwn_to_plain(&text, names))
                })
        }),
        "\n",
    )
}

/// Text for the conversation list: links show only their label.
pub(super) fn preview_text(raw: &Value, names: Names) -> String {
    let text = message_text(raw, names);
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(start) = rest.find(" <http") {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let Some(end) = rest.find('>') else { break };
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

/// User and unnamed channel IDs the message shows, in order and without duplicates.
pub(super) fn referenced_ids(raw: &Value) -> Vec<String> {
    let mut ids = Vec::new();
    for key in ["text", "blocks", "attachments"] {
        if let Some(value) = raw.get(key) {
            collect_ids(value, &mut ids);
        }
    }
    ids
}

fn collect_ids(value: &Value, ids: &mut Vec<String>) {
    let mut add = |id: &str| {
        if valid_user_id(id) && !ids.iter().any(|known| known == id) {
            ids.push(id.to_string());
        }
    };
    match value {
        Value::String(text) => {
            for token in text.split('<').skip(1) {
                let Some((token, _)) = token.split_once('>') else {
                    continue;
                };
                let (target, label) = token.split_once('|').unwrap_or((token, ""));
                let channel = target.strip_prefix('#').filter(|_| label.is_empty());
                if let Some(id) = target.strip_prefix('@').or(channel) {
                    add(id);
                }
            }
        }
        Value::Array(values) => values.iter().for_each(|value| collect_ids(value, ids)),
        Value::Object(fields) => {
            let kind = fields.get("type").and_then(Value::as_str);
            for (kind_name, key) in [("user", "user_id"), ("channel", "channel_id")] {
                if kind == Some(kind_name) {
                    if let Some(id) = fields.get(key).and_then(Value::as_str) {
                        add(id);
                    }
                }
            }
            fields.values().for_each(|value| collect_ids(value, ids));
        }
        _ => {}
    }
}

fn items(value: Option<&Value>) -> impl Iterator<Item = &Value> {
    value.and_then(Value::as_array).into_iter().flatten()
}

/// Joins the non-empty parts.
fn join(parts: impl Iterator<Item = String>, separator: &str) -> String {
    parts
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join(separator)
}

// ---- Blocks ----

/// The readable text of the blocks, and whether every block type was understood.
fn blocks_text(blocks: Option<&Value>, names: Names) -> (String, bool) {
    let mut complete = true;
    let text = join(
        items(blocks).map(|block| {
            block_text(block, names).unwrap_or_else(|| {
                complete = false;
                String::new()
            })
        }),
        "\n",
    );
    (text, complete)
}

fn block_text(block: &Value, names: Names) -> Option<String> {
    let object = |key: &str| {
        block
            .get(key)
            .map(|value| text_object(value, names))
            .unwrap_or_default()
    };
    let objects = |key: &str, separator: &str| {
        join(
            items(block.get(key)).map(|value| text_object(value, names)),
            separator,
        )
    };
    Some(match block.get("type").and_then(Value::as_str)? {
        "rich_text" => join(
            items(block.get("elements")).map(|element| rich_text(element, names)),
            "\n",
        ),
        "section" => join([object("text"), objects("fields", "\n")].into_iter(), "\n"),
        "header" => object("text"),
        "context" => objects("elements", " "),
        "markdown" => emoji_codes(block.get("text").and_then(Value::as_str).unwrap_or("")),
        "image" => non_empty(block.get("alt_text")).unwrap_or_else(|| object("title")),
        "video" => object("title"),
        // Controls cannot be used here; files are listed as attachments.
        "divider" | "actions" | "input" | "file" => String::new(),
        _ => return None,
    })
}

/// A `mrkdwn` or `plain_text` object; other elements, such as images, have no text.
fn text_object(value: &Value, names: Names) -> String {
    let text = value.get("text").and_then(Value::as_str).unwrap_or("");
    match value.get("type").and_then(Value::as_str) {
        Some("mrkdwn") => mrkdwn_to_plain(text, names),
        Some("plain_text") => decode_entities(&emoji_codes(text)),
        _ => String::new(),
    }
}

fn rich_text(element: &Value, names: Names) -> String {
    let inline = || -> String {
        items(element.get("elements"))
            .map(|part| rich_text_part(part, names))
            .collect()
    };
    match element.get("type").and_then(Value::as_str) {
        Some("rich_text_list") => {
            let number = |key: &str| element.get(key).and_then(Value::as_u64).unwrap_or(0);
            let ordered = element.get("style").and_then(Value::as_str) == Some("ordered");
            // Both values come from the message, so they are capped.
            let indent = "  ".repeat(number("indent").min(8) as usize);
            items(element.get("elements"))
                .zip(number("offset").min(1_000_000) + 1..)
                .map(|(item, position)| {
                    let item = rich_text(item, names);
                    if ordered {
                        format!("{indent}{position}. {item}")
                    } else {
                        format!("{indent}- {item}")
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        }
        Some("rich_text_quote") => inline()
            .lines()
            .map(|line| format!("> {line}"))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => {
            let text = inline();
            // Sections end with a line break that the join between them already adds.
            text.strip_suffix('\n').unwrap_or(&text).to_string()
        }
    }
}

/// Rich text is not entity-escaped, unlike `text` and mrkdwn objects.
fn rich_text_part(part: &Value, names: Names) -> String {
    let field = |key: &str| part.get(key).and_then(Value::as_str).unwrap_or("");
    let named = |prefix: char, id: &str| {
        let name = names(id).unwrap_or_else(|| id.to_string());
        format!("{prefix}{name}")
    };
    match field("type") {
        "text" => field("text").to_string(),
        "link" => link(field("url"), field("text")),
        "user" => named('@', field("user_id")),
        "usergroup" => named('@', field("usergroup_id")),
        "channel" => named('#', field("channel_id")),
        "broadcast" => format!("@{}", field("range")),
        "emoji" => unicode_emoji(field("unicode"))
            .unwrap_or_else(|| emoji_codes(&format!(":{}:", field("name")))),
        "date" => field("fallback").to_string(),
        "color" => field("value").to_string(),
        _ => field("text").to_string(),
    }
}

/// Shows where a link goes: `label <url>`, or only the URL when the label repeats it.
fn link(url: &str, label: &str) -> String {
    if let Some(address) = url.strip_prefix("mailto:") {
        return if label.is_empty() { address } else { label }.to_string();
    }
    let bare = |text: &str| {
        text.trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_string()
    };
    if label.is_empty() || bare(label) == bare(url) {
        url.to_string()
    } else if url.starts_with("http://") || url.starts_with("https://") {
        format!("{label} <{url}>")
    } else {
        label.to_string()
    }
}

// ---- Emoji ----

/// `1f44b-1f3fd` as the character it names.
fn unicode_emoji(codes: &str) -> Option<String> {
    codes
        .split('-')
        .map(|code| {
            u32::from_str_radix(code, 16)
                .ok()
                .and_then(char::from_u32)
                .filter(|c| !c.is_control())
        })
        .collect()
}

/// Replaces `:tada:` codes; a workspace's own emoji and unknown codes stay as they are.
fn emoji_codes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(':') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let code = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || "_+-'".contains(c)))
            .filter(|end| *end > 0 && after[*end..].starts_with(':'))
            .map(|end| &after[..end]);
        let skin_tone = code.and_then(|code| match code {
            "skin-tone-2" => Some('\u{1f3fb}'),
            "skin-tone-3" => Some('\u{1f3fc}'),
            "skin-tone-4" => Some('\u{1f3fd}'),
            "skin-tone-5" => Some('\u{1f3fe}'),
            "skin-tone-6" => Some('\u{1f3ff}'),
            _ => None,
        });
        if let (Some(code), Some(tone)) = (code, skin_tone) {
            // The modifier replaces the emoji presentation selector of the character before it.
            if out.ends_with('\u{fe0f}') {
                out.pop();
            }
            out.push(tone);
            rest = &after[code.len() + 1..];
        } else if let Some((code, emoji)) =
            code.and_then(|code| Some((code, emojis::get_by_shortcode(code)?)))
        {
            out.push_str(emoji.as_str());
            rest = &after[code.len() + 1..];
        } else {
            out.push(':');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

// ---- mrkdwn ----

/// Slack mrkdwn as plain text: mentions, channels and links become readable, emoji codes
/// become emoji, formatting markers go away and `&amp;`, `&lt;` and `&gt;` are decoded once.
/// Code keeps its backticks and its content.
pub(super) fn mrkdwn_to_plain(text: &str, names: Names) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prose = 0;
    let mut position = 0;
    while let Some(start) = text[position..].find('`').map(|index| position + index) {
        let fence = if text[start..].starts_with("```") {
            "```"
        } else {
            "`"
        };
        let code = start + fence.len();
        let end = text[code..]
            .find(fence)
            .map(|index| code + index)
            .filter(|end| *end > code && (fence.len() == 3 || !text[code..*end].contains('\n')));
        let Some(end) = end else {
            position = code;
            continue;
        };
        out.push_str(&expand(&without_markers(&text[prose..start]), names, true));
        out.push_str(fence);
        out.push_str(&expand(&text[code..end], names, false));
        out.push_str(fence);
        position = end + fence.len();
        prose = position;
    }
    out.push_str(&expand(&without_markers(&text[prose..]), names, true));
    out
}

/// Removes `*bold*`, `_italic_` and `~strike~` markers. As in Slack, a marker pair sits at
/// word edges of one line, so `snake_case` and `2 * 3` stay as they are.
fn without_markers(text: &str) -> String {
    if !text.contains(['*', '_', '~']) {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    // Characters inside `<…>` (links, mentions) are never markers.
    let mut token = vec![false; chars.len()];
    let mut open = None;
    for (index, c) in chars.iter().enumerate() {
        match (*c, open) {
            ('<', _) => open = Some(index),
            ('>', Some(start)) => {
                token[start..=index].fill(true);
                open = None;
            }
            _ => {}
        }
    }
    let mut removed = vec![false; chars.len()];
    for marker in ['*', '_', '~'] {
        let is_marker = |index: usize| chars[index] == marker && !token[index];
        let mut opener: Option<usize> = None;
        for index in 0..chars.len() {
            if chars[index] == '\n' {
                opener = None;
            }
            if !is_marker(index) {
                continue;
            }
            let before = index.checked_sub(1).map(|before| chars[before]);
            let after = chars.get(index + 1);
            let closes = before.is_some_and(|c| !c.is_whitespace() && c != marker)
                && after.is_none_or(|c| !c.is_alphanumeric() && *c != marker);
            let opens = before.is_none_or(|c| !c.is_alphanumeric() && c != marker)
                && after.is_some_and(|c| !c.is_whitespace() && *c != marker);
            match opener {
                Some(start) if closes => {
                    removed[start] = true;
                    removed[index] = true;
                    opener = None;
                }
                None if opens => opener = Some(index),
                _ => {}
            }
        }
    }
    chars
        .into_iter()
        .zip(removed)
        .filter_map(|(c, removed)| (!removed).then_some(c))
        .collect()
}

/// Expands `<…>` tokens and, outside code, emoji codes; decodes entities.
fn expand(text: &str, names: Names, emoji: bool) -> String {
    let plain = |text: &str| {
        if emoji {
            decode_entities(&emoji_codes(text))
        } else {
            decode_entities(text)
        }
    };
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('<') {
        let after = &rest[start + 1..];
        let Some(end) = after.find('>') else { break };
        out.push_str(&plain(&rest[..start]));
        out.push_str(&render_token(&after[..end], names, &plain));
        rest = &after[end + 1..];
    }
    out.push_str(&plain(rest));
    out
}

fn render_token(token: &str, names: Names, plain: &dyn Fn(&str) -> String) -> String {
    let (target, label) = token.split_once('|').unwrap_or((token, ""));
    let label = plain(label);
    let label_or = |fallback: &str| {
        if label.is_empty() {
            names(fallback).unwrap_or_else(|| fallback.to_string())
        } else {
            label.clone()
        }
    };
    if let Some(id) = target.strip_prefix('@') {
        return format!("@{}", label_or(id).trim_start_matches('@'));
    }
    if let Some(id) = target.strip_prefix('#') {
        return format!("#{}", label_or(id));
    }
    if let Some(special) = target.strip_prefix('!') {
        if !label.is_empty() {
            return label;
        }
        return format!("@{}", special.split('^').next().unwrap_or(special));
    }
    link(&decode_entities(target), &label)
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('&') {
        out.push_str(&rest[..index]);
        let tail = &rest[index..];
        let entity = [
            ("&amp;", '&'),
            ("&lt;", '<'),
            ("&gt;", '>'),
            ("&quot;", '"'),
            ("&#39;", '\''),
        ]
        .into_iter()
        .find(|(name, _)| tail.starts_with(name));
        match entity {
            Some((name, ch)) => {
                out.push(ch);
                rest = &tail[name.len()..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
#[path = "text_tests.rs"]
mod tests;
