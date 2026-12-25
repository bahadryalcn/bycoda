import { afterAll, beforeAll, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { prompt, scenarios } from "./gateway-scenarios.mjs";
import { latencyMs, startGateway } from "./gateway.mjs";
import { measure, model } from "./measure.mjs";

const modes = process.env.GATEWAY_MODES?.split(",") ?? ["raw", "cf", "bywire"];
// One query per task, written the way a model would without a declared output schema.
const queries = {
  lookup: { call: "tracker/get_issue", arguments: { number: 42 }, select: ["state", "comments"] },
  numbered: {
    reads: { a: "tracker/list_issues" },
    code: "m=>({count:m.a({state:'open'}).filter(r=>!r.assignee&&r.labels.some(l=>l.name==='bug')).length})",
  },
  bodies: {
    call: "tracker/list_issues",
    arguments: { state: "open" },
    max: "comments",
    select: ["number", "comments"],
  },
  nested: {
    reads: { a: "workspace/query_database" },
    code: "m=>{const s={done:0,doing:0,none:0};for(const p of m.a({database_id:'roadmap'}))s[p.properties.Status.select?.name.toLowerCase()??'none']+=p.properties.Estimate.number??0;return s}",
  },
  keyset: {
    reads: { a: "payments/list_charges" },
    code: "m=>{const f=m.a().filter(r=>r.status==='failed');return {count:f.length,cents:f.reduce((s,r)=>s+r.amount,0)}}",
  },
  join: {
    reads: { a: "crm/list_customers", b: "payments/list_charges" },
    code: "m=>{const ok=new Set(m.b().filter(r=>r.status==='succeeded').map(r=>r.customer));return {count:m.a().filter(r=>r.plan==='pro'&&!ok.has(r.id)).length}}",
  },
  catalog: {
    call: "operations/list_deployments",
    code: "rows=>({count:rows.filter(r=>r.environment==='production'&&r.outcome==='failed').length})",
  },
  broken: { reads: { a: "payments/list_charges" }, code: "m=>({count:m.a().length})" },
  references: {
    reads: { list: "mail/list_messages", get: "mail/get_message" },
    code: "m=>{const r=m.list().map(x=>m.get({id:x.id})[0]).filter(x=>x.labelIds.includes('UNREAD')&&x.labelIds.includes('INVOICE'));return {count:r.length,bytes:r.reduce((s,x)=>s+x.sizeEstimate,0)}}",
  },
  optional: {
    call: "calendar/list_events",
    code: "rows=>({count:rows.filter(e=>e.start.dateTime&&(e.attendees??[]).filter(a=>a.responseStatus==='accepted').length>=3).length})",
  },
  revenue: {
    call: "shop/list_orders",
    code: "rows=>{const t={};for(const o of rows)if(o.status==='delivered')t[o.region]=(t[o.region]??0)+o.lines.reduce((s,l)=>s+l.quantity*l.unit_price,0);const [region,cents]=Object.entries(t).sort((a,b)=>b[1]-a[1])[0];return {region,cents}}",
  },
  stock: {
    reads: { p: "catalog/list_products", s: "warehouse/list_movements" },
    code: "m=>{const n={};for(const x of m.s())n[x.sku]=(n[x.sku]??0)+(x.direction==='in'?x.quantity:-x.quantity);return {count:m.p().filter(p=>p.active&&(n[p.sku]??0)<p.reorder_level).length}}",
  },
  tickets: {
    call: "desk/search_tickets",
    code: "rows=>({count:rows.filter(({fields:f})=>f.status.name==='Blocked'&&f.priority.name==='High'&&!f.assignee).length})",
  },
  members: {
    reads: { p: "forge/list_projects", u: "forge/list_members" },
    code: "m=>({count:new Set(m.p().filter(p=>p.archived).flatMap(p=>m.u({project_id:p.id}).map(u=>u.login))).size})",
  },
  logs: {
    call: "logs/query_logs",
    arguments: { limit: 500 },
    code: "rows=>{const e=rows.filter(r=>r.service==='auth'&&r.level==='ERROR');return {count:e.length,longest:Math.max(...e.map(r=>r.duration_ms))}}",
  },
};

let gateway;
const fixedQuery = (id, names) =>
  JSON.parse(JSON.stringify(queries[id]).replace(/"(\w+)\//g, (_, name) => `"${names[name]}/`));
beforeAll(async () => {
  gateway = await startGateway();
}, 60_000);
afterAll(async () => await gateway?.close());

it.each(scenarios)("answers $id through the shipped gateway", async (scenario) => {
  const { tools, instructions, names, invoke } = await gateway.adapter(scenario, "bywire");
  expect(tools.map((tool) => tool.name)).toEqual(["bywire"]);
  expect(instructions).toContain("bywire");
  const reply = await invoke({ name: "bywire", arguments: fixedQuery(scenario.id, names) });
  if (scenario.id === "broken") {
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("MCP read failed");
    return;
  }
  expect(reply.isError, reply.content[0].text).not.toBe(true);
  expect(JSON.parse(reply.content[0].text).data.rows).toEqual([scenario.expected]);
  // A later run finds every connection indexed.
  const later = await gateway.adapter(scenario, "bywire");
  expect(later.names).toEqual(names);
  // The read above also taught the Host the reply fields of the tool.
  expect(later.instructions).toMatch(/=>\(?\{/);
  const session = await gateway.adapter(scenario, "session");
  expect(session.instructions).toMatch(/=>\(?\{/);
  expect(session.instructions.length).toBeLessThanOrEqual(2_000);
  expect(session.tools.map((tool) => tool.name)).toContain("bywire");
  const listed = await gateway.adapter(scenario, "cf");
  expect(listed.tools.length).toBeGreaterThan(0);
});

const rounds = Number(process.env.GATEWAY_ROUNDS ?? 0);
it.runIf(rounds > 0)("compares the three connections with a model", async () => {
  // A fresh Host, so round 0 measures ByWire before it has seen any reply.
  const gateway = await startGateway();
  const dir = "temp/local/bywire-results";
  mkdirSync(dir, { recursive: true });
  // GATEWAY_RESUME continues an interrupted series; finished runs are never repeated.
  const resume = process.env.GATEWAY_RESUME;
  const file = resume ?? `${dir}/gateway-${randomUUID()}.json`;
  console.log(file);
  const only = process.env.GATEWAY_ONLY?.split(",");
  const chosen = scenarios.filter(({ id }) => !only || only.includes(id));
  const report = resume
    ? JSON.parse(readFileSync(resume, "utf8"))
    : { version: 5, model, rounds, latencyMs, effort: "high", runs: [] };
  expect(report).toMatchObject({ version: 5, model, rounds, latencyMs });
  // Sessions are measured in a project that has used its MCP servers before.
  if (modes.some((mode) => mode.startsWith("session"))) {
    expect(modes, "ByWire round 0 needs a Host that has seen no reply").not.toContain("bywire");
    for (const scenario of chosen) {
      const { names, invoke } = await gateway.adapter(scenario, "bywire");
      await invoke({ name: "bywire", arguments: fixedQuery(scenario.id, names) });
    }
  }
  for (let round = 0; round < rounds; round++)
    for (const [i, scenario] of chosen.entries())
      for (let j = 0; j < modes.length; j++) {
        const mode = modes[(round + i + j) % modes.length];
        if (report.runs.some((r) => r.id === scenario.id && r.round === round && r.mode === mode))
          continue;
        const { names: _names, ...adapter } = await gateway.adapter(scenario, mode);
        gateway.reads.count = 0;
        const requests = [];
        const result = await measure(
          {
            ...adapter,
            invoke: (params) => {
              requests.push(params.arguments);
              return adapter.invoke(params);
            },
          },
          prompt(scenario),
        );
        if (result.providerError) throw Error(result.providerError);
        report.runs.push({
          id: scenario.id,
          round,
          mode,
          ...(scenario.heldOut ? { heldOut: true } : {}),
          hash: createHash("sha256")
            .update(JSON.stringify([prompt(scenario), scenario.servers, scenario.expected]))
            .digest("hex"),
          expected: scenario.expected,
          upstreamReads: gateway.reads.count,
          requests,
          ...result,
          verified:
            result.exitCode === 0 &&
            result.calls.length > 0 &&
            isDeepStrictEqual(result.answer, scenario.expected),
        });
        writeFileSync(file, JSON.stringify(report, null, 2));
        const last = report.runs.at(-1);
        console.log(round, scenario.id, mode, last.verified, result.wallMs, result.calls.length);
      }
  await gateway.close();
});
