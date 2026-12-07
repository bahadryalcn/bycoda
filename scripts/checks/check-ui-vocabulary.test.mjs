import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  baselineFile,
  compareBudget,
  cssDefinitions,
  formatRegressions,
  main,
  propSets,
  ratchetCounts,
  scanTree,
  totalsOf,
} from "./check-ui-vocabulary.mjs";

const roots = [];
test.after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ui-vocabulary-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, path.dirname(baselineFile)), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

const tree = {
  "src/shared/ui/Row.tsx": [
    "export interface RowProps { label: string; meta?: string; onSelect(): void }",
    "export function Row(props: RowProps) { return <div>{props.label}</div>; }",
    "export const RowGroup = () => <div />;",
  ].join("\n"),
  "src/shared/ui/Row.test.tsx": "export function Ignored() { return null; }",
  "src/shared/ui/arc/chip/Chip.tsx": [
    "type ChipProps = { tone: string } & ({ kind: 'a'; href: string } | { kind: 'b' });",
    "export function Chip(props: ChipProps) { return <span />; }",
  ].join("\n"),
  "src/styles/a.css": [
    ":root { --ui-font-body: 0.875rem; --ui-radius-row: 0.375rem; --ui-text: red; }",
    "/* --ui-commented: 1px; */",
  ].join("\n"),
  "src/styles/b.css": [
    ":root { --ui-font-body: 1rem; --text-ui-body: var(--ui-font-body);",
    "  --text-ui-body--line-height: 1.4; --text-secondary: var(--ui-text); }",
  ].join("\n"),
  "src/features/demo/demo.css": ".demo {\n  display: flex;\n}\n",
  "src/app/shell.css": ".shell { gap: 0; }",
};

test("counts components, props, distinct tokens, roles and feature CSS lines", () => {
  const { counts, props } = scanTree(fixture(tree));
  assert.deepEqual(counts["src/shared/ui/Row.tsx"], { "shared-components": 2, "shared-props": 3 });
  assert.equal(counts["src/shared/ui/Row.test.tsx"], undefined);
  // Union arms and intersections merge: tone, kind, href.
  assert.deepEqual(counts["src/shared/ui/arc/chip/Chip.tsx"], {
    "shared-components-arc": 1,
    "shared-props-arc": 3,
  });
  // A token defined in two files counts once, in the first file by path.
  assert.deepEqual(counts["src/styles/a.css"], {
    "font-size-roles": 1,
    "radius-roles": 1,
    "style-tokens": 3,
  });
  assert.deepEqual(counts["src/styles/b.css"], { "font-size-roles": 1, "style-tokens": 3 });
  assert.equal(counts["src/features/demo/demo.css"]["feature-css-lines"], 3);
  assert.equal(counts["src/app/shell.css"]["feature-css-lines"], 1);
  assert.deepEqual(
    props.map((set) => `${set.name}:${set.count}`),
    ["RowProps:3", "ChipProps:3"],
  );
});

test("css definitions ignore comments and uses", () => {
  assert.deepEqual(
    [...cssDefinitions("/* --a: 1; */ .x { --b: 2px; color: var(--c); }").keys()],
    ["--b"],
  );
});

test("props count only what the file declares", () => {
  const [set] = propSets(
    "src/shared/ui/X.tsx",
    "interface XProps extends Base { a: string; 'data-x'?: string; [key: string]: unknown }",
  );
  assert.equal(set.count, 3);
});

test("a counter fails above its total and names the files that grew", () => {
  const baseline = {
    "src/shared/ui/A.tsx": { "shared-props": 4 },
    "src/shared/ui/B.tsx": { "shared-props": 2 },
  };
  // Moving props between files is not growth.
  const moved = {
    "src/shared/ui/A.tsx": { "shared-props": 1 },
    "src/shared/ui/B.tsx": { "shared-props": 5 },
  };
  assert.deepEqual(compareBudget(moved, baseline).regressions, []);
  const { regressions } = compareBudget(
    {
      "src/shared/ui/A.tsx": { "shared-props": 4 },
      "src/shared/ui/B.tsx": { "shared-props": 3 },
      "src/shared/ui/C.tsx": { "shared-props": 1 },
    },
    baseline,
  );
  assert.deepEqual(regressions, [
    {
      counter: "shared-props",
      baseline: 6,
      count: 8,
      files: [
        { file: "src/shared/ui/B.tsx", baseline: 2, count: 3 },
        { file: "src/shared/ui/C.tsx", baseline: 0, count: 1 },
      ],
    },
  ]);
  assert.match(formatRegressions(regressions), /shared-props: 8 \(baseline 6\)/);
});

test("ratchet lowers fallen counters and never raises a grown one", () => {
  const baseline = {
    "a.css": { "style-tokens": 5, "radius-roles": 2 },
    "b.css": { "style-tokens": 1 },
  };
  const current = { "a.css": { "style-tokens": 3, "radius-roles": 4 } };
  const next = ratchetCounts(current, baseline);
  assert.deepEqual(next, { "a.css": { "radius-roles": 2, "style-tokens": 3 } });
  assert.equal(totalsOf(next)["radius-roles"], 2);
});

test("the gate skips without a baseline, passes on --write output and fails on growth", () => {
  const root = fixture(tree);
  const log = console.log;
  const error = console.error;
  const out = [];
  console.log = (line) => out.push(line);
  console.error = (line) => out.push(line);
  try {
    assert.equal(main([], root, false), 0);
    assert.match(out.join("\n"), /skipped/);
    // In CI a missing baseline fails, so deleting it cannot switch the gate off.
    assert.equal(main([], root, true), 1);
    assert.equal(main(["--write"], root, false), 0);
    assert.ok(fs.existsSync(path.join(root, baselineFile)));
    assert.equal(main([], root, true), 0);
    // A file sorting earlier that repeats a token moves the credit, not the total.
    fs.writeFileSync(path.join(root, "src/styles/0.css"), ":root { --ui-font-body: 2px; }");
    assert.equal(main([], root, true), 0);
    fs.rmSync(path.join(root, "src/styles/0.css"));
    // A props type moved into a .ts file still counts.
    fs.writeFileSync(
      path.join(root, "src/shared/ui/types.ts"),
      "export type ExtraProps = { more: string };",
    );
    assert.equal(main([], root, true), 1);
    assert.match(
      out.join("\n"),
      /shared-props: 4 \(baseline 3\)\n {2}src\/shared\/ui\/types\.ts: 1 /,
    );
    fs.rmSync(path.join(root, "src/shared/ui/types.ts"));
    fs.writeFileSync(path.join(root, "src/styles/c.css"), ":root { --ui-new: 1px; }");
    assert.equal(main([], root, true), 1);
    assert.match(out.join("\n"), /style-tokens: 7 \(baseline 6\)\n {2}src\/styles\/c\.css: 1 /);
    assert.throws(() => main(["--bogus"], root, false), /Unknown argument/);
  } finally {
    console.log = log;
    console.error = error;
  }
});
