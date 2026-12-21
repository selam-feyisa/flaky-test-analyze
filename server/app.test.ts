import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const contexts: Array<{ app: ReturnType<typeof createApp>; folder: string }> = [];
function setup() {
  const folder = mkdtempSync(join(tmpdir(), "flakewatch-api-"));
  const app = createApp({ databasePath: join(folder, "test.sqlite"), sessionSecret: "unit-test-session-secret-longer-than-32-chars" });
  contexts.push({ app, folder });
  return { app, agent: request.agent(app) };
}
afterEach(() => {
  for (const { app, folder } of contexts.splice(0)) {
    app.locals.db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

async function register(agent: ReturnType<typeof request.agent>, email = "admin@example.test") {
  const response = await agent.post("/api/auth/register").send({ email, displayName: "Test User", password: "long-test-password-24" });
  expect(response.status).toBe(201);
  return response.body.user as { id: string; role: string };
}

async function project(agent: ReturnType<typeof request.agent>, name = "Demo project") {
  const response = await agent.post("/api/projects").send({ name });
  expect(response.status).toBe(201);
  return response.body.project as { id: string };
}

describe("FlakeWatch API", () => {
  it("registers, logs in and logs out with a signed httpOnly session cookie", async () => {
    const { agent } = setup();
    const user = await register(agent);
    expect(user.role).toBe("admin");
    const login = await agent.post("/api/auth/login").send({ email: "admin@example.test", password: "long-test-password-24" });
    expect(login.status).toBe(200);
    expect(login.headers["set-cookie"][0]).toContain("HttpOnly");
    expect((await agent.get("/api/auth/me")).body.user.email).toBe("admin@example.test");
    expect((await agent.post("/api/auth/logout")).status).toBe(204);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("prevents another user from reading a project", async () => {
    const context = setup();
    await register(context.agent);
    const created = await project(context.agent);
    const secondUser = request.agent(context.app);
    await register(secondUser, "member@example.test");
    expect((await secondUser.get(`/api/projects/${created.id}/dashboard`)).status).toBe(404);
  });

  it("returns structured validation errors for invalid requests", async () => {
    const { agent } = setup();
    await register(agent);
    const response = await agent.post("/api/projects").send({ name: " " });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Request validation failed.");
    expect(response.body.issues).toBeInstanceOf(Array);
  });

  it("deduplicates CI observations by test, build, timestamp, and environment", async () => {
    const context = setup();
    const { agent } = context;
    await register(agent);
    const created = await project(agent);
    const token = await agent.post(`/api/projects/${created.id}/tokens`).send({ name: "CI" });
    expect(token.status).toBe(201);
    const csv = "testName,status,failureMessage,environment,build,timestamp\nlogin works,passed,,linux,build-1,2026-01-01T12:00:00Z";
    const upload = () => request(context.app).post(`/api/projects/${created.id}/ingest`).set("Authorization", `Bearer ${token.body.token}`).set("Content-Type", "text/csv").set("X-File-Name", "results.csv").send(csv);
    expect((await upload()).body).toEqual({ imported: 1, skipped: 0 });
    expect((await upload()).body).toEqual({ imported: 0, skipped: 1 });
    expect((await agent.get(`/api/projects/${created.id}/tests`)).body.total).toBe(1);
  });

  it("applies project observation thresholds while keeping classifier defaults intact", async () => {
    const context = setup();
    const { agent } = context;
    await register(agent);
    const created = await project(agent);
    const token = await agent.post(`/api/projects/${created.id}/tokens`).send({ name: "CI" });
    const csv = ["testName,status,failureMessage,environment,build,timestamp", ...[1, 2, 3].map((n) => `steady test,passed,,linux,build-${n},2026-01-0${n}T12:00:00Z`)].join("\n");
    const uploaded = await request(context.app).post(`/api/projects/${created.id}/ingest`).set("Authorization", `Bearer ${token.body.token}`).set("Content-Type", "text/csv").send(csv);
    expect(uploaded.body.imported).toBe(3);
    const initial = await agent.get(`/api/projects/${created.id}/tests`);
    expect(initial.body.tests[0].classification).toBe("Stable");
    const threshold = await agent.patch(`/api/projects/${created.id}`).send({ minObservations: 4, minRegressionStreak: 3 });
    expect(threshold.body.project.min_observations).toBe(4);
    const changed = await agent.get(`/api/projects/${created.id}/tests`);
    expect(changed.body.tests[0].classification).toBe("Insufficient evidence");
  });

  it("lists, edits and deletes observations within the owning project", async () => {
    const { agent } = setup();
    await register(agent);
    const created = await project(agent);
    const added = await agent.post(`/api/projects/${created.id}/runs`).send({ testName: "manual test", status: "failed", failureMessage: "AssertionError", environment: "linux", build: "build-1" });
    expect(added.status).toBe(201);
    expect((await agent.get(`/api/projects/${created.id}/runs`)).body.runs).toHaveLength(1);
    const updated = await agent.patch(`/api/projects/${created.id}/runs/${added.body.run.id}`).send({ testName: "renamed test", status: "passed", environment: "linux" });
    expect(updated.status).toBe(200);
    expect(updated.body.run.testName).toBe("renamed test");
    expect((await agent.delete(`/api/projects/${created.id}/runs/${added.body.run.id}`)).status).toBe(204);
    expect((await agent.get(`/api/projects/${created.id}/runs`)).body.total).toBe(0);
  });
});
