// Run a vitest project many times and merge the results into ONE JUnit XML file
// that can be imported in FlakeWatch ("Import runs").
//
// Usage: node scripts/run-tests.mjs <projectDir> <runs> <output.xml>
// Example: node scripts/run-tests.mjs demo-project 15 demo-runs.xml
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Return every <testsuite>...</testsuite> block of one JUnit document. */
export function extractSuites(xml) {
  return xml.match(/<testsuite\b[\s\S]*?<\/testsuite>/g) ?? [];
}

/** Merge the suites of many runs into one <testsuites> document. */
export function mergeJUnit(documents) {
  const suites = documents.flatMap(extractSuites);
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="merged runs">\n${suites.join("\n")}\n</testsuites>\n`;
}

function main() {
  const [project, runsArg, output] = process.argv.slice(2);
  const runs = Number(runsArg);
  if (!project || !Number.isInteger(runs) || runs < 1 || !output) {
    console.error("Usage: node scripts/run-tests.mjs <projectDir> <runs> <output.xml>");
    process.exit(1);
  }
  const folder = mkdtempSync(join(tmpdir(), "flake-"));
  const documents = [];
  for (let index = 1; index <= runs; index += 1) {
    const file = join(folder, `run-${index}.xml`);
    // vitest exits with code 1 when a test fails; that is expected here.
    spawnSync("npx", ["vitest", "run", "--root", project, "--reporter=junit", `--outputFile=${file}`], { stdio: "ignore", shell: process.platform === "win32" });
    try { documents.push(readFileSync(file, "utf8")); } catch { console.error(`Run ${index} produced no report`); }
    process.stdout.write(`run ${index}/${runs}\r`);
  }
  rmSync(folder, { recursive: true, force: true });
  writeFileSync(output, mergeJUnit(documents));
  console.log(`\nSaved ${documents.length} runs to ${output}. Import it in FlakeWatch with "Import runs".`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
