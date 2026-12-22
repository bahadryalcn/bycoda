import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { byfuseToolFor, byfuseCall } from "../../host/mcp/http/byfuse";
import { compactByfuseResult } from "../../host/mcp/http/byfuse-result";
import { formatExternalMcpResult } from "../../host/conversation/conversation-external-mcp-tools";
import { executePlan } from "../../host/mcp/hub/execution-plan";
import { describe, getPage } from "./cases.mjs";
const deps = resolve(process.env.BENCH_DEPS || "temp/local/byfuse-deps");
const vendor = createRequire(resolve(deps, "package.json"));
function schema(t) {
  return {
    type: "object",
    required: ["items"],
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          required: Object.keys(t.fields),
          properties: Object.fromEntries(
            Object.entries(t.fields).map(([k, type]) => [k, { type }]),
          ),
        },
      },
      ...(t.typed ? { nextCursor: { type: "string" } } : {}),
    },
  };
}
const inputSchema = {
  type: "object",
  properties: { cursor: { type: "string" } },
  additionalProperties: false,
};
export async function start(entry = "evals/byfuse/worker.mjs") {
  const version = JSON.parse(
    readFileSync(resolve(deps, "node_modules/@cloudflare/codemode/package.json"), "utf8"),
  ).version;
  if (version !== "0.5.9") throw Error("Benchmark v1 requires @cloudflare/codemode 0.5.9");
  const { Miniflare } = vendor("miniflare");
  const { outputFiles } = await vendor("esbuild").build({
    entryPoints: [entry],
    nodePaths: [resolve(deps, "node_modules")],
    bundle: true,
    write: false,
    platform: "neutral",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["module", "main"],
    format: "esm",
    external: ["cloudflare:*", "node:*"],
  });
  return new Miniflare({
    host: "127.0.0.1",
    port: 0,
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    workerLoaders: { LOADER: {} },
    outboundService: () => new Response(null, { status: 403 }),
  });
}
export async function adapter(mf, mode, tables, reads) {
  const availableReads = Object.keys(tables).map((name) => "bench/" + name);
  async function cf(params) {
    const r = await mf.dispatchFetch("http://localhost/", {
      method: "POST",
      body: JSON.stringify({ params, tables }),
    });
    if (!r.ok) throw Error((await r.text()).slice(0, 300));
    const data = await r.json();
    reads.push(...data.reads);
    return data.result;
  }
  const tools =
    mode === "cf"
      ? (await cf()).tools
      : mode === "byfuse"
        ? [byfuseToolFor(availableReads)]
        : Object.entries(tables).map(([name, t]) => ({
            name,
            description: describe(t),
            inputSchema,
            ...(t.typed ? { outputSchema: schema(t) } : {}),
          }));
  return {
    tools,
    async invoke(p) {
      if (!tools.some((t) => t.name === p.name)) throw Error("Unknown tool");
      if (mode === "cf") return cf(p);
      const read = (name, args) => getPage(tables, name, args ?? {}, reads);
      if (mode === "raw") {
        const page = read(p.name, p.arguments);
        return {
          content: [{ type: "text", text: JSON.stringify(page) }],
          ...(tables[p.name].typed ? { structuredContent: page } : {}),
        };
      }
      const data = await executePlan(
        byfuseCall(p.arguments, availableReads).input,
        async (s) => {
          if (s.server !== "bench" || !Object.hasOwn(tables, s.tool))
            throw Error("Use server bench and a listed tool");
          return { inputSchema, outputSchema: schema(tables[s.tool]) };
        },
        async (s) => ({
          text: "",
          isError: false,
          truncated: false,
          omittedParts: 0,
          structuredContent: read(s.tool, s.arguments),
        }),
      );
      return formatExternalMcpResult({
        untrusted: true,
        source: "mcp-server",
        data: compactByfuseResult(data),
      });
    },
  };
}
