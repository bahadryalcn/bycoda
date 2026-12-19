import {
  FILE_LOCATION_SUFFIX,
  isKnownFileType,
  splitFileLocation,
} from "../../../shared/lib/fileReferenceKind";
import {
  isBareWebUrl,
  isEmailAddress,
  resolveWorkspaceFileReference,
} from "../../../shared/lib/paths";

type MarkdownNode = {
  type: string;
  url?: string;
  value?: string;
  children?: MarkdownNode[];
};

const SPACED_FILE_LINK = /\[([^\]\r\n]{1,512})\]\(([^)\r\n]{1,4096})\)/g;

/**
 * CommonMark declines Markdown links whose destination holds unescaped spaces
 * (`[Report](C:/My Folder/report.pdf)`). Recover only verified local file links in prose.
 */
function spacedFileLinkNodes(
  value: string,
  cwd: string | undefined,
  isProseLine?: (line: string) => boolean,
): MarkdownNode[] {
  if (!value.includes("](")) return [{ type: "text", value }];
  const nodes: MarkdownNode[] = [];
  let offset = 0;
  for (const match of value.matchAll(SPACED_FILE_LINK)) {
    const label = match[1];
    const target = match[2].trim();
    const start = match.index!;
    if (!/\s/.test(target) || isBareWebUrl(target) || isProseLine?.(target)) continue;
    const { name } = splitFileLocation(target.replace(/^file:\/\//i, ""));
    if (!isKnownFileType(name)) continue;
    if (!resolveWorkspaceFileReference(target, cwd)) continue;
    if (start > offset) nodes.push({ type: "text", value: value.slice(offset, start) });
    nodes.push({
      type: "link",
      url: target,
      children: [{ type: "text", value: label }],
    });
    offset = start + match[0].length;
  }
  if (offset === 0) return [{ type: "text", value }];
  if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
  return nodes;
}

const PROSE_FILE_REF =
  /(?<![A-Za-z0-9_\\/:@.=%"'])(?:(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/)?[A-Za-z0-9._-]+(?:[\\/][A-Za-z0-9._-]+)+|[A-Za-z0-9._-]+\.[A-Za-z][A-Za-z0-9+]{0,11}(?::\d+(?::\d+(?:-\d+(?::\d+)?)?|-\d+)?|#L\d+(?::\d+)?(?:-L?\d+(?::\d+)?)?))(?::\d+(?::\d+(?:-\d+(?::\d+)?)?|-\d+)?|#L\d+(?::\d+)?(?:-L?\d+(?::\d+)?)?)?/g;

/**
 * Turn unambiguous inline prose file references (`src/app.ts:42-50`, `AgentMarkdown.tsx:442`,
 * `/g/Projects/app/main.ts:12`) into clickable workspace links while leaving URLs, emails and
 * ordinary dotted identifiers untouched.
 */
function proseFileReferenceNodes(
  value: string,
  cwd: string | undefined,
  isProseLine?: (line: string) => boolean,
): MarkdownNode[] {
  if (
    !value ||
    value.length > 16_384 ||
    (!value.includes("/") && !value.includes("\\") && !/[:#]/.test(value))
  ) {
    return [{ type: "text", value }];
  }
  const nodes: MarkdownNode[] = [];
  let offset = 0;
  for (const match of value.matchAll(PROSE_FILE_REF)) {
    const raw = match[0];
    const start = match.index!;
    // Never touch paths inside URLs (`https://example.com/a/b.ts` or `bycoda://...`).
    const before = value.slice(Math.max(0, start - 16), start);
    if (/(?:[a-z][a-z0-9+.-]*:|\/\/)$/i.test(before)) continue;
    const candidate = raw.replace(/[.,;!?)\]]+$/, "");
    if (
      !candidate ||
      isBareWebUrl(candidate) ||
      isEmailAddress(candidate) ||
      isProseLine?.(candidate)
    ) {
      continue;
    }
    const { name } = splitFileLocation(candidate);
    const hasSeparator = /[\\/]/.test(name);
    const hasLocation = FILE_LOCATION_SUFFIX.test(candidate);
    if (!hasSeparator && !hasLocation) continue;
    if (!isKnownFileType(name)) continue;
    if (!resolveWorkspaceFileReference(candidate, cwd)) continue;
    if (start > offset) nodes.push({ type: "text", value: value.slice(offset, start) });
    nodes.push({
      type: "link",
      url: candidate,
      children: [{ type: "text", value: candidate }],
    });
    offset = start + candidate.length;
  }
  if (offset === 0) return [{ type: "text", value }];
  if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
  return nodes;
}

// Parse only complete citations in prose. Code examples and incomplete streaming
// fragments stay literal; generated links use the same path checks as Markdown.
function fileCitationNodes(value: string, cwd?: string): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  const citations =
    /:codex-file-citation\{((?:[^{}"']|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')*)\}|\uE200visualize\uE202(\{[^\uE201]*\})\uE201/g;
  let offset = 0;
  for (const match of value.matchAll(citations)) {
    const attributes: Record<string, string> = {};
    let rest = "";
    if (match[2]) {
      try {
        const payload: unknown = JSON.parse(match[2]);
        if (
          !payload ||
          typeof payload !== "object" ||
          !("path" in payload) ||
          typeof payload.path !== "string"
        )
          continue;
        attributes.path = payload.path;
        if (!/\.html?$/i.test(attributes.path)) continue;
      } catch {
        continue;
      }
    } else
      rest = match[1].replace(
        /([\w-]+)\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g,
        (_, key: string, quoted: string) => {
          // Markdown already decoded escapes. Do not interpret native Windows
          // separators such as \t and \r as JSON control characters.
          attributes[key] = quoted.slice(1, -1);
          return "";
        },
      );
    const path = attributes.path;
    if (rest.trim() || !path || !resolveWorkspaceFileReference(path, cwd)) continue;
    if (match.index > offset) nodes.push({ type: "text", value: value.slice(offset, match.index) });
    const label = path.replace(/\\/g, "/").split("/").pop() || path;
    nodes.push({
      type: "link",
      url: path,
      children: [{ type: "text", value: label }],
    });
    offset = match.index + match[0].length;
  }
  if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
  return nodes;
}

// Keep one inline code span for a standalone path, including unquoted names with spaces.
function inlineFileArgumentNodes(node: MarkdownNode, cwd?: string): MarkdownNode[] {
  const value = node.value ?? "";
  if (value.length > 4096 || !/\s/.test(value)) return [node];

  const paths = Array.from(value.matchAll(/(?:"([^"]+)"|'([^']+)'|(\S+))(?=\s|$)/g))
    .map((match) => ({
      path: match[1] ?? match[2] ?? match[3],
      start: match.index + (match[3] === undefined ? 1 : 0),
    }))
    .filter(({ path }) => {
      if (/^[-'"]|[=*?<>|;&]/.test(path)) return false;
      return (
        isKnownFileType(splitFileLocation(path).name) && !!resolveWorkspaceFileReference(path, cwd)
      );
    });
  if (paths.length < 2) return [node];

  const nodes: MarkdownNode[] = [];
  let offset = 0;
  for (const { path, start } of paths) {
    if (start > offset) nodes.push({ type: "text", value: value.slice(offset, start) });
    nodes.push({ type: "inlineCode", value: path });
    offset = start + path.length;
  }
  if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
  return nodes;
}

/** Normalize local file links before URL sanitizing; keep all other URLs intact. */
export function remarkWorkspaceFileLinks({
  cwd,
  isProseLine,
}: {
  cwd?: string;
  /** Leave application-specific prose tokens for the caller to render. */
  isProseLine?: (line: string) => boolean;
}) {
  function visit(node: MarkdownNode) {
    if (node.type !== "link" && node.type !== "linkReference" && node.children) {
      node.children = node.children.flatMap((child) => {
        if (child.type === "inlineCode") return inlineFileArgumentNodes(child, cwd);
        if (child.type !== "text" || !child.value) return [child];
        // Standalone path lines are common in agent replies, including Windows
        // paths containing spaces. Leave ordinary prose and web URLs untouched.
        return fileCitationNodes(child.value, cwd).flatMap((part) => {
          if (part.type !== "text") return [part];
          return (part.value ?? "").split(/(\n)/).flatMap((value): MarkdownNode[] => {
            const candidate = value.trim();
            if (
              /^(?:[A-Za-z]:[\\/]|~[\\/]|%[A-Za-z_][A-Za-z0-9_]*(?:\(x86\))?%[\\/]|\/(?!\/))/i.test(
                candidate,
              ) &&
              !isProseLine?.(candidate) &&
              resolveWorkspaceFileReference(candidate, cwd)
            ) {
              return [
                {
                  type: "link",
                  url: candidate,
                  children: [{ type: "text", value }],
                },
              ];
            }
            return spacedFileLinkNodes(value, cwd, isProseLine).flatMap((segment) =>
              segment.type === "text"
                ? proseFileReferenceNodes(segment.value ?? "", cwd, isProseLine)
                : [segment],
            );
          });
        });
      });
    }
    if ((node.type === "link" || node.type === "definition") && node.url) {
      if (isBareWebUrl(node.url)) {
        node.url = `https://${node.url.trim()}`;
      } else {
        const file = resolveWorkspaceFileReference(node.url, cwd);
        if (file) {
          const remoteRoot = cwd ? /^remote:\/\/[^/]+\//.exec(cwd)?.[0] : undefined;
          const localPath =
            remoteRoot && file.path.startsWith(remoteRoot)
              ? file.path.slice(remoteRoot.length)
              : file.path;
          const path = localPath.startsWith("/") ? localPath : `/${localPath}`;
          let href = path.split("/").map(encodeURIComponent).join("/");
          // Preserve a UNC path as a path, not a protocol-relative web origin.
          if (href.startsWith("//")) href = `/%2F${href.slice(2)}`;
          const target = file.navigation;
          node.url =
            href + (target ? `:${target.line}${target.column ? `:${target.column}` : ""}` : "");
        }
      }
    }
    if (node.type !== "link" && node.type !== "linkReference") {
      for (const child of node.children ?? []) visit(child);
    }
  }
  return visit;
}
