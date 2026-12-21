import { describe, expect, it } from "vitest";
import { parseJUnitXml } from "./junit";
// @ts-expect-error plain JavaScript module without type declarations
import { mergeJUnit } from "../scripts/run-tests.mjs";

const doc = (status: "pass" | "fail") => `<?xml version="1.0"?>
<testsuites><testsuite name="a.test.js" timestamp="2026-12-20T10:00:00Z" tests="1">
<testcase classname="a.test.js" name="works">${status === "fail" ? '<failure message="boom">stack</failure>' : ""}</testcase>
</testsuite></testsuites>`;

describe("run-tests merge", () => {
  it("merges several JUnit documents into one importable document", () => {
    const merged = mergeJUnit([doc("pass"), doc("fail"), doc("pass")]);
    const runs = parseJUnitXml(merged);
    expect(runs).toHaveLength(3);
    expect(runs.map((run) => run.status)).toEqual(["passed", "failed", "passed"]);
  });
});
