import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

const [fileArg] = process.argv.slice(2);
const file = fileArg && resolve(fileArg);
const baseUrl = (process.env.FLAKEWATCH_URL || "http://localhost:3001").replace(/\/$/, "");
const projectId = process.env.FLAKEWATCH_PROJECT_ID;
const token = process.env.FLAKEWATCH_TOKEN;

if (!file || !projectId || !token) {
  console.error("Usage: FLAKEWATCH_PROJECT_ID=... FLAKEWATCH_TOKEN=... node scripts/upload-junit.mjs <results.xml|results.csv>");
  process.exit(2);
}

const content = await readFile(file);
if (content.byteLength > 2 * 1024 * 1024) {
  console.error("Upload is larger than the 2 MB limit.");
  process.exit(2);
}
const fileName = basename(file);
const contentType = fileName.toLowerCase().endsWith(".xml") ? "application/xml" : "text/csv";
const response = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/ingest`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": contentType,
    "X-File-Name": fileName,
  },
  body: content,
});
const result = await response.json().catch(() => ({}));
if (!response.ok) {
  console.error(result.error || `FlakeWatch returned HTTP ${response.status}.`);
  process.exit(1);
}
console.log(`FlakeWatch imported ${result.imported} observations and skipped ${result.skipped} duplicates from ${fileName}.`);
