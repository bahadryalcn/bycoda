import { PersonalError } from "../errors";

/** The calendar server's XML. Its nesting is limited because the parser searches open elements. */
export async function parseXml(
  value: string,
  handlers: {
    onopentag(tag: string, attrs: Record<string, string>): void;
    onclosetag(tag: string): void;
    ontext(text: string): void;
  },
) {
  const { Parser } = await import("htmlparser2");
  let depth = 0;
  new Parser(
    {
      ...handlers,
      onopentag(tag, attrs) {
        if (++depth > 64) throw new PersonalError("Invalid calendar response.", "unreadable");
        handlers.onopentag(tag, attrs);
      },
      onclosetag(tag) {
        depth--;
        handlers.onclosetag(tag);
      },
    },
    { xmlMode: true, decodeEntities: true },
  ).end(value);
}
