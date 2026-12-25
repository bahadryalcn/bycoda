import { strict as assert } from "node:assert";
import { adapter } from "./adapters.mjs";

// Reference programs only. No provider or prompt is involved in this pass.
const lookup = (m) => ({
  state: m.releases({}).find((x) => x.build === 403 && x.region === "eu")?.state,
});
const late = (m) => {
  const rows = m.tickets({}).filter((x) => x.open && x.late);
  return { count: rows.length, minutes: rows.reduce((s, x) => s + x.minutes, 0) };
};
const reconcile = (m) => {
  const settled = new Set(
    m
      .payments({})
      .filter((x) => x.settled)
      .map((x) => x.order),
  );
  const unpaid = m.orders({}).filter((x) => !settled.has(x.id));
  return { count: unpaid.length, cents: unpaid.reduce((n, x) => n + x.cents, 0) };
};
const programs = {
  lookup,
  narrow: late,
  wide: late,
  reconcile,
  zero: late,
  native: (m) => m.lateOpenTicketSummary({})[0],
};
async function collect(read) {
  const rows = [];
  let cursor;
  do {
    const page = await read(cursor ? { cursor } : {});
    if (!Array.isArray(page.items)) throw Error("Invalid page");
    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}
function counts(rows) {
  return {
    ok: rows.filter((x) => x.outcome === "ok").length,
    fail: rows.filter((x) => x.outcome === "fail").length,
  };
}
export async function reference(mf, c, mode) {
  const reads = [];
  const { invoke } = await adapter(mf, mode, c.tables, reads);
  const names = Object.keys(c.tables);
  let bytes = 0,
    notesExposed = false,
    calls = 0;
  async function call(name, args) {
    calls++;
    const response = await invoke({ name, arguments: args });
    const text = response.content.map((x) => x.text).join("");
    bytes += Buffer.byteLength(text);
    notesExposed ||= JSON.stringify(response).includes("NOTE_");
    if (response.isError) throw Error(text);
    return JSON.parse(text);
  }
  const program = programs[c.id];
  async function execute() {
    if (mode === "raw") {
      const data = {};
      for (const name of names) {
        const rows = await collect((args) => call(name, args));
        data[name] = () => rows;
      }
      return program ? program(data) : counts(data.audit());
    }
    if (mode === "cf") {
      const setup = names
        .map((name) => "const " + name + "=await collect(args=>codemode." + name + "(args));")
        .join("\n");
      const methods = names.map((name) => name + ":()=>" + name).join(",");
      const expression = program
        ? "(" + program.toString() + ")({" + methods + "})"
        : "(" + counts.toString() + ")(audit)";
      return call("code", {
        code: "async ()=>{" + collect.toString() + "\n" + setup + "\nreturn " + expression + "}",
      });
    }
    const { data } = await call("bywire", {
      reads: Object.fromEntries(names.map((name) => [name, "bench/" + name + "#items"])),
      ...(c.id === "native" ? {} : program ? { code: program.toString() } : { groupBy: "outcome" }),
    });
    if (program) return data.rows[0];
    return Object.fromEntries(data.rows.map((r) => [r.key, r.count]));
  }
  let answer;
  try {
    answer = await execute();
  } catch (error) {
    if (!reads.includes("audit:3:unavailable")) throw error;
    answer = { incomplete: true };
  }
  assert.deepEqual(
    answer,
    c.expected,
    c.id + " " + mode + " " + JSON.stringify(answer).slice(0, 200),
  );
  for (const [name, t] of Object.entries(c.tables))
    for (const i of t.pages.keys())
      assert.ok(
        reads.includes(name + ":" + i + (t.unavailable === String(i) ? ":unavailable" : "")),
      );
  if (c.id === "wide") assert.equal(notesExposed, mode === "raw");
  return {
    id: c.id,
    mode,
    answer,
    reads,
    calls,
    notesExposed,
    textBytes: c.id === "missing" ? null : bytes,
  };
}
