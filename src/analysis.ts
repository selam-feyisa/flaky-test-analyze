import { detectCause } from "./causes";
import type {
  Classification,
  EvidenceStrength,
  FailurePattern,
  TestAnalysis,
  TestRun,
} from "./types";

/**
 * Rules for this educational heuristic:
 * - Fewer than 3 observations: insufficient evidence.
 * - At least 3 observations with no failures: stable.
 * - At least 5 observations, with the first passing and every later run failing:
 *   possible regression.
 * - At least 3 other observations with both pass and fail: likely flaky.
 * - At least 3 all-failed observations with a recurring failure-log signature:
 *   likely defect.
 * - All-failed samples without a recurring failure-log signature: insufficient
 *   evidence to separate a code defect from an environment/test issue.
 *
 * Sample size labels describe observation count, not confidence or probability:
 * fewer than 5 = Small, 5–9 = Medium, 10+ = Large.
 */
export interface ClassificationOptions {
  minimumObservations?: number;
  minimumRegressionStreak?: number;
}

export function classifyTest(runs: TestRun[], options: ClassificationOptions = {}): TestAnalysis {
  const minimumObservations = options.minimumObservations ?? 3;
  const minimumRegressionStreak = options.minimumRegressionStreak ?? 2;
  const orderedRuns = [...runs];
  const hasCompleteTimestamps = orderedRuns.every(
    (run): run is TestRun & { timestamp: string } =>
      typeof run.timestamp === "string" &&
      !Number.isNaN(Date.parse(run.timestamp)),
  );
  if (hasCompleteTimestamps) {
    orderedRuns.sort(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
    );
  }
  const totalRuns = orderedRuns.length;
  const failures = orderedRuns.filter((run) => run.status === "failed").length;
  const passes = totalRuns - failures;
  const failureRate = totalRuns ? failures / totalRuns : 0;
  const failurePatterns = groupFailurePatterns(orderedRuns);
  const outcomeChanges = orderedRuns.reduce(
    (count, run, index) =>
      index > 0 && run.status !== orderedRuns[index - 1].status
        ? count + 1
        : count,
    0,
  );
  let consecutiveFailures = 0;
  for (let index = orderedRuns.length - 1; index >= 0; index -= 1) {
    if (orderedRuns[index].status !== "failed") break;
    consecutiveFailures += 1;
  }

  let classification: Classification;
  if (totalRuns < minimumObservations) {
    classification = "Insufficient evidence";
  } else if (failures === 0) {
    classification = "Stable";
  } else if (
    totalRuns >= Math.max(5, minimumObservations) &&
    hasCompleteTimestamps &&
    outcomeChanges === 1 &&
    orderedRuns[0]?.status === "passed" &&
    orderedRuns[totalRuns - 1]?.status === "failed" &&
    consecutiveFailures >= minimumRegressionStreak
  ) {
    classification = "Possible regression";
  } else if (passes > 0) {
    classification = "Likely flaky";
  } else if (failurePatterns.some((pattern) => pattern.occurrences >= 2)) {
    classification = "Likely defect";
  } else {
    classification = "Insufficient evidence";
  }

  const evidenceStrength: EvidenceStrength =
    totalRuns >= 10 ? "Large" : totalRuns >= 5 ? "Medium" : "Small";
  const environments = distribution(orderedRuns, "environment");
  const builds = distribution(orderedRuns, "build");
  const explanation = buildExplanation(
    classification,
    totalRuns,
    failures,
    passes,
    outcomeChanges,
    consecutiveFailures,
    environments,
    builds,
    failurePatterns,
  );

  const suspectedCause = detectCause(orderedRuns, environments);

  return {
    testName: orderedRuns[0]?.testName ?? "",
    runs: orderedRuns,
    totalRuns,
    failures,
    failureRate,
    outcomeChanges,
    consecutiveFailures,
    classification,
    evidenceStrength,
    environments,
    builds,
    failurePatterns,
    suspectedCause,
    explanation,
  };
}

export function analyzeRuns(runs: TestRun[], options: ClassificationOptions = {}): TestAnalysis[] {
  const groups = new Map<string, TestRun[]>();
  for (const run of runs) {
    const key = run.testName.trim();
    const group = groups.get(key) ?? [];
    group.push(run);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((testRuns) => classifyTest(testRuns, options))
    .sort((a, b) => a.testName.localeCompare(b.testName));
}

function distribution(
  runs: TestRun[],
  key: "environment" | "build",
): Array<{ label: string; passed: number; failed: number }> {
  const counts = new Map<string, { passed: number; failed: number }>();
  for (const run of runs) {
    const label = run[key]?.trim();
    if (!label) continue;
    const count = counts.get(label) ?? { passed: 0, failed: 0 };
    count[run.status] += 1;
    counts.set(label, count);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, ...count }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function groupFailurePatterns(runs: TestRun[]): FailurePattern[] {
  const patterns = new Map<string, FailurePattern>();
  for (const run of runs) {
    if (run.status !== "failed" || !run.failureMessage?.trim()) continue;
    const message = run.failureMessage
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (!message) continue;
    // Numbers and memory addresses change on every run (e.g. "expected 9 to be < 7"),
    // so they are replaced with "#" to group the same error together.
    const signature = message
      .toLowerCase()
      .replace(/0x[0-9a-f]+/g, "#")
      .replace(/\d+(\.\d+)?/g, "#")
      .replace(/\s+/g, " ");
    const pattern = patterns.get(signature);
    if (pattern) {
      pattern.occurrences += 1;
    } else {
      patterns.set(signature, { signature, message, occurrences: 1 });
    }
  }
  return [...patterns.values()].sort(
    (a, b) => b.occurrences - a.occurrences || a.message.localeCompare(b.message),
  );
}

function buildExplanation(
  classification: Classification,
  totalRuns: number,
  failures: number,
  passes: number,
  outcomeChanges: number,
  consecutiveFailures: number,
  environments: Array<{ label: string; passed: number; failed: number }>,
  builds: Array<{ label: string; passed: number; failed: number }>,
  failurePatterns: FailurePattern[],
): string[] {
  const statements = [`${totalRuns} observation${totalRuns === 1 ? "" : "s"}: ${passes} passed and ${failures} failed.`];
  if (classification === "Stable") {
    statements.push("No failures were observed across at least 3 observations; the test is labeled stable for this sample.");
  } else if (classification === "Possible regression") {
    statements.push(
      `Timestamp-ordered history has exactly one pass-to-fail change and ends with ${consecutiveFailures} failures; this pattern may indicate a regression.`,
    );
  } else if (classification === "Likely flaky") {
    statements.push(
      `Both outcomes occurred across the sample, with ${outcomeChanges} pass/fail change${outcomeChanges === 1 ? "" : "s"}; intermittent outcomes support a flaky hypothesis.`,
    );
  } else if (classification === "Likely defect") {
    statements.push(
      `Every observed run failed, and the same failure-log pattern repeated ${failurePatterns[0].occurrences} times; this reproducibility supports a defect hypothesis.`,
    );
  } else if (totalRuns < 3) {
    statements.push(
      `At least 3 observations are required before this heuristic classifies a failure pattern.`,
    );
  } else if (failures > 0 && passes === 0) {
    statements.push(
      `Every observed run failed, but no failure-log pattern repeated; more evidence is needed to distinguish a code defect from an environment or test issue.`,
    );
  } else {
    statements.push(`No failure pattern was classified from this sample.`);
  }
  if (consecutiveFailures > 0) {
    statements.push(`${consecutiveFailures} consecutive failure${consecutiveFailures === 1 ? "" : "s"} at the end of the observed history.`);
  }
  if (failures > 0 && failurePatterns.length === 0) {
    statements.push(
      `No failure messages were supplied; the analysis uses outcomes and run metadata only.`,
    );
  } else if (failurePatterns.length > 0) {
    statements.push(
      `${failurePatterns.length} distinct failure-log pattern${failurePatterns.length === 1 ? "" : "s"} found; patterns group failed runs by their first non-empty log line.`,
    );
  }
  const failedEnvironments = environments.filter((item) => item.failed > 0);
  const passingEnvironments = environments.filter((item) => item.passed > 0);
  if (failedEnvironments.length > 0 && passingEnvironments.length > 0) {
    statements.push(
      `Failures appear in ${failedEnvironments.map((item) => item.label).join(", ")}; passes appear in ${passingEnvironments.map((item) => item.label).join(", ")}.`,
    );
  }
  const failedBuilds = builds.filter((item) => item.failed > 0);
  if (failedBuilds.length > 1) {
    statements.push(`Failures span ${failedBuilds.length} different builds.`);
  }
  return statements;
}

export function evidenceLabel(strength: EvidenceStrength): string {
  return strength;
}
