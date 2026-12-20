import type { TestAnalysis } from "./types";

export function recommendationFor(test: TestAnalysis): string {
  switch (test.classification) {
    case "Stable":
      return "No failures observed. No action needed.";
    case "Likely flaky":
      return "Quarantine this test while you check timing, randomness, and shared state.";
    case "Likely defect":
      return "Fix the code; the same error is appearing repeatedly.";
    case "Possible regression": {
      const failedIndex = test.runs.findIndex((run, index) =>
        index > 0 && run.status === "failed" && test.runs[index - 1].status === "passed",
      );
      const lastPassedBuild = failedIndex > 0 ? test.runs[failedIndex - 1].build || "unknown build" : "unknown build";
      const firstFailedBuild = failedIndex >= 0 ? test.runs[failedIndex].build || "unknown build" : "unknown build";
      return `Last passed at ${lastPassedBuild}, first failed at ${firstFailedBuild}. Review code changes between them.`;
    }
    case "Insufficient evidence":
      return test.totalRuns < 3
        ? "Collect more runs."
        : "Always failing with changing errors. Check the test setup or environment before suspecting the code.";
  }
}

export function topEnvironmentFor(test: TestAnalysis): string {
  if (test.failures < 3) return "No clear environment pattern";
  const dominant = [...test.environments]
    .filter((environment) => environment.failed > 0)
    .sort((a, b) => b.failed - a.failed)[0];
  if (!dominant || dominant.failed / test.failures < 0.7) return "No clear environment pattern";
  const percentage = Math.round((dominant.failed / test.failures) * 100);
  return `${dominant.label} (${percentage}%)`;
}
