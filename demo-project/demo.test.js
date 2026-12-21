import { describe, it, expect } from "vitest";
import { add, upper, discount } from "./calculator.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("stable tests", () => {
  it("adds numbers", () => expect(add(2, 3)).toBe(5));
  it("uppercases text", () => expect(upper("abc")).toBe("ABC"));
  it("adds negatives", () => expect(add(-1, -1)).toBe(-2));
});

describe("real bug (fails every time)", () => {
  it("applies 20% discount", () => expect(discount(100)).toBe(80));
});

describe("flaky tests", () => {
  // Cause: randomness
  it("random coupon is valid", () => {
    const coupon = Math.floor(Math.random() * 10);
    expect(coupon, "random coupon value was invalid").toBeLessThan(7);
  });

  // Cause: timing (race between work and a fixed timeout)
  it("data loads before timeout", async () => {
    const loadTime = 20 + Math.random() * 60;
    await sleep(loadTime);
    expect(loadTime, "timeout: data did not load in time").toBeLessThan(55);
  });

  // Cause: network (simulated unreliable server)
  it("server responds", () => {
    const up = Math.random() > 0.3;
    if (!up) throw new Error("ECONNREFUSED: connection refused by server");
  });
});
