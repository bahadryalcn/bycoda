import { expect, it } from "vitest";
import { supportsOmpReadOnlyText, supportsOmpSessionCompaction } from "./ompCompaction";

it.each([undefined, "", "18.0.6", "18.2.0", "18.2.1-beta.1", "unknown"])(
  "rejects unverified session isolation in %s",
  (version) => {
    expect(supportsOmpSessionCompaction(version)).toBe(false);
  },
);

it.each(["18.2.1", "omp 18.2.2", "omp/18.2.2", "v18.3.0", "19.0.0"])(
  "accepts isolated compaction in %s",
  (version) => {
    expect(supportsOmpSessionCompaction(version)).toBe(true);
  },
);

it("accepts read-only text runs only from the checked version on", () => {
  for (const version of [undefined, "unknown", "omp/18.9.9", "19.3.12", "omp/19.4.0-beta.1"])
    expect(supportsOmpReadOnlyText(version)).toBe(false);
  for (const version of ["omp/19.4.0", "19.4.0", "19.4.1", "19.5.0", "v20.0.0"])
    expect(supportsOmpReadOnlyText(version)).toBe(true);
});
