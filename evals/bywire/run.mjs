import { it, expect } from "vitest";
import { isDeepStrictEqual } from "node:util";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { cases, fingerprints, promptFor } from "./cases.mjs";
import { adapter, start } from "./adapters.mjs";
import { measure, model } from "./measure.mjs";
const modes = ["raw", "cf", "bywire"];
it("ByWire fixed MCP benchmark v1", async () => {
  const live = process.env.BYWIRE_LIVE === "1";
  for (const c of cases)
    expect(
      createHash("sha256")
        .update(JSON.stringify([promptFor(c), c.tables]))
        .digest("hex"),
    ).toBe(fingerprints[c.id]);
  const mf = await start();
  try {
    for (const mode of modes) {
      const reads = [];
      const { invoke } = await adapter(mf, mode, cases[0].tables, reads);
      const reply = await invoke(
        mode === "cf"
          ? { name: "code", arguments: { code: "async () => (await codemode.samples({})).items" } }
          : mode === "bywire"
            ? {
                name: "bywire",
                arguments: {
                  reads: { s: { server: "bench", tool: "samples", path: "items" } },
                  sortBy: "ms",
                  descending: true,
                  limit: 1,
                },
              }
            : { name: "samples", arguments: {} },
      );
      expect(reads).toEqual(["samples:0"]);
      expect(reply.content[0].text).toContain("49");
      if (mode === "bywire") {
        const { data } = JSON.parse(reply.content[0].text);
        expect(data.rows).toEqual([cases[0].expected]);
        expect(data.hasMore).toBe(true);
        expect(data.nextOffset).toBe(1);
        expect(data.requestId).toEqual(expect.any(String));
        expect(reply.structuredContent).toEqual(JSON.parse(reply.content[0].text));
        expect(reply.structuredContent.untrusted).toBe(true);
      }
    }
    if (!live) return;
    const report = { model, effort: "high", version: 1, codeMode: "0.5.9", runs: [] };
    const root = "temp/local/bywire-results";
    mkdirSync(root, { recursive: true });
    const file = root + "/" + Date.now() + "-" + randomUUID() + ".json";
    for (let round = 0; round < 3; round++)
      for (const [i, c] of cases.entries()) {
        const { id, tables, expected } = c;
        const prompt = promptFor(c);
        const required = Object.entries(tables).flatMap(([name, t]) =>
          t.pages.map((_, i) => name + ":" + i),
        );
        for (let j = 0; j < 3; j++) {
          const mode = modes[(round + i + j) % 3],
            reads = [];
          const result = await measure(await adapter(mf, mode, tables, reads), prompt);
          const verified =
            result.exitCode === 0 &&
            !!result.usage &&
            result.calls.some((x) => !x.error) &&
            required.every((k) => reads.includes(k)) &&
            isDeepStrictEqual(result.answer, expected);
          report.runs.push({
            round,
            id,
            mode,
            prompt,
            hash: fingerprints[id],
            expected,
            reads,
            ...result,
            verified,
          });
          writeFileSync(file, JSON.stringify(report, null, 2));
          console.log(round, id, mode, verified, result.wallMs);
        }
      }
    expect(report.runs.filter((x) => !x.verified).map((x) => [x.id, x.mode, x.round])).toEqual([]);
  } finally {
    await mf.dispose();
  }
});
