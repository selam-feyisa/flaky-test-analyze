import { describe, expect, it } from "vitest";
import { classifyTest } from "./analysis";
import { detectCause } from "./causes";
import type { TestRun } from "./types";

const run = (index: number, status: "passed" | "failed", failureMessage?: string, environment?: string): TestRun => ({
  id: String(index), testName: "t", status, failureMessage, environment,
});

describe("failure signatures", () => {
  it("groups the same error even when numbers change", () => {
    const analysis = classifyTest([
      run(0, "failed", "expected 9 to be less than 7"),
      run(1, "failed", "expected 4 to be less than 7"),
      run(2, "failed", "expected 8 to be less than 7"),
    ]);
    expect(analysis.failurePatterns).toHaveLength(1);
    expect(analysis.failurePatterns[0].occurrences).toBe(3);
    expect(analysis.classification).toBe("Likely defect");
  });

  it("keeps genuinely different errors separate", () => {
    const analysis = classifyTest([
      run(0, "failed", "alpha broke"), run(1, "failed", "beta broke"), run(2, "failed", "gamma broke"),
    ]);
    expect(analysis.failurePatterns).toHaveLength(3);
  });
});

describe("suspected cause", () => {
  const cause = (message: string) => detectCause([run(0, "passed"), run(1, "failed", message)], []).category;

  it("detects timing problems", () => expect(cause("Timeout: data did not load")).toBe("Timing / async"));
  it("detects network problems", () => expect(cause("ECONNREFUSED 127.0.0.1:3000")).toBe("Network / external service"));
  it("detects race conditions", () => expect(cause("deadlock detected")).toBe("Concurrency / race condition"));
  it("detects resource limits", () => expect(cause("ENOSPC: no space left on device")).toBe("Resource limits"));
  it("detects randomness", () => expect(cause("random value 9 was invalid")).toBe("Randomness"));
  it("returns Unknown when nothing matches", () => expect(cause("something odd")).toBe("Unknown"));
  it("returns None when nothing failed", () => expect(detectCause([run(0, "passed")], []).category).toBe("None"));

  it("flags an environment when most failures happen in one place", () => {
    const runs = [
      run(0, "failed", "oops", "windows"), run(1, "failed", "oops", "windows"), run(2, "failed", "oops", "windows"),
      run(3, "passed", undefined, "linux"), run(4, "failed", "oops", "linux"),
    ];
    const analysis = classifyTest(runs);
    expect(analysis.suspectedCause.category).toBe("Environment-specific");
  });
});
