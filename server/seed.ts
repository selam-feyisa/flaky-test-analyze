import { createHash, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { openDatabase } from "./db.js";

try { process.loadEnvFile(); } catch { /* A local seed can run without a .env file. */ }
const db = openDatabase();
const timestamp = () => new Date().toISOString();
const demoEmail = process.env.DEMO_EMAIL || "demo@flakewatch.local";
let user = db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").get(demoEmail) as { id: string } | undefined;
let generatedPassword: string | undefined;
if (!user) {
  const password = process.env.DEMO_PASSWORD || randomBytes(18).toString("base64url");
  const salt = randomBytes(16).toString("hex");
  const userId = randomUUID();
  const role = Number((db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count) === 0 ? "admin" : "member";
  db.prepare("INSERT INTO users (id, email, display_name, password_salt, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(userId, demoEmail, "FlakeWatch Demo", salt, scryptSync(password, salt, 64).toString("hex"), role, timestamp());
  user = { id: userId };
  if (!process.env.DEMO_PASSWORD) generatedPassword = password;
}

const existing = db.prepare("SELECT id FROM projects WHERE owner_id = ? AND name = ?").get(user.id, "FlakeWatch Demo Project") as { id: string } | undefined;
const projectId = existing?.id || randomUUID();
const now = timestamp();
let seededCount: number;
db.exec("BEGIN IMMEDIATE");
try {
  if (existing) {
    db.prepare("DELETE FROM observations WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM uploads WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM classification_history WHERE project_id = ?").run(projectId);
  } else {
    db.prepare("INSERT INTO projects (id, name, owner_id, min_observations, min_regression_streak, created_at, updated_at) VALUES (?, ?, ?, 3, 2, ?, ?)").run(projectId, "FlakeWatch Demo Project", user.id, now, now);
    db.prepare("INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, 'admin', ?)").run(projectId, user.id, now);
  }

  const insert = db.prepare("INSERT INTO observations (id, project_id, test_name, status, failure_message, environment, build, timestamp, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const testNames = ["Checkout submits order", "Search filters products", "User profile saves", "Cart totals are correct", "Login accepts valid user", "Password reset sends email", "Payment retries safely", "Order history loads", "Inventory sync completes", "Session refresh works", "CSV export contains headers", "Notification preferences save"];
  const inserted = new Set<string>();
  for (let testIndex = 0; testIndex < testNames.length; testIndex += 1) {
    const category = Math.floor(testIndex / 3);
    for (let buildIndex = 0; buildIndex < 10; buildIndex += 1) {
      const status = category === 0 ? "passed" : category === 1 ? (buildIndex % 3 === testIndex % 3 ? "failed" : "passed") : category === 2 ? "failed" : (buildIndex < 7 ? "passed" : "failed");
      const environment = buildIndex % 2 === 0 ? "ubuntu-latest" : "windows-latest";
      const build = `build-${String(buildIndex + 1).padStart(3, "0")}`;
      const runTime = new Date(Date.UTC(2026, 0, 1 + buildIndex, 12, testIndex)).toISOString();
      const failureMessage = status === "failed" ? (category === 2 ? "AssertionError: expected response status 200" : category === 3 ? "Deployment regression: expected value did not match" : "TimeoutError: request exceeded 5000ms") : null;
      const key = JSON.stringify([testNames[testIndex], build, runTime, environment]);
      if (inserted.has(key)) continue;
      inserted.add(key);
      insert.run(randomUUID(), projectId, testNames[testIndex], status, failureMessage, environment, build, runTime, createHash("sha256").update(key).digest("hex"), now);
    }
  }
  seededCount = inserted.size;
  db.prepare("INSERT INTO uploads (id, project_id, file_name, uploaded_at, observation_count, imported_count, skipped_count, user_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?)").run(randomUUID(), projectId, "seeded-demo-data.csv", now, inserted.size, inserted.size, user.id);
  db.exec("COMMIT");
} catch (error) { db.exec("ROLLBACK"); throw error; }

console.log(`Seeded FlakeWatch Demo Project with 12 tests, 10 builds, and ${seededCount} observations across two environments.`);
console.log(`Login email: ${demoEmail}`);
if (generatedPassword) console.log(`One-time generated password: ${generatedPassword}`);
db.close();
