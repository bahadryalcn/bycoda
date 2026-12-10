import { t } from "../../../shared/i18n";

/**
 * Parts the dice button combines into a theme prompt: a scene, a light, a finish, a mood and a
 * scheme hint. Combining them gives many thousands of distinct prompts instead of a short fixed
 * list; each part is its own catalog entry, and the parts are joined with commas so no locale
 * needs sentence grammar.
 */
const scenes = () => [
  t("midnight ocean"),
  t("warm kiln at dusk"),
  t("foggy pine forest"),
  t("neon Tokyo rain"),
  t("quiet desert sunrise"),
  t("soft paper and ink"),
  t("deep space nebula"),
  t("autumn café window"),
  t("arctic glacier"),
  t("volcanic basalt"),
  t("cherry blossom garden"),
  t("abandoned observatory"),
  t("rainy library"),
  t("coral reef"),
  t("cyberpunk alley"),
  t("lavender field"),
  t("old terminal room"),
  t("mountain lake at dawn"),
  t("copper workshop"),
  t("northern lights over snow"),
  t("jungle temple"),
  t("concrete brutalist hall"),
  t("vintage film studio"),
  t("sakura night market"),
  // Architecture
  t("Bauhaus stairwell"),
  t("marble museum atrium"),
  t("glass greenhouse roof"),
  t("Moorish tiled courtyard"),
  t("Scandinavian timber cabin"),
  t("mid-century living room"),
  t("Roman bathhouse"),
  // Materials
  t("hammered brass"),
  t("raw linen and oak"),
  t("terrazzo floor"),
  t("blue Delft porcelain"),
  t("weathered teak deck"),
  t("slate and moss"),
  // Eras
  t("1920s jazz lounge"),
  t("1970s record shop"),
  t("Victorian botanical study"),
  t("Edo-period woodblock print"),
  t("1980s arcade"),
  // Weather
  t("summer thunderstorm"),
  t("first snowfall"),
  t("monsoon rooftop"),
  t("sea fog over a harbor"),
  // Cities
  t("Lisbon tram at noon"),
  t("Kyoto temple garden"),
  t("Marrakech spice market"),
  t("Reykjavik harbor"),
  t("Istanbul ferry at dusk"),
  t("Havana street corner"),
  t("Paris rooftops in the rain"),
  // Print and craft
  t("letterpress print shop"),
  t("risograph zine"),
  t("indigo dye vat"),
  t("bookbinder's bench"),
  t("pottery wheel studio"),
  t("cyanotype print"),
  // Science fiction
  t("orbital space station"),
  t("Mars research dome"),
  t("deep-sea research lab"),
  t("derelict starship bridge"),
  // Botanical
  t("fern-filled conservatory"),
  t("olive grove in Provence"),
  t("moss-covered stone bridge"),
  t("tulip fields"),
  // Coastal
  t("whitewashed Aegean village"),
  t("tide pools at low tide"),
  t("lighthouse on a cliff"),
  // Nocturnal studios
  t("late-night recording studio"),
  t("darkroom under a red safelight"),
  t("astronomer's attic"),
  t("midnight bakery"),
  t("moonlit drafting table"),
];

const lights = () => [
  t("moonlight"),
  t("golden hour"),
  t("candle glow"),
  t("blue hour"),
  t("overcast daylight"),
  t("neon glow"),
  t("starlight"),
  t("ember light"),
  t("misty haze"),
  t("bioluminescence"),
  t("dappled sunlight"),
  t("stage spotlight"),
  t("firelight"),
  t("streetlamp glow"),
  t("north-facing studio light"),
  t("low winter sun"),
  t("aurora shimmer"),
  t("lantern light"),
  t("soft window light"),
  t("sodium vapor glow"),
  t("twilight afterglow"),
  t("foggy morning light"),
  t("flickering fluorescent light"),
  t("noon glare"),
];

const finishes = () => [
  t("full black"),
  t("muted pastels"),
  t("high contrast"),
  t("low saturation"),
  t("monochrome"),
  t("rich jewel tones"),
  t("airy and light"),
  t("matte and calm"),
  t("glassy layers"),
  t("retro CRT"),
  t("minimal"),
  t("cinematic"),
  t("warm neutrals"),
  t("duotone"),
  t("ink on paper"),
  t("soft gradients"),
  t("deep shadows"),
  t("sun-faded colors"),
  t("risograph grain"),
  t("pure black canvas"),
  t("crisp white paper"),
  t("brushed metal"),
  t("earthy and muted"),
  t("one vivid accent"),
];

const moods = () => [
  t("Swiss grid"),
  t("editorial calm"),
  t("warm analog"),
  t("Nordic minimal"),
  t("art deco brass"),
  t("inked monograph"),
  t("wabi-sabi quiet"),
  t("Bauhaus primary"),
  t("cozy reading nook"),
  t("lab precision"),
  t("quiet luxury"),
  t("brutalist honesty"),
  t("dreamy surreal"),
  t("retro-futurist"),
  t("botanical serenity"),
  t("coastal breeze"),
];

const schemes = () => [t("light theme"), t("dark theme")];

/**
 * Whole prompts written as one sentence, for looks the parts cannot describe. The first six are
 * the signature looks: three dark, then three light.
 */
const curated = () => [
  t(
    "Obsidian Tide: dark theme on a pure black canvas with a faint cold blue-teal tint and a sea-glass teal accent (#4FD1C5).",
  ),
  t(
    "Ember Study: dark theme on a warm charcoal tinted canvas with a glowing amber accent (#F2A65A).",
  ),
  t(
    "Violet Hour: dark theme on a deep aubergine tinted canvas with an electric lavender accent (#B9A6FF).",
  ),
  t(
    "Porcelain Ink: light theme on a pure white, barely cool canvas with a deep cobalt accent (#2447D6).",
  ),
  t(
    "Linen Press: light theme on a warm unbleached paper canvas with a terracotta accent (#B4441E).",
  ),
  t(
    "Sage Atelier: light theme on a soft sage-grey canvas with a deep pine green accent (#1F6B4A).",
  ),
  t("A Swiss grid editorial theme: crisp white paper, black ink type and one signal-red accent."),
  t(
    "A warm analog studio at night: dark walnut tones, soft lamp light and a muted mustard accent.",
  ),
  t(
    "A Nordic minimal light theme: pale birch canvas, cool grey lines and a quiet fjord-blue accent.",
  ),
  t("An art deco lounge: deep emerald canvas, brushed brass accent and high-contrast cream text."),
  t("An inked monograph: off-white paper, charcoal text and one deep indigo accent, nothing else."),
  t("A risograph zine: light paper with a fluorescent pink accent and soft teal secondary tones."),
  t(
    "A deep-sea research lab: near-black blue canvas, bioluminescent cyan accent and calm grey panels.",
  ),
  t("A Kyoto temple garden in autumn: warm paper canvas, moss green lines and a maple-red accent."),
  t("A 1970s record shop: dark brown canvas, burnt orange accent and faded cream text."),
  t("A desert observatory at night: indigo canvas, sand-colored text and a star-white accent."),
  t(
    "A Mediterranean morning: whitewashed light canvas, Aegean blue accent and terracotta details.",
  ),
  t("A cyberpunk terminal: pure black canvas, acid green accent and a faint magenta glow."),
  t("A botanical greenhouse: light sage canvas, deep leaf-green accent and soft clay highlights."),
  t("A late-night recording studio: charcoal canvas, warm amber meter accent and dim red details."),
  t("A Bauhaus poster: warm white canvas, black type and a primary blue accent with yellow hints."),
  t(
    "A foggy harbor at dawn: pale grey-blue light canvas, slate text and a lighthouse-orange accent.",
  ),
  t("A Victorian study: deep oxblood canvas, aged brass accent and parchment-colored text."),
  t("Polar night: cold navy-black canvas, aurora green accent and icy blue highlights."),
];

/** How often the dice offers a whole curated prompt instead of combined parts. */
const CURATED_CHANCE = 0.25;

const pick = <T>(items: readonly T[], random: () => number): T =>
  items[Math.floor(random() * items.length)] ?? items[0]!;

/** Always a scene, usually a light, sometimes a finish, a mood and a scheme hint. */
function combinedPrompt(random: () => number): string {
  const parts = [pick(scenes(), random)];
  if (random() < 0.8) parts.push(pick(lights(), random));
  if (random() < 0.5) parts.push(pick(finishes(), random));
  if (random() < 0.35) parts.push(pick(moods(), random));
  if (random() < 0.3) parts.push(pick(schemes(), random));
  return parts.join(", ");
}

/**
 * A new prompt different from `current`: a curated sentence about a quarter of the time,
 * otherwise combined parts. `random` is injectable so the spread is testable.
 */
export function randomThemePrompt(current = "", random: () => number = Math.random): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const prompt = random() < CURATED_CHANCE ? pick(curated(), random) : combinedPrompt(random);
    if (prompt !== current) return prompt;
  }
  return pick(scenes(), random);
}

/** Every catalog part, for tests that bound the prompt length in every locale. */
export function themePromptParts() {
  return {
    scenes: scenes(),
    lights: lights(),
    finishes: finishes(),
    moods: moods(),
    schemes: schemes(),
    curated: curated(),
  };
}
