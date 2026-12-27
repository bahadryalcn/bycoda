import type { TestUserConfig } from "vitest/config";

export function ciTestSequence(suite: "host" | "web"): NonNullable<TestUserConfig["sequence"]>;
export function hostTestWorkers(): number;
