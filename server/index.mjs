import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";

const port = Number(process.env.PORT || 3001);
const dataFile = resolve(process.env.DATA_FILE || "server/data/runs.json");
const webRoot = resolve("dist");
const contentTypes = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

async function readRuns() {
  try {
    const value = JSON.parse(await readFile(dataFile, "utf8"));
    return Array.isArray(value) ? value : [];
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function saveRuns(runs) {
  await mkdir(dirname(dataFile), { recursive: true });
  const temporary = `${dataFile}.tmp`;
  await writeFile(temporary, `${JSON.stringify(runs, null, 2)}\n`, "utf8");
  await rename(temporary, dataFile);
}

function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, OPTIONS", "access-control-allow-headers": "content-type" });
  response.end(JSON.stringify(body));
}

createServer(async (request, response) => {
  if (request.method === "OPTIONS") return send(response, 204, {});
  if (request.url === "/api/health" && request.method === "GET") return send(response, 200, { status: "ok" });
  if (request.method === "GET" && !request.url?.startsWith("/api/")) {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const requested = resolve(webRoot, `.${pathname}`);
      const file = requested.startsWith(`${webRoot}${sep}`) ? requested : resolve(webRoot, "index.html");
      let body;
      let servedFile = file;
      try { body = await readFile(file); } catch { servedFile = resolve(webRoot, "index.html"); body = await readFile(servedFile); }
      response.writeHead(200, { "content-type": contentTypes[extname(servedFile)] || "application/octet-stream" });
      return response.end(body);
    } catch {
      return send(response, 404, { error: "Build the frontend first with npm run build" });
    }
  }
  if (request.url !== "/api/runs") return send(response, 404, { error: "Route not found" });

  try {
    if (request.method === "GET") {
      const runs = await readRuns();
      return send(response, 200, { runs: runs || [], initialized: runs !== null });
    }
    if (request.method !== "PUT") return send(response, 405, { error: "Method not allowed" });
    let raw = "";
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > 10_000_000) return send(response, 413, { error: "Request is too large" });
    }
    const payload = JSON.parse(raw);
    if (!Array.isArray(payload.runs)) return send(response, 400, { error: "Expected a runs array" });
    const valid = payload.runs.every((run) => run && typeof run.id === "string" && typeof run.testName === "string" && run.testName.trim() && ["passed", "failed"].includes(run.status));
    if (!valid) return send(response, 400, { error: "Each observation needs an id, testName, and passed or failed status" });
    await saveRuns(payload.runs);
    return send(response, 200, { runs: payload.runs });
  } catch (error) {
    return send(response, error instanceof SyntaxError ? 400 : 500, { error: error instanceof SyntaxError ? "Invalid JSON" : "Could not access run storage" });
  }
}).listen(port, () => console.log(`FlakeWatch API listening on http://localhost:${port}`));
