import { expect, test } from "@playwright/test";

test("registers, creates a project, imports CSV, and opens a test detail", async ({ page }) => {
  page.on("pageerror", (error) => console.error("Browser page error:", error));
  page.on("console", (message) => { if (message.type() === "error") console.error("Browser console error:", message.text()); });
  const email = `smoke-${Date.now()}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Display name").fill("Smoke Test");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a-long-smoke-password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await page.getByLabel("New project name").fill("Smoke project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Quality overview" })).toBeVisible();

  await page.getByRole("link", { name: "Import" }).click();
  const csv = [
    "testName,status,failureMessage,environment,build,timestamp",
    "smoke test works,passed,,linux,build-1,2026-01-01T12:00:00Z",
    "smoke test works,passed,,linux,build-2,2026-01-02T12:00:00Z",
    "smoke test works,failed,AssertionError,linux,build-3,2026-01-03T12:00:00Z",
  ].join("\n");
  await page.getByLabel("Choose CSV or JUnit XML file").setInputFiles({ name: "smoke.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("3 observations parsed successfully")).toBeVisible();
  const importButton = page.getByRole("button", { name: "Import 3 observations" });
  await expect(importButton).toBeEnabled();
  await importButton.click({ force: true });
  await expect(page.getByText("Import complete ✓")).toBeVisible();

  await page.getByRole("link", { name: "Tests" }).click();
  await page.getByRole("link", { name: "smoke test works" }).click();
  await expect(page.getByRole("heading", { name: "smoke test works" })).toBeVisible();
  await expect(page.getByText("First failing build:")).toBeVisible();
});
