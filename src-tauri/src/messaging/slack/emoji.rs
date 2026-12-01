//! Slack emoji codes as characters.

/// Slack names that the GitHub names in the `emojis` crate lack or use for another emoji.
/// They are checked first.
const SLACK_NAMES: &[(&str, &str)] = &[
    ("admission_tickets", "🎟️"),
    ("barely_sunny", "🌥️"),
    ("black_circle_for_record", "⏺️"),
    ("black_square_for_stop", "⏹️"),
    ("dagger_knife", "🗡️"),
    ("double_vertical_bar", "⏸️"),
    ("face_palm", "🤦"),
    ("face_with_cowboy_hat", "🤠"),
    ("face_with_hand_over_mouth", "🤭"),
    ("face_with_monocle", "🧐"),
    ("face_with_rolling_eyes", "🙄"),
    ("face_with_symbols_on_mouth", "🤬"),
    ("face_vomiting", "🤮"),
    ("female-technologist", "👩‍💻"),
    ("film_frames", "🎞️"),
    ("flag-england", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
    ("flag-scotland", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"),
    ("flag-wales", "🏴󠁧󠁢󠁷󠁬󠁳󠁿"),
    ("hammer_and_pick", "⚒️"),
    ("hand_with_index_and_middle_fingers_crossed", "🤞"),
    ("heavy_heart_exclamation_mark_ornament", "❣️"),
    ("hugging_face", "🤗"),
    ("i_love_you_hand_sign", "🤟"),
    ("knife_fork_plate", "🍽️"),
    ("ladybug", "🐞"),
    ("large_blue_square", "🟦"),
    ("large_brown_circle", "🟤"),
    ("large_brown_square", "🟫"),
    ("large_green_circle", "🟢"),
    ("large_green_square", "🟩"),
    ("large_orange_circle", "🟠"),
    ("large_orange_square", "🟧"),
    ("large_purple_circle", "🟣"),
    ("large_purple_square", "🟪"),
    ("large_red_square", "🟥"),
    ("large_yellow_circle", "🟡"),
    ("large_yellow_square", "🟨"),
    ("lightning", "🌩️"),
    ("linked_paperclips", "🖇️"),
    ("lower_left_ballpoint_pen", "🖊️"),
    ("lower_left_crayon", "🖍️"),
    ("lower_left_fountain_pen", "🖋️"),
    ("lower_left_paintbrush", "🖌️"),
    ("male-technologist", "👨‍💻"),
    ("mantelpiece_clock", "🕰️"),
    ("medal", "🎖️"),
    ("mostly_sunny", "🌤️"),
    ("partly_sunny_rain", "🌦️"),
    ("racing_motorcycle", "🏍️"),
    ("rain_cloud", "🌧️"),
    ("rainbow-flag", "🏳️‍🌈"),
    ("reversed_hand_with_middle_finger_extended", "🖕"),
    ("robot_face", "🤖"),
    ("rolling_on_the_floor_laughing", "🤣"),
    ("satellite", "🛰️"),
    ("satellite_antenna", "📡"),
    ("shopping_bags", "🛍️"),
    ("shopping_trolley", "🛒"),
    ("simple_smile", "🙂"),
    ("sleuth_or_spy", "🕵️"),
    ("smiling_face_with_3_hearts", "🥰"),
    ("snow_capped_mountain", "🏔️"),
    ("snow_cloud", "🌨️"),
    ("snowman", "☃️"),
    ("snowman_without_snow", "⛄"),
    ("speaking_head_in_silhouette", "🗣️"),
    ("spiral_calendar_pad", "🗓️"),
    ("spiral_note_pad", "🗒️"),
    ("spock-hand", "🖖"),
    ("sports_medal", "🏅"),
    ("table_tennis_paddle_and_ball", "🏓"),
    ("the_horns", "🤘"),
    ("thinking_face", "🤔"),
    ("three_button_mouse", "🖱️"),
    ("thunder_cloud_and_rain", "⛈️"),
    ("umbrella", "☂️"),
    ("umbrella_with_rain_drops", "☔"),
    ("waving_black_flag", "🏴"),
    ("waving_white_flag", "🏳️"),
    ("white_frowning_face", "☹️"),
];

/// `1f44b-1f3fd` as the character it names.
pub(super) fn unicode_emoji(codes: &str) -> Option<String> {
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

fn named_emoji(code: &str) -> Option<&'static str> {
    if let Some((_, emoji)) = SLACK_NAMES.iter().find(|(name, _)| *name == code) {
        return Some(*emoji);
    }
    // `flag-tr`: two regional indicators. The table tells which pairs are real flags.
    if let Some([first @ b'a'..=b'z', second @ b'a'..=b'z']) =
        code.strip_prefix("flag-").map(str::as_bytes)
    {
        let flag: String = [first, second]
            .into_iter()
            .filter_map(|letter| char::from_u32(0x1f1e6 + u32::from(letter - b'a')))
            .collect();
        return emojis::get(&flag).map(|emoji| emoji.as_str());
    }
    emojis::get_by_shortcode(code).map(|emoji| emoji.as_str())
}

/// Replaces `:tada:` codes; a workspace's own emoji and unknown codes stay as they are.
pub(super) fn emoji_codes(text: &str) -> String {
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
        } else if let Some((code, emoji)) = code.and_then(|code| Some((code, named_emoji(code)?))) {
            out.push_str(emoji);
            rest = &after[code.len() + 1..];
        } else {
            out.push(':');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}
