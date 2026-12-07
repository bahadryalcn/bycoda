/**
 * UI vocabulary budget: counts the size of the shared UI vocabulary (components, props,
 * style tokens, font-size and radius roles) and the CSS that features write for themselves.
 * Per-line rules (ui-drift, invariants) stop a bad line; this budget stops the total from
 * growing, because every added variant, prop or token is a line no rule rejects.
 *
 * Counts live in ui-vocabulary-baseline.json per file and counter, so check-baselines.mjs
 * sums them like every other ratchet. A run fails when a counter's total is above its
 * baseline; moving a prop or token between files is not growth. Distinct names (tokens,
 * roles) are attributed to the first file, in path order, that defines them.
 *
 *   node scripts/checks/check-ui-vocabulary.mjs            fail when a counter is above its baseline
 *   node scripts/checks/check-ui-vocabulary.mjs --report   totals and the ten largest prop sets
 *   node scripts/checks/check-ui-vocabulary.mjs --ratchet  lower the counters that fell (never raises)
 *   node scripts/checks/check-ui-vocabulary.mjs --write    record the tree as the baseline (review the diff)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { readUiCatalogSource } from "./ui-catalog.mjs";

const defaultRoot = fileURLToPath(new URL("../../", import.meta.url));
export const baselineFile = "scripts/checks/ui-vocabulary-baseline.json";

/** Counter id and what it counts; rule-index.mjs lists these in docs/reference/rules.md. */
export const counters = {
  "shared-components":
    "Exported components in src/shared/ui outside arc/. A new one needs three call sites in two features and an equal deletion (DESIGN.md, Admission gate).",
  "shared-components-arc": "Exported components in src/shared/ui/arc, counted apart from the rest.",
  "shared-props":
    "Props declared by `*Props` types in src/shared/ui outside arc/ (union arms count each name once). Prefer deleting a prop over adding one.",
  "shared-props-arc": "Props declared by `*Props` types in src/shared/ui/arc.",
  "style-tokens":
    "Distinct custom properties defined in src/styles (--ui-*, --radius-*, colour roles). One token per purpose.",
  "font-size-roles":
    "Distinct font-size roles (--ui-font-*, --text-*) defined in src/styles. Chrome uses two steps and reading text one.",
  "radius-roles": "Distinct radius roles (custom properties named *radius*) defined in src/styles.",
  "feature-css-lines":
    "Lines of CSS in src/features and src/app. Feature CSS places things; shared components decide how they look.",
};

export const counterScopes = {
  "shared-components": "src/shared/ui (TSX, excluding arc/ and tests)",
  "shared-components-arc": "src/shared/ui/arc (TSX, excluding tests)",
  "shared-props": "src/shared/ui (TS/TSX, excluding arc/ and tests)",
  "shared-props-arc": "src/shared/ui/arc (TS/TSX, excluding tests)",
  "style-tokens": "src/styles (CSS)",
  "font-size-roles": "src/styles (CSS)",
  "radius-roles": "src/styles (CSS)",
  "feature-css-lines": "src/features, src/app (CSS)",
};

const isTest = (file) => /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|\/__tests__\/)/.test(file);

function listFiles(root, dir, extension) {
  const out = [];
  const walk = (relative) => {
    const full = path.join(root, relative);
    if (!fs.existsSync(full)) return;
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith(extension) && !isTest(child)) out.push(child);
    }
  };
  walk(dir);
  return out.sort();
}

const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");

/** Member names of a props type; intersections and union arms merge into one set. */
function memberNames(node, names = new Set()) {
  if (ts.isTypeLiteralNode(node) || ts.isInterfaceDeclaration(node))
    for (const member of node.members)
      names.add(member.name ? member.name.getText() : `[${member.getText()}]`);
  else if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node))
    for (const part of node.types) memberNames(part, names);
  else if (ts.isParenthesizedTypeNode(node)) memberNames(node.type, names);
  return names;
}

/**
 * Props declared by top-level `*Props` interfaces and type aliases. Inherited props
 * (extends, ComponentProps<...>) are not counted: only what this file adds.
 * shortcut: inline parameter types (`({ a }: { a: string })`) are not counted; widen when
 * a shared component is found declaring props that way.
 */
export function propSets(file, source) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const sets = [];
  for (const statement of ast.statements) {
    if (!statement.name?.text.endsWith("Props")) continue;
    if (ts.isInterfaceDeclaration(statement))
      sets.push({ file, name: statement.name.text, count: memberNames(statement).size });
    else if (ts.isTypeAliasDeclaration(statement))
      sets.push({ file, name: statement.name.text, count: memberNames(statement.type).size });
  }
  return sets;
}

const stripCssComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, " ");

/** Custom property definitions in a stylesheet, as name -> first value. */
export function cssDefinitions(text) {
  const found = new Map();
  for (const match of stripCssComments(text).matchAll(/(?<![\w-])(--[\w-]+)\s*:([^;{}]*)/g))
    if (!found.has(match[1])) found.set(match[1], match[2].trim());
  return found;
}

const isFontSizeRole = (name, value) =>
  /^--(?:ui-font|text)-/.test(name) &&
  !/(?:--line-height|weight|family)$/.test(name) &&
  /(?:\d(?:px|rem|em)\b|clamp\(|var\(\s*--(?:ui-font|text)-)/.test(value);
const isRadiusRole = (name) => /radius/.test(name);

function add(counts, file, counter, amount) {
  if (!amount) return;
  counts[file] ??= {};
  counts[file][counter] = (counts[file][counter] ?? 0) + amount;
}

/** Scan the tree: { counts: {file: {counter: n}}, props: [{file, name, count}] }. */
export function scanTree(root = defaultRoot) {
  const counts = {};
  const props = [];
  // Props types in .ts files count too, so moving one out of a component file is not a fall.
  const sharedFiles = [
    ...listFiles(root, "src/shared/ui", ".tsx"),
    ...listFiles(root, "src/shared/ui", ".ts"),
  ];
  for (const file of sharedFiles) {
    const source = read(root, file);
    const suffix = file.startsWith("src/shared/ui/arc/") ? "-arc" : "";
    if (file.endsWith(".tsx"))
      add(counts, file, `shared-components${suffix}`, readUiCatalogSource(file, source).length);
    const sets = propSets(file, source);
    props.push(...sets);
    add(
      counts,
      file,
      `shared-props${suffix}`,
      sets.reduce((sum, set) => sum + set.count, 0),
    );
  }
  const seen = {
    "style-tokens": new Set(),
    "font-size-roles": new Set(),
    "radius-roles": new Set(),
  };
  for (const file of listFiles(root, "src/styles", ".css"))
    for (const [name, value] of cssDefinitions(read(root, file))) {
      const roles = ["style-tokens"];
      if (isFontSizeRole(name, value)) roles.push("font-size-roles");
      if (isRadiusRole(name)) roles.push("radius-roles");
      for (const counter of roles) {
        if (seen[counter].has(name)) continue;
        seen[counter].add(name);
        add(counts, file, counter, 1);
      }
    }
  for (const dir of ["src/app", "src/features"])
    for (const file of listFiles(root, dir, ".css"))
      add(counts, file, "feature-css-lines", read(root, file).trimEnd().split(/\r?\n/).length);
  return { counts: sortCounts(counts), props };
}

function sortCounts(counts) {
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((file) => [
        file,
        Object.fromEntries(Object.entries(counts[file]).sort(([a], [b]) => a.localeCompare(b))),
      ]),
  );
}

export function totalsOf(counts) {
  const totals = Object.fromEntries(Object.keys(counters).map((counter) => [counter, 0]));
  for (const rules of Object.values(counts))
    for (const [counter, value] of Object.entries(rules))
      totals[counter] = (totals[counter] ?? 0) + value;
  return totals;
}

/** Counters whose total rose (with the files that grew) and counters whose total fell. */
export function compareBudget(current, baseline) {
  const now = totalsOf(current);
  const before = totalsOf(baseline);
  const regressions = [];
  const improvements = [];
  for (const counter of Object.keys(now)) {
    const allowed = before[counter] ?? 0;
    if (now[counter] < allowed)
      improvements.push({ counter, baseline: allowed, count: now[counter] });
    if (now[counter] <= allowed) continue;
    const files = Object.keys({ ...current, ...baseline })
      .map((file) => ({
        file,
        baseline: baseline[file]?.[counter] ?? 0,
        count: current[file]?.[counter] ?? 0,
      }))
      .filter((entry) => entry.count > entry.baseline)
      .sort((a, b) => a.file.localeCompare(b.file));
    regressions.push({ counter, baseline: allowed, count: now[counter], files });
  }
  return { regressions, improvements };
}

/** The baseline with every counter that fell replaced by the tree's buckets; risen ones stay. */
export function ratchetCounts(current, baseline) {
  const { improvements } = compareBudget(current, baseline);
  const lowered = new Set(improvements.map((entry) => entry.counter));
  const next = {};
  for (const [source, from] of [
    [baseline, (counter) => !lowered.has(counter)],
    [current, (counter) => lowered.has(counter)],
  ])
    for (const [file, rules] of Object.entries(source))
      for (const [counter, value] of Object.entries(rules))
        if (from(counter)) add(next, file, counter, value);
  return sortCounts(next);
}

export function formatRegressions(regressions) {
  const lines = [];
  for (const { counter, baseline, count, files } of regressions) {
    lines.push(`${counter}: ${count} (baseline ${baseline})`);
    for (const entry of files)
      lines.push(`  ${entry.file}: ${entry.count} (was ${entry.baseline})`);
  }
  lines.push(
    "",
    "The UI vocabulary may only shrink. Reuse an existing component, prop or token, or delete",
    "one of equal weight in the same change (docs/reference/DESIGN.md, Admission gate). A rise",
    "is accepted only with an entry in scripts/checks/baseline-approvals.json.",
  );
  return lines.join("\n");
}

export function formatReport({ counts, props }) {
  const totals = totalsOf(counts);
  const largest = props
    .filter((set) => !set.file.startsWith("src/shared/ui/arc/"))
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
    .slice(0, 10);
  return [
    "UI vocabulary:",
    ...Object.entries(totals).map(
      ([counter, value]) => `  ${String(value).padStart(6)}  ${counter}`,
    ),
    "",
    "Largest prop sets (src/shared/ui outside arc/):",
    ...largest.map((set) => `  ${String(set.count).padStart(6)}  ${set.file} ${set.name}`),
  ].join("\n");
}

export function readBaseline(root = defaultRoot) {
  const file = path.join(root, baselineFile);
  if (!fs.existsSync(file)) return null;
  const counts = JSON.parse(fs.readFileSync(file, "utf8"))?.counts;
  if (!counts || typeof counts !== "object" || Array.isArray(counts))
    throw new Error(`${baselineFile}: "counts" must be an object`);
  return counts;
}

function writeBaseline(root, counts) {
  const body = {
    note: "Size of the shared UI vocabulary, counted per file by scripts/checks/check-ui-vocabulary.mjs. Totals may only fall; lower them with --ratchet after a deletion.",
    counts,
  };
  fs.writeFileSync(path.join(root, baselineFile), `${JSON.stringify(body, null, 2)}\n`);
}

export function main(
  argv = process.argv.slice(2),
  root = defaultRoot,
  ci = Boolean(process.env.CI),
) {
  for (const argument of argv)
    if (!["--report", "--write", "--ratchet"].includes(argument))
      throw new Error(`Unknown argument ${argument}`);
  const scan = scanTree(root);
  if (argv.includes("--report")) {
    console.log(formatReport(scan));
    return 0;
  }
  if (argv.includes("--write")) {
    writeBaseline(root, scan.counts);
    console.log(`Wrote ${baselineFile}.\n${formatReport(scan)}`);
    return 0;
  }
  const baseline = readBaseline(root);
  if (!baseline) {
    // A deleted baseline must not switch the gate off where it guards main.
    if (ci) {
      console.error(`UI vocabulary: ${baselineFile} is missing; record it with --write.`);
      return 1;
    }
    console.log(`UI vocabulary: skipped, ${baselineFile} is missing (record it with --write).`);
    return 0;
  }
  const { regressions, improvements } = compareBudget(scan.counts, baseline);
  if (argv.includes("--ratchet")) {
    writeBaseline(root, ratchetCounts(scan.counts, baseline));
    console.log(`UI vocabulary: lowered ${improvements.length} counter(s).`);
  }
  if (regressions.length) {
    console.error(`UI vocabulary grew:\n${formatRegressions(regressions)}`);
    return 1;
  }
  const hint =
    improvements.length && !argv.includes("--ratchet")
      ? ` ${improvements.map((entry) => `${entry.counter} ${entry.baseline} -> ${entry.count}`).join(", ")}: run with --ratchet.`
      : "";
  console.log(`UI vocabulary: within budget.${hint}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main();
