import { describe, expect, it } from "vitest";
import { classifyTest } from "./analysis";
import { REPORT_COLUMNS, serializeAnalysisReport } from "./report";

describe("analysis report CSV", () => {
  it("exports the requested columns and recommendations with CSV escaping", () => {
    const analysis = classifyTest(Array.from({ length: 10 }, (_, index) => ({
      id: String(index), testName: "checkout, submits",
      status: index < 3 ? "failed" as const : "passed" as const,
      failureMessage: index < 3 ? ["alpha broke", "beta broke", "gamma broke"][index] : undefined,
      environment: index === 0 || index === 1 ? "linux" : index === 2 ? "windows" : undefined,
    })));
    const lines = serializeAnalysisReport([analysis]).split("\r\n");
    expect(lines[0]).toBe(REPORT_COLUMNS.join(","));
    expect(lines[0]).toBe("testName,label,observations,failures,failureRate,outcomeChanges,topFailurePattern,topEnvironment,suspectedCause,recommendation");
    expect(lines[1]).toContain('"checkout, submits"');
    expect(lines[1]).toContain(",30%,");
    expect(lines[1]).toContain(",,No clear environment pattern,");
    expect(lines[1]).not.toContain("alpha broke");
    expect(lines[1]).toContain("Quarantine");
  });

  it("exports a failure pattern only when a signature repeats", () => {
    const repeated = classifyTest(["A", "A", "B"].map((failureMessage, index) => ({
      id: String(index), testName: "repeated", status: "failed" as const, failureMessage,
    })));
    const report = serializeAnalysisReport([repeated]);
    expect(report).toContain(",A,No clear environment pattern,Unknown,Fix the code");
    expect(report).not.toContain("No repeated pattern");
  });

  it("exports a clear environment only when both thresholds are met", () => {
    const qualifying = classifyTest(Array.from({ length: 10 }, (_, index) => ({
      id: String(index), testName: "qualified", status: "failed" as const,
      environment: index < 7 ? "linux" : "windows",
    })));
    expect(serializeAnalysisReport([qualifying])).toContain(",linux (70%),");
  });
});
