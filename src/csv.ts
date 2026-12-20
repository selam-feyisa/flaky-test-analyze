import type { RunStatus, TestRun } from "./types";

export const CSV_COLUMNS = [
  "testName",
  "status",
  "failureMessage",
  "environment",
  "build",
  "timestamp",
] as const;

export interface CsvResult {
  runs: TestRun[];
  errors: string[];
}

export function parseRunsCsv(input: string): CsvResult {
  let rows: string[][];
  try {
    rows = parseCsvRows(input.replace(/^\uFEFF/, ""));
  } catch (error) {
    return {
      runs: [],
      errors: [error instanceof Error ? error.message : "The CSV format is invalid."],
    };
  }
  if (rows.length === 0 || (rows.length === 1 && rows[0].every((cell) => !cell.trim()))) {
    return { runs: [], errors: ["The CSV file is empty. Add a header row and at least one observation."] };
  }

  const headers = rows[0].map((cell) => cell.trim());
  if (new Set(headers).size !== headers.length) {
    return { runs: [], errors: ["The CSV header contains duplicate column names."] };
  }
  const missing = ["testName", "status"].filter((required) => !headers.includes(required));
  if (missing.length > 0) {
    return {
      runs: [],
      errors: [`Missing required column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`],
    };
  }

  const errors: string[] = [];
  const runs: TestRun[] = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (row.every((cell) => !cell.trim())) continue;
    const lineNumber = rowIndex + 1;
    if (row.length !== headers.length) {
      errors.push(`Line ${lineNumber}: expected ${headers.length} columns, found ${row.length}.`);
      continue;
    }
    const value = (column: string) => row[headers.indexOf(column)]?.trim() ?? "";
    const testName = value("testName");
    const status = value("status").toLowerCase();
    if (!testName) {
      errors.push(`Line ${lineNumber}: testName cannot be empty.`);
      continue;
    }
    if (status !== "passed" && status !== "failed") {
      errors.push(`Line ${lineNumber}: status must be "passed" or "failed".`);
      continue;
    }
    const timestamp = value("timestamp");
    if (timestamp && Number.isNaN(Date.parse(timestamp))) {
      errors.push(`Line ${lineNumber}: timestamp is not a recognizable date.`);
      continue;
    }
    runs.push({
      id: createId(),
      testName,
      status: status as RunStatus,
      ...(value("failureMessage")
        ? { failureMessage: value("failureMessage") }
        : {}),
      ...(value("environment") ? { environment: value("environment") } : {}),
      ...(value("build") ? { build: value("build") } : {}),
      ...(timestamp ? { timestamp } : {}),
    });
  }
  if (runs.length === 0 && errors.length === 0) {
    errors.push("No observations were found below the header row.");
  }
  return { runs, errors };
}

export function serializeRunsCsv(runs: TestRun[]): string {
  const escape = (value: string | undefined) => {
    const text = value ?? "";
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [
    CSV_COLUMNS.join(","),
    ...runs.map((run) =>
      [
        run.testName,
        run.status,
        run.failureMessage,
        run.environment,
        run.build,
        run.timestamp,
      ]
        .map(escape)
        .join(","),
    ),
  ].join("\r\n");
}

function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closedQuote = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        cell += char;
      }
    } else if (closedQuote && char === ",") {
      row.push(cell);
      cell = "";
      closedQuote = false;
    } else if (closedQuote && char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
      closedQuote = false;
    } else if (closedQuote && char === "\r" && input[index + 1] === "\n") {
      // The line feed handles the row boundary on the next iteration.
    } else if (closedQuote) {
      throw new Error("CSV contains unexpected text after a quoted field.");
    } else if (char === '"' && cell.length === 0) {
      quoted = true;
    } else if (char === '"') {
      throw new Error("CSV contains a quote inside an unquoted field.");
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("CSV contains an unclosed quoted field.");
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

function createId(): string {
  return `run-${Math.random().toString(36).slice(2, 10)}`;
}
