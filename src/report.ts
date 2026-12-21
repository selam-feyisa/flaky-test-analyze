import { recommendationFor, topEnvironmentFor } from "./recommendations";
import type { TestAnalysis } from "./types";

export const REPORT_COLUMNS = [
  "testName",
  "label",
  "observations",
  "failures",
  "failureRate",
  "outcomeChanges",
  "topFailurePattern",
  "topEnvironment",
  "suspectedCause",
  "recommendation",
] as const;

export function serializeAnalysisReport(analyses: TestAnalysis[]): string {
  const escape = (value: string | number) => {
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [
    REPORT_COLUMNS.join(","),
    ...analyses.map((test) => [
      test.testName,
      test.classification,
      test.totalRuns,
      test.failures,
      `${Math.round(test.failureRate * 100)}%`,
      test.outcomeChanges,
      test.failurePatterns.find((pattern) => pattern.occurrences >= 2)?.message ?? "",
      topEnvironmentFor(test),
      test.suspectedCause.category,
      recommendationFor(test),
    ].map(escape).join(",")),
  ].join("\r\n");
}
