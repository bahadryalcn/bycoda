const ROWS_PER_CHUNK = 50;
const PIPE_LINE = /^ {0,3}\|/;
const DELIMITER = /^ {0,3}\|(?:[ \t]*:?-+:?[ \t]*\|)*(?:[ \t]*:?-+:?[ \t]*)?$/;

function cellCount(line: string): number {
  const cells = line.trim().replace(/\\\|/g, "").replace(/^\|/, "").replace(/\|$/, "");
  return cells.split("|").length;
}

/**
 * The header and the row groups of a block that is exactly one pipe table, each a table of its own:
 * a group repeats the header lines so it parses alone. Undefined for anything else, including a
 * table with a line that does not open with a pipe, whose end only the parser can decide.
 */
export function markdownTableChunks(
  content: string,
): { head: string; bodies: string[] } | undefined {
  if (!PIPE_LINE.test(content)) return undefined;
  const lines = content.trimEnd().split("\n");
  if (lines.length < 3) return undefined;
  const delimiter = lines[1].trimEnd();
  if (!DELIMITER.test(delimiter) || cellCount(lines[0]) !== cellCount(delimiter)) return undefined;
  if (!lines.every((line) => PIPE_LINE.test(line))) return undefined;
  const head = `${lines[0]}\n${lines[1]}`;
  const bodies: string[] = [];
  for (let row = 2; row < lines.length; row += ROWS_PER_CHUNK)
    bodies.push(`${head}\n${lines.slice(row, row + ROWS_PER_CHUNK).join("\n")}`);
  return { head, bodies };
}
