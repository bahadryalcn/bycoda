import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

function check(valid) {
  if (!valid) throw new Error("Unsupported generation metadata");
}

// Only decode nonnegative safe integers and length-delimited fields. A different
// wire layout, truncated value or duplicate scalar invalidates the whole turn.
function cursor(bytes) {
  let offset = 0;
  function integer() {
    let value = 0;
    for (let factor = 1; factor <= Number.MAX_SAFE_INTEGER; factor *= 128) {
      const byte = bytes[offset++];
      check(byte !== undefined);
      value += (byte & 127) * factor;
      check(Number.isSafeInteger(value));
      if (byte < 128) return value;
    }
    throw new Error("Invalid integer");
  }
  return { integer, position: () => offset };
}

function fields(bytes, wanted, allowed = wanted) {
  const values = new Map();
  let offset = 0;
  while (offset < bytes.length) {
    const reader = cursor(bytes.subarray(offset));
    const tag = reader.integer();
    const field = Math.floor(tag / 8);
    check(
      field > 0 &&
        (allowed === null || allowed.includes(field)) &&
        (tag % 8 === 0 || tag % 8 === 2),
    );
    const value = reader.integer();
    offset += reader.position();
    const end = offset + (tag % 8 === 2 ? value : 0);
    check(end <= bytes.length);
    if (wanted.includes(field)) {
      check(!values.has(field));
      values.set(field, tag % 8 === 2 ? bytes.subarray(offset, end) : value);
    }
    offset = end;
  }
  return values;
}

// gen_metadata can contain entire prompts. They stay in this worker: only the wire headers,
// generation.usage (1.4), the model name (1.19) and the packed step indices (2) are decoded.
// A long conversation repeats one field per earlier message, so only the blob size is bounded.
function generation(blobs, row) {
  check(row.size > 0 && row.size <= 64 * 1024 * 1024);
  const blob = blobs.get(row.idx)?.data;
  check(blob instanceof Uint8Array && blob.length === row.size);
  const read = (offset, size) => blob.subarray(offset, offset + size);
  function find(start, end, target, optional = false) {
    let result;
    for (let pos = start; pos < end;) {
      const reader = cursor(read(pos, Math.min(12, end - pos)));
      const tag = reader.integer();
      const value = reader.integer();
      check(tag >= 8 && (tag % 8 === 0 || tag % 8 === 2));
      pos += reader.position();
      const next = pos + (tag % 8 === 2 ? value : 0);
      check(next <= end);
      if (Math.floor(tag / 8) === target) {
        check(!result && tag % 8 === 2);
        result = [pos, next];
      }
      pos = next;
    }
    check(result || optional);
    return result;
  }
  const [c, d] = find(0, row.size, 2);
  check(d - c <= 4096);
  const indices = cursor(read(c, d - c));
  const step = indices.integer();
  if (row.boundary) return { step };
  const [start, end] = find(0, row.size, 1);
  const [a, b] = find(start, end, 4);
  check(b - a <= 2048);
  if (row.final) check(indices.position() === d - c);
  while (indices.position() < d - c) check(indices.integer() > step);
  // Restrict zero-default interpretation to the observed counter schema.
  const data = fields(read(a, b - a), [1, 2, 3, 5, 9, 10], [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12]);
  const input = data.get(2),
    output = data.get(3);
  // Proto3 omits default-valued scalar fields, including zero cache reads.
  const cache = data.get(5) ?? 0;
  const thinking = data.get(9) ?? 0,
    text = data.get(10) ?? 0;
  check([data.get(1), input, output, cache, thinking, text].every(Number.isSafeInteger));
  check(data.get(1) > 0 && output > 0 && thinking + text === output);
  if (!row.named) return { step, input, output, cache };
  const name = find(start, end, 19, true);
  const model = name ? Buffer.from(read(name[0], name[1] - name[0])).toString("utf8") : "";
  check(/^[\w.:/-]{0,120}$/.test(model));
  return { step, input, output, cache, model };
}

function promptTime(stamp) {
  check(stamp instanceof Uint8Array);
  const reader = cursor(stamp);
  check(reader.integer() === 10);
  const length = reader.integer();
  const start = reader.position();
  check(start + length <= stamp.length);
  const time = fields(stamp.subarray(start, start + length), [1, 2]);
  const seconds = time.get(1),
    nanos = time.get(2) ?? 0;
  check(Number.isSafeInteger(seconds) && Number.isSafeInteger(nanos) && nanos < 1e9);
  return seconds * 1000 + Math.floor(nanos / 1e6);
}

function measure(db, { startedAt, endedAt, prompts }) {
  check(Number.isSafeInteger(startedAt) && Number.isSafeInteger(endedAt) && startedAt <= endedAt);
  check(Number.isSafeInteger(prompts) && prompts >= 1 && prompts <= 128);
  const steps = db.prepare(`SELECT idx, step_type, status,
    CASE WHEN step_type=14 THEN substr(metadata,1,20) END AS stamp
    FROM steps ORDER BY idx DESC LIMIT 1024`);
  const responses = [];
  let users = 0,
    previous;
  for (const row of steps.iterate()) {
    check(Number.isSafeInteger(row.idx) && row.idx >= 0);
    if (previous === undefined) check(row.step_type === 15);
    else check(row.idx === previous - 1);
    previous = row.idx;
    if (row.step_type === 15) {
      check(row.status === 3 && responses.length < 128);
      responses.push(row.idx);
    }
    if (row.step_type !== 14) continue;
    check(row.status === 3);
    const at = promptTime(row.stamp);
    check(at >= startedAt && at <= endedAt);
    if (++users === prompts) break;
  }
  check(users === prompts && responses.length);
  // A second unowned prompt in the same interval makes attribution ambiguous.
  if (previous > 0) {
    const prior = db
      .prepare(
        "SELECT substr(metadata,1,20) AS stamp FROM steps WHERE idx < ? AND idx >= ? AND step_type=14 ORDER BY idx DESC LIMIT 1",
      )
      .get(previous, previous - 1024);
    check(prior && promptTime(prior.stamp) < startedAt);
  }
  const rows = db
    .prepare("SELECT idx,length(data) AS size FROM gen_metadata ORDER BY idx DESC LIMIT ?")
    .all(responses.length + 1);
  const previousGeneration = rows.length > responses.length ? rows.pop() : undefined;
  check(rows.length === responses.length);
  check(
    previousGeneration
      ? previous > 0 && previousGeneration.idx === rows.at(-1).idx - 1
      : rows.at(-1).idx === 0,
  );
  const blobs = db.prepare("SELECT data FROM gen_metadata WHERE idx=?");
  if (previousGeneration)
    check(generation(blobs, { ...previousGeneration, boundary: true }).step < previous);
  let inputTokens = 0,
    outputTokens = 0,
    cacheReadTokens = 0;
  for (const [index, row] of rows.entries()) {
    check(Number.isSafeInteger(row.idx) && row.idx >= 0 && row.idx === rows[0].idx - index);
    const call = generation(blobs, { ...row, final: index === 0 });
    check(call.step === responses[index]);
    inputTokens += call.input;
    outputTokens += call.output;
    cacheReadTokens += call.cache;
  }
  check(Number.isSafeInteger(inputTokens + outputTokens + cacheReadTokens));
  return { inputTokens, outputTokens, cacheReadTokens };
}

// Only the opt-in local audit requests these metadata fields. Original (4) and
// executed (29) run_command must share an ID. Never send arguments to the Host.
function rewrites(db, ids) {
  const wanted = new Set(ids);
  const found = new Map();
  const seen = new Set();
  const decode = new TextDecoder("utf-8", { fatal: true });
  const query = db.prepare(
    "SELECT metadata FROM steps WHERE step_type=132 AND status=3 AND length(metadata) <= 32768 ORDER BY idx DESC LIMIT 512",
  );
  for (const { metadata } of query.iterate()) {
    const pair = fields(metadata, [4, 29], null);
    if (!pair.has(4)) continue;
    const before = fields(pair.get(4), [1, 2], null);
    const id = decode.decode(before.get(1));
    if (!wanted.has(id)) continue;
    if (seen.has(id)) {
      found.delete(id);
      continue;
    }
    seen.add(id);
    if (!pair.has(29) || decode.decode(before.get(2)) !== "run_command") continue;
    const after = fields(pair.get(29), [1, 2, 3], null);
    if (decode.decode(after.get(1)) !== id || decode.decode(after.get(2)) !== "run_command")
      continue;
    const cmd = JSON.parse(decode.decode(after.get(3)))?.CommandLine;
    if (typeof cmd !== "string") continue;
    const match =
      /^\s*(?:&\s+)?(?:"[^"\r\n]*[\\/]bykit(?:\.exe)?"|'[^'\r\n]*[\\/]bykit(?:\.exe)?'|(?:[^\s"';&|]*[\\/])?bykit(?:\.exe)?)\s+([a-z]+)(?=\s|$)/i.exec(
        cmd,
      );
    if (match) found.set(id, "bykit " + match[1].toLowerCase());
    else found.set(id, "");
  }
  return found;
}

/** Runs one read against a provider's own store, read-only, and always closes it. */
function withStore(file, timeout, read) {
  const db = new DatabaseSync(file, { readOnly: true, timeout });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    return read(db);
  } finally {
    db.close();
  }
}

/** A failed read is null, so the ledger keeps its checkpoint and tries that store again. */
function attempt(read) {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Every metered model call of one stored conversation, for the usage ledger. */
function conversationUsage(db) {
  const rows = db.prepare("SELECT idx,length(data) AS size FROM gen_metadata ORDER BY idx").all();
  const blobs = db.prepare("SELECT data FROM gen_metadata WHERE idx=?");
  const stamps = db.prepare("SELECT substr(metadata,1,40) AS stamp FROM steps WHERE idx=?");
  const calls = rows.flatMap((row) => {
    // A call aborted before any output holds no counters; it must not hide the metered ones.
    const call = attempt(() => generation(blobs, { ...row, named: true }));
    const at = call && attempt(() => promptTime(stamps.get(call.step)?.stamp));
    if (!at) return [];
    const { model, input, output, cache } = call;
    return [{ idx: row.idx, at, model, input, output, cacheRead: cache }];
  });
  const place = calls.length
    ? db.prepare("SELECT data FROM trajectory_metadata_blob LIMIT 1").get()?.data
    : undefined;
  // The first workspace URI names the folder the conversation was started in.
  const uri = place && /file:\/\/[^\p{Cc}"]+/u.exec(Buffer.from(place).toString("utf8"))?.[0];
  return { calls, uri: uri || "" };
}

function scan({ conversations, summaries, opencode, sinceMs }) {
  if (opencode)
    return withStore(opencode, 250, (db) =>
      db
        .prepare(`SELECT m.id, m.session_id AS sessionId, m.time_created AS at,
          s.directory AS project, s.title, s.parent_id AS parentId,
          json_extract(m.data,'$.model.providerID') AS vendor,
          json_extract(m.data,'$.model.id') AS model,
          json_extract(m.data,'$.tokens.input') AS input,
          json_extract(m.data,'$.tokens.output') AS output,
          json_extract(m.data,'$.tokens.reasoning') AS reasoning,
          json_extract(m.data,'$.tokens.cache.read') AS cacheRead,
          json_extract(m.data,'$.tokens.cache.write') AS cacheWrite
          FROM session_message m JOIN session_v2 s ON s.id = m.session_id
          WHERE m.type='assistant' AND m.time_created >= ?
            -- A fork copies earlier messages; the session they came from counts them.
            AND m.time_created >= s.time_created
            AND json_extract(m.data,'$.tokens') IS NOT NULL
          ORDER BY m.time_created`)
        .all(sinceMs),
    );
  const ids = JSON.stringify(conversations.map(({ id }) => id));
  return {
    usage: conversations.map(({ file }) => attempt(() => withStore(file, 250, conversationUsage))),
    // Titles and parents are extra: without them a conversation is still counted.
    summaries:
      attempt(() =>
        withStore(summaries, 250, (db) =>
          db
            .prepare(`SELECT conversation_id AS id, title, parent_conversation_id AS parentId
              FROM conversation_summaries WHERE conversation_id IN (SELECT value FROM json_each(?))`)
            .all(ids),
        ),
      ) ?? [],
  };
}

function readTurn(db) {
  const { id } = workerData;
  const [identity, extra] = db
    .prepare("SELECT cascade_id = ? AS matches FROM trajectory_meta LIMIT 2")
    .all(id);
  check(!extra && identity?.matches === 1);
  return workerData.callIds ? rewrites(db, workerData.callIds) : measure(db, workerData);
}

// Locked, missing, incomplete or an unknown schema gives no result. No provider data in logs.
const result = attempt(() =>
  workerData.scan ? scan(workerData.scan) : withStore(workerData.file, 20, readTurn),
);
parentPort.postMessage(result ?? undefined);
