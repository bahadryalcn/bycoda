const MIN_DATA_CHARS = 1_000;
const MAX_PREFIX_CHARS = 128;
const DATA_START = "data:image/";

/**
 * Text with its long base64 image data taken out. The data is one long word, so it changes
 * nothing about how the rest is read, but it can be 100 times longer than the text.
 */
export type CompactText = {
  text: string;
  /** How many characters were taken out. */
  dataChars: number;
  /** Puts the data back into a part of the text. */
  restore: (part: string) => string;
};

/** Linear: each search goes on where the last one ended. */
export function takeOutImageData(text: string): CompactText {
  const data: string[] = [];
  const known = new Map<string, number>();
  const out: string[] = [];
  let key = "";
  let copied = 0;
  let dataChars = 0;
  for (let at = text.indexOf(DATA_START); at >= 0; at = text.indexOf(DATA_START, at)) {
    at += DATA_START.length;
    const prefix = /^[a-z0-9.+-]+(?:;[^;,\s]+)*;base64,/i.exec(
      text.slice(at, at + MAX_PREFIX_CHARS),
    );
    if (!prefix) continue;
    const from = at + prefix[0].length;
    const stop = /[^A-Za-z0-9+/=]/g;
    stop.lastIndex = from;
    const end = stop.exec(text)?.index ?? text.length;
    at = end;
    if (end - from < MIN_DATA_CHARS) continue;
    // Random, so nothing in the pasted text can look like it.
    key ||= `data${crypto.randomUUID().replace(/-/g, "")}n`;
    const part = text.slice(from, end);
    // The same image twice is one image, so its place has to look the same.
    let index = known.get(part);
    if (index === undefined) {
      index = data.push(part) - 1;
      known.set(part, index);
    }
    out.push(text.slice(copied, from), `${key}${index}e`);
    copied = end;
    dataChars += part.length;
  }
  if (!data.length) return { text, dataChars, restore: (part) => part };
  out.push(text.slice(copied));
  const marks = new RegExp(`${key}(\\d+)e`, "g");
  return {
    text: out.join(""),
    dataChars,
    restore: (part) =>
      part.includes(key)
        ? part.replace(marks, (_mark, index: string) => data[Number(index)])
        : part,
  };
}
