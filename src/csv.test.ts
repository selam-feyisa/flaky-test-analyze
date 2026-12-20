import { describe, expect, it } from "vitest";
import { parseRunsCsv, serializeRunsCsv } from "./csv";

describe("CSV import and export", () => {
  it("imports required columns and optional metadata", () => {
    const result = parseRunsCsv("testName,status,failureMessage,environment,build,timestamp\n\"checkout, submits\",failed,\"TimeoutError: order took too long\",linux,b-1,2026-02-01T10:00:00Z");
    expect(result.errors).toEqual([]);
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({
      testName: "checkout, submits",
      status: "failed",
      failureMessage: "TimeoutError: order took too long",
      environment: "linux",
      build: "b-1",
    });
  });

  it("allows environment, build, and timestamp to be omitted", () => {
    const result = parseRunsCsv("testName,status\n\"test one\",passed");
    expect(result.errors).toEqual([]);
    expect(result.runs[0]).toMatchObject({ testName: "test one", status: "passed" });
    expect(result.runs[0].environment).toBeUndefined();
  });

  it("reports missing required columns and invalid status", () => {
    expect(parseRunsCsv("testName,environment\nx,linux").errors[0]).toContain("Missing required column: status");
    expect(parseRunsCsv("testName,status\nx,flaky").errors[0]).toContain('status must be "passed" or "failed"');
  });

  it("reports malformed timestamps, column counts, and unclosed quotes", () => {
    expect(parseRunsCsv("testName,status,timestamp\nx,passed,not-a-date").errors[0]).toContain("timestamp is not");
    expect(parseRunsCsv("testName,status\nx,passed,extra").errors[0]).toContain("expected 2 columns");
    expect(parseRunsCsv('testName,status\n"oops,failed').errors[0]).toContain("unclosed quoted field");
    expect(parseRunsCsv('testName,status\n"quoted"x,passed').errors[0]).toContain("unexpected text");
    expect(parseRunsCsv("testName,status,status\nx,passed,failed").errors[0]).toContain("duplicate column");
  });

  it("round-trips CSV special characters safely", () => {
    const source = [{
      id: "x",
      testName: 'Name with "quote", comma',
      status: "passed" as const,
      failureMessage: 'AssertionError: expected "hello", received "world"\n at test.ts:12',
      environment: "linux\nrunner",
      build: "b-1",
      timestamp: "2026-02-01T10:00:00.000Z",
    }];
    const roundTrip = parseRunsCsv(serializeRunsCsv(source));
    expect(roundTrip.errors).toEqual([]);
    expect(roundTrip.runs[0]).toMatchObject({
      testName: source[0].testName,
      status: source[0].status,
      failureMessage: source[0].failureMessage,
      environment: source[0].environment,
      build: source[0].build,
    });
  });

  it("gives a helpful message for an empty file", () => {
    expect(parseRunsCsv("").errors[0]).toContain("CSV file is empty");
  });
});
