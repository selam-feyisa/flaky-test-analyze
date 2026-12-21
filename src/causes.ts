import type { SuspectedCause, TestRun } from "./types";

/**
 * Keyword rules applied to the failure messages. The first matching rule wins,
 * so the order matters. This is a hint for where to start debugging, not proof.
 */
const MESSAGE_RULES: Array<{ category: SuspectedCause["category"]; pattern: RegExp }> = [
  { category: "Timing / async", pattern: /time(d)?[ -]?out|deadline|too slow|did not (load|finish|complete) in time|exceeded/i },
  { category: "Network / external service", pattern: /econnrefused|econnreset|enotfound|etimedout|connection (refused|reset|error|closed)|network|socket|dns|fetch failed|50[234]\b/i },
  { category: "Concurrency / race condition", pattern: /race condition|\brace\b|deadlock|concurrent|already (locked|in use)/i },
  { category: "Resource limits", pattern: /out of memory|enomem|enospc|emfile|no space left|too many open files/i },
  { category: "Randomness", pattern: /random|seed|non-?determin/i },
];

export function detectCause(
  runs: TestRun[],
  environments: Array<{ label: string; passed: number; failed: number }>,
): SuspectedCause {
  const failed = runs.filter((run) => run.status === "failed");
  if (failed.length === 0) return { category: "None", evidence: "No failures observed." };

  const messages = failed.map((run) => run.failureMessage ?? "");
  for (const rule of MESSAGE_RULES) {
    const matches = messages.filter((message) => rule.pattern.test(message)).length;
    if (matches > 0) {
      return {
        category: rule.category,
        evidence: `${matches} of ${failed.length} failure message${failed.length === 1 ? "" : "s"} match ${rule.category.toLowerCase()} keywords.`,
      };
    }
  }

  // No keyword matched: check whether the failures are concentrated in one environment.
  const withFailures = environments.filter((item) => item.failed > 0);
  const dominant = [...withFailures].sort((a, b) => b.failed - a.failed)[0];
  if (dominant && environments.length > 1 && dominant.failed / failed.length >= 0.7 && failed.length >= 3) {
    return {
      category: "Environment-specific",
      evidence: `${dominant.failed} of ${failed.length} failures happened in ${dominant.label}.`,
    };
  }
  return { category: "Unknown", evidence: "No known keyword or environment pattern was found in the failure data." };
}
