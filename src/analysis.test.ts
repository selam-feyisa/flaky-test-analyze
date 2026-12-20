import { describe, expect, it } from "vitest";
import { analyzeRuns, classifyTest } from "./analysis";
import type { TestRun } from "./types";

function runs(statuses: Array<"passed" | "failed">, metadata = true): TestRun[] {
  return statuses.map((status, index) => ({
    id: `test-${index}`,
    testName: "example test",
    status,
    ...(metadata ? { environment: index % 2 ? "windows" : "linux", build: `b${index}` } : {}),
    timestamp: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  }));
}

describe("test classification", () => {
  it("labels intermittent pass/fail outcomes as likely flaky with supporting counts", () => {
    const result = classifyTest(runs(["passed", "failed", "passed", "failed"]));
    expect(result.classification).toBe("Likely flaky");
    expect(result.totalRuns).toBe(4);
    expect(result.failures).toBe(2);
    expect(result.failureRate).toBe(0.5);
    expect(result.outcomeChanges).toBe(3);
    expect(result.explanation.join(" ")).toContain("Both outcomes occurred");
  });

  it("labels a passing history followed only by failures as a possible regression", () => {
    const result = classifyTest(runs(["passed", "failed", "failed", "failed", "failed"]));
    expect(result.classification).toBe("Possible regression");
    expect(result.outcomeChanges).toBe(1);
    expect(result.explanation.join(" ")).toContain("may indicate a regression");
  });

  it("does not call a mixed history a regression when failures are not continuous", () => {
    expect(classifyTest(runs(["passed", "passed", "failed", "passed", "failed"])).classification)
      .toBe("Likely flaky");
  });

  it("sorts timestamped observations before applying the regression rule", () => {
    const chronological = runs(["passed", "passed", "failed", "failed", "failed"]);
    const result = classifyTest(chronological.reverse());
    expect(result.classification).toBe("Possible regression");
    expect(result.runs.map((run) => run.status)).toEqual(["passed", "passed", "failed", "failed", "failed"]);
  });

  it("requires a final failure streak of at least two and timestamps", () => {
    expect(classifyTest(runs(["passed", "passed", "passed", "passed", "failed"])).classification)
      .toBe("Likely flaky");
    const withoutTimestamps = runs(["passed", "passed", "failed", "failed", "failed"]).map(
      ({ timestamp: _timestamp, ...run }) => run,
    );
    expect(classifyTest(withoutTimestamps).classification).toBe("Likely flaky");
  });

  it("labels repeated failures with the same log pattern as likely defect", () => {
    const result = classifyTest(
      runs(["failed", "failed", "failed"]).map((run) => ({
        ...run,
        failureMessage: "AssertionError: expected 200, received 500",
      })),
    );
    expect(result.classification).toBe("Likely defect");
    expect(result.consecutiveFailures).toBe(3);
    expect(result.failurePatterns).toMatchObject([
      { message: "AssertionError: expected 200, received 500", occurrences: 3 },
    ]);
    expect(result.explanation.join(" ")).toContain("same failure-log pattern repeated 3 times");
  });

  it("does not call repeated failures a code defect without a recurring log pattern", () => {
    const result = classifyTest(runs(["failed", "failed", "failed"]));
    expect(result.classification).toBe("Insufficient evidence");
    expect(result.explanation.join(" ")).toContain(
      "distinguish a code defect from an environment or test issue",
    );
  });

  it("groups failure logs by their normalized first line", () => {
    const result = classifyTest(
      runs(["failed", "failed", "failed"]).map((run, index) => ({
        ...run,
        failureMessage:
          index === 1
            ? "  assertionerror:   expected value\n at test.ts:12 "
            : "AssertionError: expected value\n at test.ts:8",
      })),
    );
    expect(result.failurePatterns).toHaveLength(1);
    expect(result.failurePatterns[0].occurrences).toBe(3);
  });

  it("keeps fewer than three observations insufficient", () => {
    expect(classifyTest(runs(["failed", "passed"])).classification).toBe("Insufficient evidence");
  });

  it("labels 3 or more all-pass observations stable", () => {
    const result = classifyTest(runs(["passed", "passed", "passed"]));
    expect(result.classification).toBe("Stable");
    expect(result.failures).toBe(0);
    expect(result.explanation.join(" ")).toContain("labeled stable");
    expect(classifyTest(runs(["passed", "passed"])).classification).toBe("Insufficient evidence");
  });

  it("keeps the overview classification groups exhaustive", () => {
    const tests = analyzeRuns([
      ...runs(["passed", "passed", "passed"]).map((run) => ({ ...run, testName: "stable" })),
      ...runs(["passed", "failed", "passed"]).map((run) => ({ ...run, testName: "flaky" })),
      ...runs(["passed", "failed", "failed", "failed", "failed"]).map((run) => ({ ...run, testName: "regression" })),
      ...runs(["failed", "failed", "failed"]).map((run) => ({ ...run, testName: "defect", failureMessage: "same" })),
      ...runs(["failed"]).map((run) => ({ ...run, testName: "needs data" })),
    ]);
    const categories = ["Stable", "Likely flaky", "Possible regression", "Likely defect", "Insufficient evidence"];
    const total = categories.reduce((sum, category) => sum + tests.filter((test) => test.classification === category).length, 0);
    expect(total).toBe(tests.length);
  });

  it("supports observations without optional environment/build metadata", () => {
    const result = classifyTest(runs(["passed", "failed", "passed"], false));
    expect(result.classification).toBe("Likely flaky");
    expect(result.environments).toEqual([]);
    expect(result.builds).toEqual([]);
  });

  it("preserves input order when timestamps are missing", () => {
    const observations = runs(["failed", "passed", "failed"]).map(
      ({ timestamp: _timestamp, ...run }) => run,
    );
    const result = classifyTest(observations);
    expect(result.runs.map((run) => run.status)).toEqual([
      "failed",
      "passed",
      "failed",
    ]);
    expect(result.consecutiveFailures).toBe(1);
  });

  it("groups tests into stable alphabetical analyses", () => {
    const data = [
      ...runs(["failed", "failed", "failed"]).map((run) => ({ ...run, testName: "Z test" })),
      ...runs(["passed", "passed", "passed"]).map((run) => ({ ...run, testName: "A test" })),
    ];
    expect(analyzeRuns(data).map((test) => test.testName)).toEqual(["A test", "Z test"]);
  });
});
