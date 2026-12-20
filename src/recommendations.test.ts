import { describe, expect, it } from "vitest";
import { classifyTest } from "./analysis";
import { recommendationFor, topEnvironmentFor } from "./recommendations";
import type { TestRun } from "./types";

function analyze(statuses: Array<"passed" | "failed">, extra: Partial<TestRun>[] = []) {
  return classifyTest(statuses.map((status, index) => ({
    id: `r${index}`,
    testName: "test",
    status,
    timestamp: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    ...extra[index],
  })));
}

describe("recommendations and environment hints", () => {
  it("gives a next step for each classification", () => {
    expect(recommendationFor(analyze(["passed", "passed", "passed"])))
      .toBe("No failures observed. No action needed.");
    expect(recommendationFor(analyze(["passed", "failed", "passed"]))).toContain("Quarantine");
    expect(recommendationFor(analyze(["failed", "failed", "failed"], [
      { failureMessage: "SameError" }, { failureMessage: "SameError" }, { failureMessage: "SameError" },
    ]))).toContain("Fix the code");
    const regression = analyze(["passed", "failed", "failed", "failed", "failed"], [
      { build: "b10" }, { build: "b11" }, { build: "b12" }, { build: "b13" }, { build: "b14" },
    ]);
    expect(recommendationFor(regression)).toBe("Last passed at b10, first failed at b11. Review code changes between them.");
    expect(recommendationFor(analyze(["passed", "passed"]))).toBe("Collect more runs.");
    expect(recommendationFor(analyze(["failed", "failed", "failed"], [
      { failureMessage: "Error A" }, { failureMessage: "Error B" }, { failureMessage: "Error C" },
    ]))).toBe("Always failing with changing errors. Check the test setup or environment before suspecting the code.");
  });

  it("requires at least 3 failures and a 70 percent environment share", () => {
    const splitEvenly = classifyTest(Array.from({ length: 4 }, (_, index) => ({
      id: `r${index}`, testName: "even split", status: "failed" as const,
      environment: index < 2 ? "linux" : "windows",
    })));
    expect(topEnvironmentFor(splitEvenly)).toBe("No clear environment pattern");

    const splitTwoOfThree = classifyTest(Array.from({ length: 3 }, (_, index) => ({
      id: `r${index}`, testName: "67 percent", status: "failed" as const,
      environment: index < 2 ? "linux" : "windows",
    })));
    expect(topEnvironmentFor(splitTwoOfThree)).toBe("No clear environment pattern");

    const tooFewFailures = classifyTest(Array.from({ length: 2 }, (_, index) => ({
      id: `r${index}`, testName: "too few", status: "failed" as const,
      environment: "linux",
    })));
    expect(topEnvironmentFor(tooFewFailures)).toBe("No clear environment pattern");

    const atThreshold = classifyTest(Array.from({ length: 10 }, (_, index) => ({
      id: `r${index}`, testName: "env test", status: "failed" as const,
      environment: index < 7 ? "linux" : "windows",
    })));
    expect(topEnvironmentFor(atThreshold)).toBe("linux (70%)");
  });
});
