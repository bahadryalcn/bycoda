use super::*;
use serde_json::json;

fn no_names(_: &str) -> Option<String> {
    None
}

fn names(id: &str) -> Option<String> {
    match id {
        "U111" => Some("ana".into()),
        "C333" => Some("shop".into()),
        _ => None,
    }
}

#[test]
fn mrkdwn_becomes_plain_text() {
    let text =
        "Hi <@U111> and <@U222>, see <https://x.dev/a?b=1&amp;c=2|the doc> or <https://y.dev> \
                in <#C444|general> <#C333> <!here> <!subteam^S1|@devs> <mailto:a@b.co|a@b.co> \
                <!date^1700000000^{date}|Nov 14> 1 &lt; 2 &amp;&amp; 3 &gt; 2 &amp;lt;";
    assert_eq!(
        mrkdwn_to_plain(text, &names),
        "Hi @ana and @U222, see the doc <https://x.dev/a?b=1&c=2> or https://y.dev \
         in #general #shop @here @devs a@b.co Nov 14 1 < 2 && 3 > 2 &lt;"
    );
    assert_eq!(mrkdwn_to_plain("<@U111|bora>", &no_names), "@bora");
    assert_eq!(mrkdwn_to_plain("open < end", &no_names), "open < end");
    assert_eq!(
        mrkdwn_to_plain("<http://x.dev|x.dev>", &no_names),
        "http://x.dev"
    );
}

#[test]
fn formatting_markers_go_and_code_and_identifiers_stay() {
    let plain = |text: &str| mrkdwn_to_plain(text, &no_names);
    assert_eq!(
        plain("*Sipariş hazır*, _lütfen_ ~yarın~ *_bugün_* alın."),
        "Sipariş hazır, lütfen yarın bugün alın."
    );
    assert_eq!(
        plain("snake_case_name 2 * 3 * 4"),
        "snake_case_name 2 * 3 * 4"
    );
    assert_eq!(plain("*open\nend*"), "*open\nend*");
    assert_eq!(
        plain("`*raw* :tada:` and ```a_b _c_ &lt;```"),
        "`*raw* :tada:` and ```a_b _c_ <```"
    );
    assert_eq!(
        plain("<https://x.dev/_a_|*Rapor*> one ` tick"),
        "*Rapor* <https://x.dev/_a_> one ` tick"
    );
}

#[test]
fn emoji_codes_become_emoji() {
    let plain = |text: &str| mrkdwn_to_plain(text, &no_names);
    assert_eq!(plain("Hoş geldin :tada:!"), "Hoş geldin 🎉!");
    assert_eq!(plain(":wave::skin-tone-4: :+1:"), "👋🏽 👍");
    assert_eq!(
        plain("10:30:45 :shop-logo: a:b"),
        "10:30:45 :shop-logo: a:b"
    );
}

#[test]
fn slack_names_and_flags_become_emoji() {
    let plain = |text: &str| mrkdwn_to_plain(text, &no_names);
    assert_eq!(
        plain(":large_green_circle: :large_yellow_circle: :hugging_face: :robot_face:"),
        "🟢 🟡 🤗 🤖"
    );
    assert_eq!(
        plain(":face_with_rolling_eyes: :rolling_on_the_floor_laughing:"),
        "🙄 🤣"
    );
    // GitHub uses these names for other emoji.
    assert_eq!(plain(":umbrella: :snowman: :satellite:"), "☂️ ☃️ 🛰️");
    assert_eq!(
        plain(":flag-tr: :tr: :flag-zz: :flag-t:"),
        "🇹🇷 🇹🇷 :flag-zz: :flag-t:"
    );
}

#[test]
fn app_attachments_follow_the_text() {
    let message = json!({
        "text": "Build failed",
        "attachments": [
            {
                "fallback": "not shown",
                "pretext": "Build failed",
                "title": "Sipariş &amp; stok",
                "title_link": "https://shop.example/build",
                "text": "*2* test kaldı",
                "fields": [{ "title": "Dal", "value": "main" }, { "value": ":x:" }]
            },
            { "from_url": "https://shop.example", "text": "link preview" },
            { "original_url": "https://shop.example", "title": "link preview" },
            { "from_url": "https://shop.example/m", "is_share": true, "text": "Paylaşılan mesaj" },
            { "fallback": "Son durum" }
        ]
    });
    assert_eq!(
        message_text(&message, &no_names),
        "Build failed\nSipariş & stok <https://shop.example/build>\n2 test kaldı\n\
         Dal: main\n❌\nPaylaşılan mesaj\nSon durum"
    );
}

#[test]
fn code_in_rich_text_keeps_its_backticks() {
    let message = json!({ "text": "x", "blocks": [{ "type": "rich_text", "elements": [
        { "type": "rich_text_section", "elements": [
            { "type": "text", "text": "Run " },
            { "type": "text", "text": "shop_build", "style": { "code": true } }
        ] },
        { "type": "rich_text_preformatted", "elements": [
            { "type": "text", "text": "a = 1\nb = 2\n" }
        ] }
    ] }] });
    assert_eq!(
        message_text(&message, &no_names),
        "Run `shop_build`\n```a = 1\nb = 2```"
    );
}

#[test]
fn rich_text_blocks_are_rendered_from_their_structure() {
    let message = json!({
        "text": "fallback",
        "blocks": [{ "type": "rich_text", "elements": [
            { "type": "rich_text_section", "elements": [
                { "type": "user", "user_id": "U111" },
                { "type": "text", "text": " ürün *yıldız* & " },
                { "type": "emoji", "name": "wave", "unicode": "1f44b-1f3fd" },
                { "type": "emoji", "name": "shop-logo" },
                { "type": "channel", "channel_id": "C333" },
                { "type": "text", "text": "\n" }
            ] },
            { "type": "rich_text_list", "style": "ordered", "indent": 1, "offset": 1, "elements": [
                { "type": "rich_text_section", "elements": [{ "type": "text", "text": "çay" }] },
                { "type": "rich_text_section", "elements": [
                    { "type": "link", "url": "https://shop.example", "text": "şeker" }
                ] }
            ] },
            { "type": "rich_text_quote", "elements": [{ "type": "text", "text": "a\nb" }] }
        ] }]
    });
    assert_eq!(
        message_text(&message, &names),
        "@ana ürün *yıldız* & 👋🏽:shop-logo:#shop\n  2. çay\n  3. şeker <https://shop.example>\n> a\n> b"
    );
    assert_eq!(referenced_ids(&message), vec!["U111", "C333"]);
}

#[test]
fn app_blocks_replace_the_notification_summary() {
    let message = json!({
        "text": "New order",
        "blocks": [
            { "type": "header", "text": { "type": "plain_text", "text": ":package: Yeni sipariş" } },
            { "type": "section",
              "text": { "type": "mrkdwn", "text": "*Müşteri:* Işık &amp; Çınar" },
              "fields": [{ "type": "mrkdwn", "text": "_Adet_ 3" }] },
            { "type": "divider" },
            { "type": "context", "elements": [
                { "type": "image", "image_url": "https://shop.example/a.png", "alt_text": "x" },
                { "type": "mrkdwn", "text": "bugün" }
            ] },
            { "type": "actions", "elements": [] }
        ]
    });
    assert_eq!(
        message_text(&message, &no_names),
        "📦 Yeni sipariş\nMüşteri: Işık & Çınar\nAdet 3\nbugün"
    );
}

#[test]
fn unknown_or_empty_blocks_fall_back_to_the_text() {
    let unknown = json!({
        "text": "whole text",
        "blocks": [
            { "type": "header", "text": { "type": "plain_text", "text": "part" } },
            { "type": "from_the_future" }
        ]
    });
    assert_eq!(message_text(&unknown, &no_names), "whole text");
    let empty = json!({ "text": "whole text", "blocks": [{ "type": "divider" }] });
    assert_eq!(message_text(&empty, &no_names), "whole text");
    let attachment = json!({ "text": "", "attachments": [{
        "fallback": "[no preview]",
        "blocks": [{ "type": "section", "text": { "type": "mrkdwn", "text": "*Stok* azaldı" } }]
    }] });
    assert_eq!(message_text(&attachment, &no_names), "Stok azaldı");
}

#[test]
fn previews_leave_link_targets_out() {
    let message =
        json!({ "text": "See <https://shop.example/a|the list>, then <https://b.example>" });
    assert_eq!(
        preview_text(&message, &no_names),
        "See the list, then https://b.example"
    );
}

#[test]
fn referenced_ids_skip_named_channels_and_invalid_ids() {
    let message = json!({ "text": "<@U1A2B3> <@U1A2B3|x> <@bad id> <#C1|named> <#C22|> <#C33>" });
    assert_eq!(referenced_ids(&message), vec!["U1A2B3", "C22", "C33"]);
}
