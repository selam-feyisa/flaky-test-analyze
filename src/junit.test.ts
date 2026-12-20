import { describe, expect, it } from "vitest";
import { parseJUnitXml } from "./junit";

describe("JUnit XML import", () => {
  it("maps class and test names, outcomes, messages, and timestamps", () => {
    const runs = parseJUnitXml(`<?xml version="1.0"?>
      <testsuites><testsuite timestamp="2026-12-10T08:00:00">
        <testcase classname="shop.Checkout" name="submits order"/>
        <testcase classname="shop.Checkout" name="rejects card" timestamp="2026-12-10T08:03:00">
          <failure message="AssertionError: wrong status">expected 402, received 500</failure>
        </testcase>
        <testcase classname="shop.Checkout" name="connects">
          <error message="Connection refused"/>
        </testcase>
      </testsuite></testsuites>`);
    expect(runs).toHaveLength(3);
    expect(runs[0]).toMatchObject({ testName: "shop.Checkout.submits order", status: "passed", timestamp: "2026-12-10T08:00:00" });
    expect(runs[1]).toMatchObject({ testName: "shop.Checkout.rejects card", status: "failed", failureMessage: "AssertionError: wrong status", timestamp: "2026-12-10T08:03:00" });
    expect(runs[2]).toMatchObject({ status: "failed", failureMessage: "Connection refused" });
  });

  it("rejects malformed XML with a clear message", () => {
    expect(() => parseJUnitXml("<testsuite><testcase name=\"broken\"></testsuite>"))
      .toThrow(/Malformed XML/);
  });

  it("reports a valid XML document without testcases", () => {
    expect(() => parseJUnitXml("<testsuite tests=\"0\"/>"))
      .toThrow(/No <testcase> entries/);
  });

  it("accepts a UTF-8 byte order mark", () => {
    expect(parseJUnitXml("\uFEFF<testsuite><testcase name=\"ok\"/></testsuite>")[0].status)
      .toBe("passed");
  });
});
