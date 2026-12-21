import { createHmac, createHash, randomBytes, scryptSync, timingSafeEqual, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import cors from "cors";
import express, { type ErrorRequestHandler, type Request, type Response, type NextFunction } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { z } from "zod";
import { analyzeRuns } from "../src/analysis.js";
import { parseRunsCsv } from "../src/csv.js";
import { parseJUnitXml } from "../src/junit.js";
import type { Classification, TestRun } from "../src/types.js";
import { openDatabase } from "./db.js";

type Db = ReturnType<typeof openDatabase>;
type User = { id: string; email: string; display_name: string; role: "admin" | "member" };
type Project = { id: string; name: string; owner_id: string; min_observations: number; min_regression_streak: number; created_at: string; updated_at: string };
type Row = Record<string, unknown>;
type RequestWithUser = Request & { user?: User };
const SESSION_COOKIE = "flakewatch_session";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const now = () => new Date().toISOString();
const id = () => randomUUID();
const routeParam = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? "" : value ?? "";

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function cookieValue(request: Request, name: string): string | undefined {
  const header = request.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return undefined;
}

function signSession(sessionId: string, secret: string): string {
  return createHmac("sha256", secret).update(sessionId).digest("base64url");
}

function setSessionCookie(response: Response, sessionId: string, secret: string, maxAge: number): void {
  const value = `${sessionId}.${signSession(sessionId, secret)}`;
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAge / 1000)}${secure}`);
}

function requireUser(db: Db, secret: string) {
  return (request: RequestWithUser, _response: Response, next: NextFunction) => {
    try {
      const cookie = cookieValue(request, SESSION_COOKIE);
      if (!cookie) throw new HttpError(401, "Sign in to continue.");
      const [sessionId, signature] = cookie.split(".");
      if (!sessionId || !signature) throw new HttpError(401, "Your session is invalid. Sign in again.");
      const expected = signSession(sessionId, secret);
      const actualBuffer = Buffer.from(signature);
      const expectedBuffer = Buffer.from(expected);
      if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) throw new HttpError(401, "Your session is invalid. Sign in again.");
      const row = db.prepare("SELECT u.id, u.email, u.display_name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?").get(sessionId, now()) as User | undefined;
      if (!row) throw new HttpError(401, "Your session expired. Sign in again.");
      request.user = row;
      next();
    } catch (error) { next(error); }
  };
}

function requireProject(db: Db, allowMember = true) {
  return (request: RequestWithUser, _response: Response, next: NextFunction) => {
    try {
      const projectId = routeParam(request.params.projectId);
      const membership = db.prepare("SELECT p.*, pm.role AS member_role FROM projects p JOIN project_members pm ON pm.project_id = p.id WHERE p.id = ? AND pm.user_id = ?").get(projectId, request.user!.id) as (Project & { member_role: "admin" | "member" }) | undefined;
      if (!membership) throw new HttpError(404, "Project not found.");
      if (!allowMember && membership.member_role !== "admin" && request.user!.role !== "admin") throw new HttpError(403, "Project admin access is required.");
      request.project = membership;
      next();
    } catch (error) { next(error); }
  };
}

/* eslint-disable @typescript-eslint/no-namespace */
declare global {
  namespace Express {
    interface Request { user?: User; project?: Project & { member_role?: "admin" | "member" }; }
  }
}

function appendAudit(db: Db, projectId: string | null, userId: string | null, action: string, details: Row = {}): void {
  db.prepare("INSERT INTO audit_log (id, project_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id(), projectId, userId, action, JSON.stringify(details), now());
}

function projectAnalyses(db: Db, project: Project) {
  const rows = db.prepare("SELECT id, test_name, status, failure_message, environment, build, timestamp FROM observations WHERE project_id = ? ORDER BY COALESCE(timestamp, created_at), created_at, id").all(project.id) as Array<Row>;
  const runs: TestRun[] = rows.map((row) => ({
    id: String(row.id), testName: String(row.test_name), status: row.status as TestRun["status"],
    ...(row.failure_message ? { failureMessage: String(row.failure_message) } : {}),
    ...(row.environment ? { environment: String(row.environment) } : {}),
    ...(row.build ? { build: String(row.build) } : {}),
    ...(row.timestamp ? { timestamp: String(row.timestamp) } : {}),
  }));
  return analyzeRuns(runs, { minimumObservations: project.min_observations, minimumRegressionStreak: project.min_regression_streak });
}

function updateClassificationHistory(db: Db, projectId: string, analyses: ReturnType<typeof analyzeRuns>): void {
  const latest = db.prepare("SELECT label, reason FROM classification_history WHERE project_id = ? AND test_name = ? ORDER BY computed_at DESC LIMIT 1");
  const insert = db.prepare("INSERT INTO classification_history (id, project_id, test_name, label, reason, computed_at) VALUES (?, ?, ?, ?, ?, ?)");
  for (const analysis of analyses) {
    const reason = JSON.stringify(analysis.explanation);
    const previous = latest.get(projectId, analysis.testName) as { label: string; reason: string } | undefined;
    if (!previous || previous.label !== analysis.classification || previous.reason !== reason) insert.run(id(), projectId, analysis.testName, analysis.classification, reason, now());
  }
}

function csvCell(value: unknown): string { return `"${String(value ?? "").replaceAll('"', '""')}"`; }

function parseUpload(fileName: string, content: string): TestRun[] {
  try {
    if (fileName.toLowerCase().endsWith(".xml")) return parseJUnitXml(content);
    const parsed = parseRunsCsv(content);
    if (parsed.errors.length) throw new HttpError(400, parsed.errors.join(" "));
    return parsed.runs;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, error instanceof Error ? error.message : "The uploaded file is not valid CSV or JUnit XML.");
  }
}

function persistObservations(db: Db, projectId: string, userId: string, fileName: string, runs: TestRun[]) {
  if (runs.length > 20_000) throw new HttpError(413, "This upload contains too many observations (maximum 20,000).");
  db.exec("BEGIN IMMEDIATE");
  let imported = 0;
  try {
    const insert = db.prepare("INSERT OR IGNORE INTO observations (id, project_id, test_name, status, failure_message, environment, build, timestamp, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const run of runs) {
      const key = createHash("sha256").update(JSON.stringify([run.testName.trim(), run.build || "", run.timestamp || "", run.environment || ""])).digest("hex");
      const result = insert.run(id(), projectId, run.testName.trim(), run.status, run.failureMessage ?? null, run.environment ?? null, run.build ?? null, run.timestamp ?? null, key, now());
      imported += Number(result.changes);
    }
    const skipped = runs.length - imported;
    db.prepare("INSERT INTO uploads (id, project_id, file_name, uploaded_at, observation_count, imported_count, skipped_count, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id(), projectId, fileName, now(), runs.length, imported, skipped, userId);
    appendAudit(db, projectId, userId, "project.ingest", { fileName, imported, skipped });
    db.exec("COMMIT");
    return { imported, skipped };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function createApp(options: { databasePath?: string; sessionSecret?: string; allowedOrigin?: string } = {}) {
  const db = openDatabase(options.databasePath);
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || (process.env.NODE_ENV === "production" ? "" : "development-session-secret-change-before-deploy");
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters.");
  const allowedOrigin = options.allowedOrigin || process.env.VITE_DEV_ORIGIN || "http://localhost:5173";
  const app = express();
  app.locals.db = db;
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: process.env.NODE_ENV === "production" ? undefined : false }));
  app.use(cors({ origin: allowedOrigin, credentials: true, methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization", "X-File-Name"] }));
  app.use(express.json({ limit: "2mb" }));
  app.use(express.text({ type: ["text/*", "application/xml", "text/xml"], limit: "2mb" }));
  app.use("/api", rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false }));

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many authentication attempts. Try again later." } });
  const authenticated = requireUser(db, sessionSecret);

  app.get("/api/health", (_request, response) => response.json({ status: "ok", database: "sqlite" }));

  app.post("/api/auth/register", authLimiter, (request, response) => {
    const schema = z.object({ email: z.string().trim().email().max(254), displayName: z.string().trim().min(1).max(80), password: z.string().min(10).max(128) });
    const input = schema.parse(request.body);
    const userId = id();
    const salt = randomBytes(16).toString("hex");
    const passwordHash = scryptSync(input.password, salt, 64).toString("hex");
    const role = Number((db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count) === 0 ? "admin" : "member";
    try {
      db.prepare("INSERT INTO users (id, email, display_name, password_salt, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(userId, input.email.toLowerCase(), input.displayName, salt, passwordHash, role, now());
    } catch (error) {
      if (String(error).includes("UNIQUE")) throw new HttpError(409, "An account with this email already exists.");
      throw error;
    }
    const user = db.prepare("SELECT id, email, display_name, role FROM users WHERE id = ?").get(userId) as User;
    const sessionId = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").run(sessionId, userId, new Date(Date.now() + SESSION_MS).toISOString(), now());
    setSessionCookie(response, sessionId, sessionSecret, SESSION_MS);
    appendAudit(db, null, userId, "auth.register", { role });
    response.status(201).json({ user });
  });

  app.post("/api/auth/login", authLimiter, (request, response) => {
    const input = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(128) }).parse(request.body);
    const row = db.prepare("SELECT id, email, display_name, role, password_salt, password_hash FROM users WHERE email = ? COLLATE NOCASE").get(input.email) as (User & { password_salt: string; password_hash: string }) | undefined;
    const derived = row ? scryptSync(input.password, row.password_salt, 64).toString("hex") : scryptSync(input.password, "flakewatch-invalid-user-salt", 64).toString("hex");
    const valid = Boolean(row && timingSafeEqual(Buffer.from(derived, "hex"), Buffer.from(row.password_hash, "hex")));
    if (!valid || !row) throw new HttpError(401, "Email or password is incorrect.");
    const sessionId = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").run(sessionId, row.id, new Date(Date.now() + SESSION_MS).toISOString(), now());
    setSessionCookie(response, sessionId, sessionSecret, SESSION_MS);
    const { password_salt: _salt, password_hash: _hash, ...user } = row;
    appendAudit(db, null, row.id, "auth.login");
    response.json({ user });
  });

  app.post("/api/auth/logout", authenticated, (request, response) => {
    const sessionId = cookieValue(request, SESSION_COOKIE)?.split(".")[0];
    if (sessionId) db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    setSessionCookie(response, "", sessionSecret, 0);
    appendAudit(db, null, request.user!.id, "auth.logout");
    response.status(204).end();
  });
  app.get("/api/auth/me", authenticated, (request, response) => response.json({ user: request.user }));

  app.get("/api/projects", authenticated, (request, response) => {
    const projects = db.prepare("SELECT p.id, p.name, p.owner_id, p.min_observations, p.min_regression_streak, p.created_at, p.updated_at, pm.role AS member_role FROM projects p JOIN project_members pm ON pm.project_id = p.id WHERE pm.user_id = ? ORDER BY p.updated_at DESC").all(request.user!.id);
    response.json({ projects });
  });
  app.post("/api/projects", authenticated, (request, response) => {
    const input = z.object({ name: z.string().trim().min(1).max(100) }).parse(request.body);
    const projectId = id();
    const timestamp = now();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO projects (id, name, owner_id, min_observations, min_regression_streak, created_at, updated_at) VALUES (?, ?, ?, 3, 2, ?, ?)").run(projectId, input.name, request.user!.id, timestamp, timestamp);
      db.prepare("INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, 'admin', ?)").run(projectId, request.user!.id, timestamp);
      appendAudit(db, projectId, request.user!.id, "project.create", { name: input.name });
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    response.status(201).json({ project: db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) });
  });

  const projectRoute = "/api/projects/:projectId";
  app.get(projectRoute, authenticated, requireProject(db), (request, response) => response.json({ project: request.project }));
  app.patch(projectRoute, authenticated, requireProject(db, false), (request, response) => {
    const input = z.object({ name: z.string().trim().min(1).max(100).optional(), minObservations: z.number().int().min(1).max(100).optional(), minRegressionStreak: z.number().int().min(1).max(100).optional() }).refine((value) => Object.keys(value).length > 0, "Provide at least one project setting.").parse(request.body);
    const current = request.project!;
    const next = { name: input.name ?? current.name, minObservations: input.minObservations ?? current.min_observations, minRegressionStreak: input.minRegressionStreak ?? current.min_regression_streak };
    db.prepare("UPDATE projects SET name = ?, min_observations = ?, min_regression_streak = ?, updated_at = ? WHERE id = ?").run(next.name, next.minObservations, next.minRegressionStreak, now(), current.id);
    appendAudit(db, current.id, request.user!.id, "project.settings.update", next);
    response.json({ project: db.prepare("SELECT * FROM projects WHERE id = ?").get(current.id) });
  });
  app.delete(projectRoute, authenticated, requireProject(db, false), (request, response) => {
    appendAudit(db, request.project!.id, request.user!.id, "project.delete", { name: request.project!.name });
    db.prepare("DELETE FROM projects WHERE id = ?").run(request.project!.id);
    response.status(204).end();
  });

  const projectApi = express.Router({ mergeParams: true });
  projectApi.use(authenticated, requireProject(db));
  projectApi.get("/runs", (request, response) => {
    const page = z.coerce.number().int().min(1).default(1).parse(request.query.page);
    const pageSize = z.coerce.number().int().min(1).max(100).default(100).parse(request.query.pageSize);
    const rows = db.prepare("SELECT id, test_name AS testName, status, failure_message AS failureMessage, environment, build, timestamp FROM observations WHERE project_id = ? ORDER BY COALESCE(timestamp, created_at) DESC, created_at DESC LIMIT ? OFFSET ?").all(request.project!.id, pageSize, (page - 1) * pageSize);
    const total = Number((db.prepare("SELECT COUNT(*) AS count FROM observations WHERE project_id = ?").get(request.project!.id) as { count: number }).count);
    response.json({ runs: rows, page, pageSize, total });
  });
  projectApi.post("/runs", (request, response) => {
    const input = z.object({ testName: z.string().trim().min(1).max(500), status: z.enum(["passed", "failed"]), failureMessage: z.string().max(10_000).optional(), environment: z.string().max(200).optional(), build: z.string().max(200).optional(), timestamp: z.string().datetime().optional() }).parse(request.body);
    const runId = id();
    const createdAt = now();
    const dedupe = JSON.stringify([input.testName, input.build ?? "", input.timestamp ?? "", input.environment ?? ""]);
    db.prepare("INSERT INTO observations (id, project_id, test_name, status, failure_message, environment, build, timestamp, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(runId, request.project!.id, input.testName, input.status, input.failureMessage ?? null, input.environment ?? null, input.build ?? null, input.timestamp ?? null, createHash("sha256").update(dedupe).digest("hex"), createdAt);
    appendAudit(db, request.project!.id, request.user!.id, "observation.create", { testName: input.testName });
    response.status(201).json({ run: { id: runId, ...input } });
  });
  projectApi.patch("/runs/:runId", (request, response) => {
    const runId = routeParam(request.params.runId);
    const input = z.object({ testName: z.string().trim().min(1).max(500), status: z.enum(["passed", "failed"]), failureMessage: z.string().max(10_000).optional(), environment: z.string().max(200).optional(), build: z.string().max(200).optional(), timestamp: z.string().datetime().optional() }).parse(request.body);
    const result = db.prepare("UPDATE observations SET test_name = ?, status = ?, failure_message = ?, environment = ?, build = ?, timestamp = ? WHERE id = ? AND project_id = ?").run(input.testName, input.status, input.failureMessage ?? null, input.environment ?? null, input.build ?? null, input.timestamp ?? null, runId, request.project!.id);
    if (!result.changes) throw new HttpError(404, "Observation not found.");
    appendAudit(db, request.project!.id, request.user!.id, "observation.update", { testName: input.testName });
    response.json({ run: { id: runId, ...input } });
  });
  projectApi.delete("/runs/:runId", (request, response) => {
    const runId = routeParam(request.params.runId);
    const result = db.prepare("DELETE FROM observations WHERE id = ? AND project_id = ?").run(runId, request.project!.id);
    if (!result.changes) throw new HttpError(404, "Observation not found.");
    appendAudit(db, request.project!.id, request.user!.id, "observation.delete", { runId });
    response.status(204).end();
  });
  projectApi.delete("/runs", (request, response) => {
    const count = db.prepare("SELECT COUNT(*) AS count FROM observations WHERE project_id = ?").get(request.project!.id) as { count: number };
    db.prepare("DELETE FROM observations WHERE project_id = ?").run(request.project!.id);
    appendAudit(db, request.project!.id, request.user!.id, "observation.clear", { count: count.count });
    response.json({ deleted: count.count });
  });
  projectApi.get("/dashboard", (request, response) => {
    const analyses = projectAnalyses(db, request.project!);
    updateClassificationHistory(db, request.project!.id, analyses);
    const labels: Record<Classification, number> = { "Likely flaky": 0, "Likely defect": 0, "Possible regression": 0, Stable: 0, "Insufficient evidence": 0 };
    for (const analysis of analyses) labels[analysis.classification] += 1;
    const totalRuns = db.prepare("SELECT COUNT(*) AS count FROM observations WHERE project_id = ?").get(request.project!.id) as { count: number };
    const failures = db.prepare("SELECT COUNT(*) AS count FROM observations WHERE project_id = ? AND status = 'failed'").get(request.project!.id) as { count: number };
    const topFlaky = analyses.filter((item) => item.classification === "Likely flaky").sort((a, b) => b.failureRate - a.failureRate).slice(0, 5);
    response.json({ summary: { totalRuns: Number(totalRuns.count), failedRuns: Number(failures.count), testCases: analyses.length, labels }, topFlaky });
  });

  projectApi.get("/tests", (request, response) => {
    const page = z.coerce.number().int().min(1).default(1).parse(request.query.page);
    const pageSize = z.coerce.number().int().min(1).max(100).default(20).parse(request.query.pageSize);
    const search = z.string().trim().max(200).default("").parse(request.query.search ?? "");
    const label = request.query.label ? z.enum(["Likely flaky", "Likely defect", "Possible regression", "Stable", "Insufficient evidence"]).parse(request.query.label) : undefined;
    const environment = request.query.environment ? z.string().trim().max(100).parse(request.query.environment) : undefined;
    const all = projectAnalyses(db, request.project!);
    updateClassificationHistory(db, request.project!.id, all);
    const filtered = all.filter((item) => (!search || item.testName.toLowerCase().includes(search.toLowerCase())) && (!label || item.classification === label) && (!environment || item.environments.some((entry) => entry.label === environment)));
    response.json({ tests: filtered.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: filtered.length, totalPages: Math.ceil(filtered.length / pageSize) });
  });

  projectApi.get("/tests/:testName", (request, response) => {
    const testName = String(request.params.testName);
    const analysis = projectAnalyses(db, request.project!).find((item) => item.testName === testName);
    if (!analysis) throw new HttpError(404, "Test case not found.");
    updateClassificationHistory(db, request.project!.id, [analysis]);
    const firstFailure = db.prepare("SELECT build, timestamp FROM observations WHERE project_id = ? AND test_name = ? AND status = 'failed' ORDER BY COALESCE(timestamp, created_at), created_at LIMIT 1").get(request.project!.id, testName) as { build: string | null; timestamp: string | null } | undefined;
    const history = db.prepare("SELECT label, reason, computed_at AS computedAt FROM classification_history WHERE project_id = ? AND test_name = ? ORDER BY computed_at DESC LIMIT 50").all(request.project!.id, testName);
    response.json({ test: { ...analysis, firstFailingBuild: firstFailure?.build ?? null, firstFailureAt: firstFailure?.timestamp ?? null, labelHistory: history } });
  });

  projectApi.get("/trends", (request, response) => {
    const projectId = request.project!.id;
    const byBuild = db.prepare("SELECT COALESCE(build, '(no build)') AS label, COUNT(*) AS total, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures FROM observations WHERE project_id = ? GROUP BY build ORDER BY MIN(COALESCE(timestamp, created_at))").all(projectId) as Array<{ label: string; total: number; failures: number }>;
    const byDay = db.prepare("SELECT substr(COALESCE(timestamp, created_at), 1, 10) AS label, COUNT(*) AS total, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures FROM observations WHERE project_id = ? GROUP BY label ORDER BY label").all(projectId) as Array<{ label: string; total: number; failures: number }>;
    const rate = (rows: typeof byBuild) => rows.map((row) => ({ ...row, failureRate: row.total ? row.failures / row.total : 0 }));
    response.json({ builds: rate(byBuild), days: rate(byDay) });
  });

  projectApi.get("/report.csv", (request, response) => {
    const analyses = projectAnalyses(db, request.project!);
    updateClassificationHistory(db, request.project!.id, analyses);
    const header = ["testName", "classification", "totalRuns", "failures", "failureRate", "topFailurePattern", "recommendation"];
    const rows = analyses.map((item) => [item.testName, item.classification, item.totalRuns, item.failures, `${Math.round(item.failureRate * 100)}%`, item.failurePatterns[0]?.message ?? "", item.explanation.join(" ")]);
    response.type("text/csv").attachment("flakewatch-report.csv").send([header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n"));
  });

  projectApi.post("/imports", (request, response) => {
    const input = z.object({ fileName: z.string().min(1).max(255), content: z.string().max(2_000_000) }).parse(request.body);
    const runs = parseUpload(input.fileName, input.content);
    response.status(201).json(persistObservations(db, request.project!.id, request.user!.id, input.fileName, runs));
  });

  projectApi.get("/activity", (request, response) => {
    const limit = z.coerce.number().int().min(1).max(100).default(50).parse(request.query.limit);
    const audit = db.prepare("SELECT a.id, a.action, a.details, a.created_at AS createdAt, u.email, u.display_name AS displayName FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.project_id = ? ORDER BY a.created_at DESC LIMIT ?").all(request.project!.id, limit);
    const labels = db.prepare("SELECT test_name AS testName, label, reason, computed_at AS computedAt FROM classification_history WHERE project_id = ? ORDER BY computed_at DESC LIMIT ?").all(request.project!.id, limit);
    response.json({ audit, labels });
  });

  projectApi.get("/members", (request, response) => {
    const members = db.prepare("SELECT u.id, u.email, u.display_name AS displayName, pm.role, pm.added_at AS addedAt FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? ORDER BY pm.added_at").all(request.project!.id);
    response.json({ members });
  });
  projectApi.post("/members", requireProject(db, false), (request, response) => {
    const input = z.object({ email: z.string().trim().email().max(254), role: z.enum(["admin", "member"]).default("member") }).parse(request.body);
    const target = db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").get(input.email) as { id: string } | undefined;
    if (!target) throw new HttpError(404, "No user has registered with that email yet.");
    db.prepare("INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)").run(request.project!.id, target.id, input.role, now());
    appendAudit(db, request.project!.id, request.user!.id, "project.member.add", { email: input.email, role: input.role });
    response.status(201).json({ ok: true });
  });
  projectApi.delete("/members/:memberId", requireProject(db, false), (request, response) => {
    const memberId = routeParam(request.params.memberId);
    if (memberId === request.project!.owner_id) throw new HttpError(400, "The project owner cannot be removed.");
    db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(request.project!.id, memberId);
    appendAudit(db, request.project!.id, request.user!.id, "project.member.remove", { memberId });
    response.status(204).end();
  });

  projectApi.get("/tokens", requireProject(db, false), (request, response) => {
    const tokens = db.prepare("SELECT id, name, created_at AS createdAt, revoked_at AS revokedAt FROM api_tokens WHERE project_id = ? ORDER BY created_at DESC").all(request.project!.id);
    response.json({ tokens });
  });
  projectApi.post("/tokens", requireProject(db, false), (request, response) => {
    const input = z.object({ name: z.string().trim().min(1).max(80) }).parse(request.body);
    const token = `fw_${randomBytes(32).toString("base64url")}`;
    const tokenId = id();
    db.prepare("INSERT INTO api_tokens (id, project_id, name, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(tokenId, request.project!.id, input.name, createHash("sha256").update(token).digest("hex"), request.user!.id, now());
    appendAudit(db, request.project!.id, request.user!.id, "project.token.create", { name: input.name });
    response.status(201).json({ token, id: tokenId, name: input.name });
  });
  projectApi.delete("/tokens/:tokenId", requireProject(db, false), (request, response) => {
    const tokenId = routeParam(request.params.tokenId);
    db.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND project_id = ? AND revoked_at IS NULL").run(now(), tokenId, request.project!.id);
    appendAudit(db, request.project!.id, request.user!.id, "project.token.revoke", { tokenId });
    response.status(204).end();
  });

  const ingestHandler = (request: Request, response: Response, next: NextFunction) => {
    try {
      const token = request.header("authorization")?.match(/^Bearer (fw_[A-Za-z0-9_-]+)$/)?.[1];
      if (!token) throw new HttpError(401, "A valid project bearer token is required.");
      const row = db.prepare("SELECT project_id, created_by FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL").get(createHash("sha256").update(token).digest("hex")) as { project_id: string; created_by: string } | undefined;
      if (!row || row.project_id !== request.project!.id) throw new HttpError(401, "The project token is invalid or revoked.");
      const fileName = request.header("x-file-name") || "test-results.csv";
      const content = typeof request.body === "string" ? request.body : z.object({ fileName: z.string().max(255).optional(), content: z.string().max(2_000_000) }).parse(request.body).content;
      const resolvedName = typeof request.body === "string" ? fileName : z.object({ fileName: z.string().max(255).optional(), content: z.string() }).parse(request.body).fileName || fileName;
      const runs = parseUpload(resolvedName, content);
      response.status(201).json(persistObservations(db, request.project!.id, row.created_by, resolvedName, runs));
    } catch (error) { next(error); }
  };

  app.post(`${projectRoute}/ingest`, (request, _response, next) => {
    const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(routeParam(request.params.projectId)) as Project | undefined;
    if (!project) return next(new HttpError(404, "Project not found."));
    request.project = project;
    next();
  }, ingestHandler);
  app.use(projectRoute, authenticated, requireProject(db), projectApi);
  const webRoot = resolve(process.cwd(), "dist");
  app.use(express.static(webRoot));
  app.use((request, response, next) => {
    if (request.method === "GET" && !request.path.startsWith("/api/")) {
      response.sendFile(resolve(webRoot, "index.html"), (error) => { if (error) next(error); });
    } else next();
  });
  app.use((_request, _response, next) => next(new HttpError(404, "Route not found.")));
  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof z.ZodError) {
      response.status(400).json({ error: "Request validation failed.", issues: error.issues.map((issue) => ({ path: issue.path, message: issue.message })) });
      return;
    }
    if (error instanceof HttpError) { response.status(error.status).json({ error: error.message }); return; }
    if (String(error).includes("UNIQUE constraint failed: project_members")) { response.status(409).json({ error: "This user is already a project member." }); return; }
    if (String(error).includes("FOREIGN KEY constraint failed")) { response.status(409).json({ error: "This change conflicts with related project data." }); return; }
    console.error("FlakeWatch request error", error);
    response.status(500).json({ error: "An internal server error occurred." });
  };
  app.use(errorHandler);
  return app;
}
