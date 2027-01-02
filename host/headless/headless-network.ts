/** Rows of the page's own host or this computer that are listed; the rest is a count. */
const LOCAL_ROWS = 40;
const EXTERNAL_ROWS = 100;
/** Chromium keeps this many resource entries for a document, unless the page raises it. */
const RESOURCE_BUFFER = 250;

/**
 * bykit reports the requests made while its call runs. Between two calls, and while the
 * picture is taken, only the page's own resource record sees them.
 */
export const headlessDocumentScript = `JSON.stringify((e=>({host:location.hostname,full:e.length>=${RESOURCE_BUFFER},urls:[...new Set(e.map(r=>r.name.split(/[?#]/)[0].slice(0,300)))]}))(performance.getEntriesByType('resource')))`;

type Row = { line: string; external: boolean; failed: boolean };

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
};

const isThisComputer = (host: string) =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  host === "[::1]" ||
  host === "0.0.0.0" ||
  /^127(?:\.\d+){3}$/.test(host);

/** The URL in a bykit row; an error code such as `net::ERR_FAILED` is not one. */
const rowUrl = (line: string) => /\s(?!net::)([a-z][a-z\d+.-]*:[^\s:]\S*)/i.exec(line)?.[1];

/** The requests of one headless.page call, over all its steps. */
export class HeadlessRequests {
  private readonly rows: Row[] = [];
  private readonly seen = new Set<string>();
  private readonly ownHosts = new Set<string>();
  private incomplete = false;

  constructor(openedUrls: readonly string[]) {
    for (const url of openedUrls) {
      const host = hostOf(url);
      if (host) this.ownHosts.add(host);
    }
  }

  /** Takes bykit's request section out of a page text and returns the rest. */
  take(text: string): string {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => /^--- network: .+ ---$/.test(line));
    if (start < 0) return text;
    let end = start + 1;
    for (; end < lines.length; end++) {
      const line = lines[end];
      if (/^\(\+\d+ more/.test(line)) this.incomplete = true;
      else if (/^(?:[A-Z]+|\(custom\)) .+ · .+ · .+ · .+$/.test(line)) this.add(line);
      else break;
    }
    return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
  }

  private add(line: string) {
    const url = rowUrl(line);
    if (url) this.seen.add(url.split(/[?#]/)[0]);
    const state = line.split(" ")[1];
    this.rows.push({
      line,
      external: this.isExternal(url),
      failed: /^(?:[45]\d\d|net::|canceled|failed|blocked)/.test(state),
    });
  }

  /** Adds what only the page saw. `output` is the text of a call with `headlessDocumentScript`. */
  addDocument(output: string | undefined) {
    let record: { host?: unknown; full?: unknown; urls?: unknown } | undefined;
    try {
      record = JSON.parse(output?.split("--- eval ---\n").at(-1) ?? "");
    } catch {
      // A page that is gone or blocked has no record.
    }
    if (!record || !Array.isArray(record.urls)) {
      this.incomplete = true;
      return;
    }
    if (record.full === true) this.incomplete = true;
    if (!this.ownHosts.size && typeof record.host === "string" && record.host)
      this.ownHosts.add(record.host);
    for (const url of record.urls) {
      if (typeof url !== "string" || this.seen.has(url)) continue;
      this.seen.add(url);
      const external = this.isExternal(url);
      // The browser asks for it on its own; bykit leaves it out too.
      if (!external && url.endsWith("/favicon.ico")) continue;
      // bykit hides tokens in its rows; a long path part here may be one.
      const shown = url.replace(/[^/]{40,}/g, "…");
      this.rows.push({ line: `${shown} · seen by the page`, external, failed: false });
    }
  }

  /** An address that cannot be read counts as external, so zero means zero. */
  private isExternal(url: string | undefined) {
    if (url && /^(?:data|blob|about|file|javascript|chrome-extension):/i.test(url)) return false;
    const host = url && !url.includes("://…") ? hostOf(url) : undefined;
    return !host || !(isThisComputer(host) || this.ownHosts.has(host));
  }

  report(): string {
    const external = this.rows.filter((row) => row.external);
    const local = this.rows.filter((row) => !row.external);
    local.sort((a, b) => Number(b.failed) - Number(a.failed));
    const failed = this.rows.filter((row) => row.failed).length;
    const list = (rows: Row[], limit: number, what: string) => [
      ...rows.slice(0, limit).map((row) => row.line),
      ...(rows.length > limit ? [`(+${rows.length - limit} more ${what})`] : []),
    ];
    return [
      `=== network: ${this.rows.length} requests, ${failed} failed, ${external.length} external ===`,
      ...list(external, EXTERNAL_ROWS, "external"),
      ...list(local, LOCAL_ROWS, "of this page's host or this computer"),
      ...(this.incomplete ? ["(This list may be incomplete.)"] : []),
    ].join("\n");
  }
}
