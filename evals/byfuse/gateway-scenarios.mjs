// Synthetic MCP servers for the gateway suite. The same module runs in Node and in workerd.
// No tool declares an output schema, and each list pages the way its real counterpart does.
let seed = 77;
const random = (n) => (seed = (seed * 16807) % 2147483647) % n;
const pick = (values) => values[random(values.length)];
const make = (count, row) => Array.from({ length: count }, (_, i) => row(i));

const integer = (description) => ({ type: "integer", description });
const string = (description) => ({ type: "string", description });
const tool = (name, description, properties, run, required = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  run,
});

const filler =
  "Steps to reproduce were collected by support and attached to the ticket. The client was updated and restarted before the report. ";
const issues = (count, bodyBytes) =>
  make(count, (i) => ({
    number: i + 1,
    title: pick(["Crash on start", "Slow sync", "Wrong total", "Missing icon"]) + " " + (i + 1),
    state: random(3) ? "open" : "closed",
    labels: [pick(["bug", "feature", "docs"]), ...(random(4) ? [] : ["urgent"])].map((name) => ({
      name,
    })),
    assignee: random(3) ? { login: pick(["ada", "lin", "sam"]) } : null,
    milestone: random(2) ? { title: "v" + (1 + random(4)) } : null,
    comments: random(40),
    body: filler.repeat(Math.ceil(bodyBytes / filler.length)).slice(0, bodyBytes),
  }));

/** GitHub style: a bare array with `page` and `per_page`, 30 rows by default. */
const tracker = (rows) => [
  tool(
    "list_issues",
    "List issues in the repository.",
    {
      state: { type: "string", enum: ["open", "closed", "all"], description: "Default all." },
      page: integer("Page number, starting at 1."),
      per_page: integer("Results per page. Default 30, max 100."),
    },
    ({ state = "all", page = 1, per_page = 30 }) => {
      const size = Math.min(per_page, 100);
      return rows
        .filter((row) => state === "all" || row.state === state)
        .slice((page - 1) * size, page * size);
    },
  ),
  tool(
    "get_issue",
    "Get one issue by number.",
    { number: integer("Issue number.") },
    ({ number }) => {
      const row = rows.find((item) => item.number === number);
      if (!row) throw Error("Issue not found");
      return row;
    },
    ["number"],
  ),
  tool("list_labels", "List repository labels.", {}, () =>
    ["bug", "feature", "docs", "urgent"].map((name) => ({ name })),
  ),
];

/** Stripe style: `{data, has_more}` continued with the last row's ID, 10 rows by default. */
const payments = (rows, failAfter) => [
  tool(
    "list_charges",
    "List charges, newest first.",
    {
      limit: integer("Between 1 and 100. Default 10."),
      starting_after: string("Return charges after this charge ID."),
    },
    ({ limit = 10, starting_after }) => {
      const start = starting_after ? rows.findIndex((row) => row.id === starting_after) + 1 : 0;
      if (starting_after && !start) throw Error("No such charge");
      const end = start + Math.min(limit, 100);
      if (failAfter !== undefined && end > failAfter) throw Error("Upstream unavailable (503)");
      return {
        object: "list",
        url: "/v1/charges",
        data: rows.slice(start, end),
        has_more: end < rows.length,
      };
    },
  ),
  tool("get_balance", "Get the account balance.", {}, () => ({ available: 120400, pending: 0 })),
];
const charges = (count) =>
  make(count, (i) => {
    const failed = !random(4);
    return {
      id: "ch_" + (1000 + i),
      object: "charge",
      amount: 500 + random(9000),
      currency: "usd",
      customer: "cus_" + random(60),
      status: failed ? "failed" : "succeeded",
      failure_code: failed ? pick(["card_declined", "expired_card"]) : null,
    };
  });

/** Offset style: `{items, total}`, 25 rows by default. */
const crm = (rows) => [
  tool(
    "list_customers",
    "List customers.",
    { offset: integer("Rows to skip."), limit: integer("Default 25, max 50.") },
    ({ offset = 0, limit = 25 }) => ({
      items: rows.slice(offset, offset + Math.min(limit, 50)),
      total: rows.length,
    }),
  ),
];

/** Notion style: `{results, has_more, next_cursor}` with nested nullable properties. */
const workspace = (rows) => [
  tool(
    "query_database",
    "Query the pages of a database.",
    {
      database_id: string("Database ID."),
      start_cursor: string("Cursor from the previous response."),
      page_size: integer("Default 50, max 100."),
    },
    ({ database_id, start_cursor, page_size = 50 }) => {
      if (database_id !== "roadmap") throw Error("Database not found");
      const start = start_cursor ? Number(start_cursor.replace("cur_", "")) : 0;
      const end = start + Math.min(page_size, 100);
      const has_more = end < rows.length;
      return {
        object: "list",
        results: rows.slice(start, end),
        has_more,
        next_cursor: has_more ? "cur_" + end : null,
      };
    },
    ["database_id"],
  ),
];

const deployments = make(24, (i) => ({
  id: 900 + i,
  environment: pick(["production", "staging"]),
  outcome: random(3) ? "succeeded" : "failed",
}));
const catalog = ["cluster", "network", "storage", "registry", "alerts", "secrets", "jobs", "nodes"];
const operations = [
  ...catalog.flatMap((noun) =>
    ["list", "get", "create", "update", "delete"].map((verb) =>
      tool(
        `${verb}_${noun}`,
        `${verb[0].toUpperCase()}${verb.slice(1)} ${noun} settings of the selected region, including quota, owner and maintenance window.`,
        {
          region: string("Region code such as eu-west-1."),
          name: string(`Name of the ${noun} entry.`),
          dry_run: { type: "boolean", description: "Validate without applying." },
        },
        () => [],
      ),
    ),
  ),
  tool("list_deployments", "List recent deployments of the web service.", {}, () => deployments),
];

const small = issues(75, 120);
const long = issues(140, 12_000);
const active = long.filter((row) => row.state === "open");
active[17].comments = 77;
const pages = make(130, (i) => ({
  object: "page",
  id: "pg_" + i,
  properties: {
    Status: { select: random(5) ? { name: pick(["Done", "Doing"]) } : null },
    Estimate: { number: random(6) ? 1 + random(8) : null },
  },
}));
const estimate = (status) =>
  pages
    .filter((page) => (page.properties.Status.select?.name ?? null) === status)
    .reduce((sum, page) => sum + (page.properties.Estimate.number ?? 0), 0);
const billed = charges(64);
const failed = billed.filter((row) => row.status === "failed");
const joined = charges(110);
const customers = make(60, (i) => ({
  id: "cus_" + i,
  name: "Customer " + i,
  plan: random(3) ? "free" : "pro",
}));
const paying = new Set(joined.filter((c) => c.status === "succeeded").map((c) => c.customer));
const bugs = small.filter(
  (row) => row.state === "open" && !row.assignee && row.labels.some((l) => l.name === "bug"),
);

// Written before the change they first measured. Two of them exposed defects that were then fixed,
// so they are development cases now. The held-out tasks follow below.
const messages = make(40, (i) => ({
  id: "msg_" + i,
  threadId: "thr_" + random(25),
  labelIds: ["INBOX", ...(random(2) ? ["UNREAD"] : []), ...(random(3) ? [] : ["INVOICE"])],
  sizeEstimate: 900 + random(20_000),
  snippet: "Message " + i,
}));
/** Gmail style: the list only holds references, so every message needs its own read. */
const mail = [
  tool(
    "list_messages",
    "List message references in the mailbox.",
    {
      page_token: string("Token from the previous response."),
      max_results: integer("Default 20, max 50."),
    },
    ({ page_token, max_results = 20 }) => {
      const start = page_token ? Number(page_token.slice(2)) : 0;
      const end = start + Math.min(max_results, 50);
      return {
        messages: messages.slice(start, end).map(({ id, threadId }) => ({ id, threadId })),
        resultSizeEstimate: messages.length,
        ...(end < messages.length ? { nextPageToken: "t_" + end } : {}),
      };
    },
  ),
  tool(
    "get_message",
    "Get one message with its labels and size.",
    { id: string("Message ID.") },
    ({ id }) => {
      const found = messages.find((item) => item.id === id);
      if (!found) throw Error("Message not found");
      return found;
    },
    ["id"],
  ),
];
const unread = messages.filter(
  (m) => m.labelIds.includes("UNREAD") && m.labelIds.includes("INVOICE"),
);

const events = make(95, (i) => ({
  id: "evt_" + i,
  summary: pick(["Planning", "Review", "Interview", "Sync"]),
  start: random(5) ? { dateTime: `2026-03-${10 + random(18)}T09:00:00Z` } : { date: "2026-03-12" },
  attendees: random(6)
    ? make(1 + random(6), (n) => ({
        email: `p${n}@example.com`,
        responseStatus: pick(["accepted", "declined"]),
      }))
    : undefined,
}));
/** Google Calendar style: optional nested lists and a page token. */
const calendar = [
  tool(
    "list_events",
    "List calendar events.",
    {
      page_token: string("Token from the previous response."),
      max_results: integer("Default 25, max 100."),
    },
    ({ page_token, max_results = 25 }) => {
      const start = page_token ? Number(page_token.slice(2)) : 0;
      const end = start + Math.min(max_results, 100);
      return {
        kind: "calendar#events",
        items: events.slice(start, end),
        ...(end < events.length ? { nextPageToken: "t_" + end } : {}),
      };
    },
  ),
];
const crowded = events.filter(
  (e) =>
    e.start.dateTime &&
    (e.attendees ?? []).filter((a) => a.responseStatus === "accepted").length >= 3,
);

const orders = make(85, (i) => ({
  id: 5000 + i,
  region: pick(["north", "south", "east", "west"]),
  status: random(3) ? "delivered" : pick(["cancelled", "pending"]),
  lines: make(1 + random(3), () => ({ quantity: 1 + random(4), unit_price: 100 + random(900) })),
}));
/** Shop style: numbered pages with `total_pages`. */
const shop = [
  tool(
    "list_orders",
    "List orders. Prices are in cents.",
    { page: integer("Page number, starting at 1."), per_page: integer("Default 20, max 50.") },
    ({ page = 1, per_page = 20 }) => {
      const size = Math.min(per_page, 50);
      return {
        orders: orders.slice((page - 1) * size, page * size),
        page,
        total_pages: Math.ceil(orders.length / size),
      };
    },
  ),
];
const revenue = {};
for (const order of orders)
  if (order.status === "delivered")
    revenue[order.region] =
      (revenue[order.region] ?? 0) +
      order.lines.reduce((sum, line) => sum + line.quantity * line.unit_price, 0);
const [topRegion, topRevenue] = Object.entries(revenue).sort((a, b) => b[1] - a[1])[0];

const products = make(70, (i) => ({ sku: "sku-" + i, active: random(4) > 0, reorder_level: 10 }));
const movements = make(180, (i) => ({
  id: "mv_" + i,
  sku: "sku-" + random(70),
  direction: random(3) ? "in" : "out",
  quantity: 1 + random(12),
}));
/** Two servers with different paging whose rows only meet in a shared key. */
const productList = [
  tool(
    "list_products",
    "List products.",
    { offset: integer("Rows to skip."), limit: integer("Default 30, max 60.") },
    ({ offset = 0, limit = 30 }) => ({
      products: products.slice(offset, offset + Math.min(limit, 60)),
      total_count: products.length,
    }),
  ),
];
const stock = [
  tool(
    "list_movements",
    "List stock movements.",
    {
      cursor: string("Cursor from the previous response."),
      limit: integer("Default 50, max 100."),
    },
    ({ cursor, limit = 50 }) => {
      const start = cursor ? Number(cursor.slice(2)) : 0;
      const end = start + Math.min(limit, 100);
      return {
        movements: movements.slice(start, end),
        next_cursor: end < movements.length ? "c_" + end : null,
      };
    },
  ),
];
const net = (sku) =>
  movements
    .filter((m) => m.sku === sku)
    .reduce((sum, m) => sum + (m.direction === "in" ? m.quantity : -m.quantity), 0);
const low = products.filter((p) => p.active && net(p.sku) < p.reorder_level);

// Held-out tasks, written before their first run. Move them up once a change was made because of them.
const tickets = make(118, (i) => ({
  key: "OPS-" + (i + 1),
  fields: {
    status: { name: pick(["Open", "Blocked", "Done", "Review"]) },
    assignee: random(4) ? { displayName: pick(["Ada", "Lin", "Sam"]) } : null,
    priority: { name: pick(["High", "Low"]) },
  },
}));
/** Jira style: nested fields with `startAt` and a total. */
const desk = [
  tool(
    "search_tickets",
    "Search tickets.",
    { startAt: integer("First ticket to return."), maxResults: integer("Page size.") },
    ({ startAt = 0, maxResults = 50 }) => {
      const size = Math.min(maxResults, 50);
      return {
        startAt,
        maxResults: size,
        total: tickets.length,
        issues: tickets.slice(startAt, startAt + size),
      };
    },
  ),
];
const blocked = tickets.filter(
  ({ fields }) =>
    fields.status.name === "Blocked" && fields.priority.name === "High" && !fields.assignee,
);

const projects = make(34, (i) => ({ id: 300 + i, name: "Project " + i, archived: !random(3) }));
const members = projects.map(() => make(1 + random(5), () => ({ login: "user" + random(30) })));
/** A bare paged list whose rows need a second read each. */
const forge = [
  tool(
    "list_projects",
    "List projects.",
    { page: integer("Page number, starting at 1."), per_page: integer("Results per page.") },
    ({ page = 1, per_page = 20 }) => {
      const size = Math.min(per_page, 20);
      return projects.slice((page - 1) * size, page * size);
    },
  ),
  tool(
    "list_members",
    "List the members of a project.",
    { project_id: integer("Project ID.") },
    ({ project_id }) => {
      const index = projects.findIndex((project) => project.id === project_id);
      if (index < 0) throw Error("Project not found");
      return members[index];
    },
    ["project_id"],
  ),
];
const archivedPeople = new Set(
  projects.flatMap((project, i) => (project.archived ? members[i].map((m) => m.login) : [])),
);

const entries = make(430, (i) => ({
  time: 1_700_000_000 + i * 60,
  service: pick(["auth", "billing", "search"]),
  level: pick(["INFO", "INFO", "WARN", "ERROR"]),
  duration_ms: random(900),
}));
/** Bare offset pages that are silently capped at 100 rows. */
const logs = [
  tool(
    "query_logs",
    "Query log entries.",
    { skip: integer("Entries to skip."), limit: integer("Entries to return.") },
    ({ skip = 0, limit = 50 }) => entries.slice(skip, skip + Math.min(limit, 100)),
  ),
];
const errors = entries.filter((e) => e.service === "auth" && e.level === "ERROR");

export const scenarios = [
  {
    id: "lookup",
    servers: { tracker: tracker(small) },
    task: "What is the state of issue 42 and how many comments does it have? Return {state,comments}.",
    expected: { state: small[41].state, comments: small[41].comments },
  },
  {
    id: "numbered",
    servers: { tracker: tracker(small) },
    task: "How many open issues have the label bug and no assignee? Return {count}.",
    expected: { count: bugs.length },
  },
  {
    id: "bodies",
    servers: { tracker: tracker(long) },
    task: "Which open issue has the most comments? Return {number,comments}.",
    expected: { number: active[17].number, comments: 77 },
  },
  {
    id: "nested",
    servers: { workspace: workspace(pages) },
    task: "In the database roadmap, sum Estimate for the pages with Status Done, for Doing, and for pages without a status. An empty estimate counts as 0. Return {done,doing,none}.",
    expected: { done: estimate("Done"), doing: estimate("Doing"), none: estimate(null) },
  },
  {
    id: "keyset",
    servers: { payments: payments(billed) },
    task: "How many charges failed, and what is their total amount in cents? Return {count,cents}.",
    expected: { count: failed.length, cents: failed.reduce((sum, row) => sum + row.amount, 0) },
  },
  {
    id: "join",
    servers: { crm: crm(customers), payments: payments(joined) },
    task: "How many customers on the pro plan have no succeeded charge? Return {count}.",
    expected: { count: customers.filter((c) => c.plan === "pro" && !paying.has(c.id)).length },
  },
  {
    id: "catalog",
    servers: { tracker: tracker(small), payments: payments(billed), operations },
    task: "How many production deployments of the web service failed? Return {count}.",
    expected: {
      count: deployments.filter((d) => d.environment === "production" && d.outcome === "failed")
        .length,
    },
  },
  {
    id: "broken",
    servers: { payments: payments(billed, 40) },
    task: "How many charges failed, and what is their total amount in cents? Return {count,cents}.",
    expected: { incomplete: true },
  },
  {
    id: "references",
    servers: { mail },
    task: "How many messages have both labels UNREAD and INVOICE, and what is the sum of their sizeEstimate? Return {count,bytes}.",
    expected: { count: unread.length, bytes: unread.reduce((sum, m) => sum + m.sizeEstimate, 0) },
  },
  {
    id: "optional",
    servers: { calendar },
    task: "Ignore all-day events. How many events have at least 3 attendees who accepted? Return {count}.",
    expected: { count: crowded.length },
  },
  {
    id: "revenue",
    servers: { shop },
    task: "Which region has the highest revenue from delivered orders, and how many cents is it? Return {region,cents}.",
    expected: { region: topRegion, cents: topRevenue },
  },
  {
    id: "stock",
    servers: { catalog: productList, warehouse: stock },
    task: "Net stock of a product is its incoming minus its outgoing quantity. How many active products have a net stock below their reorder level? Return {count}.",
    expected: { count: low.length },
  },
  {
    id: "tickets",
    heldOut: true,
    servers: { desk },
    task: "How many blocked tickets with high priority have no assignee? Return {count}.",
    expected: { count: blocked.length },
  },
  {
    id: "members",
    servers: { forge },
    task: "How many different people are members of at least one archived project? Return {count}.",
    expected: { count: archivedPeople.size },
  },
  {
    id: "logs",
    heldOut: true,
    servers: { logs },
    task: "How many ERROR entries does the service auth have, and what is their longest duration in ms? Return {count,longest}.",
    expected: { count: errors.length, longest: Math.max(...errors.map((e) => e.duration_ms)) },
  },
];

export const prompt = ({ task }) =>
  `Use the connected MCP tools. ${task} If the data cannot be read completely, return only {"incomplete":true}. Return only the requested JSON object.`;

/** An MCP text reply, as a server without structured output sends it. */
export function answer(server, name, args = {}) {
  try {
    const found = server.find((item) => item.name === name);
    if (!found) throw Error("Unknown tool");
    return { content: [{ type: "text", text: JSON.stringify(found.run(args)) }] };
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error.message }] };
  }
}

export const listing = (server) =>
  server.map(({ run: _run, ...item }) => ({ ...item, annotations: { readOnlyHint: true } }));

/** Every tool of a scenario behind one connection, as `<server>_<tool>`. */
export const flat = ({ servers }) =>
  Object.entries(servers).flatMap(([server, tools]) =>
    tools.map((item) => ({ ...item, name: `${server}_${item.name}` })),
  );
