export type RunStatus = "passed" | "failed";

export interface TestRun {
  id: string;
  testName: string;
  status: RunStatus;
  failureMessage?: string;
  environment?: string;
  build?: string;
  timestamp?: string;
}

export interface FailurePattern {
  signature: string;
  message: string;
  occurrences: number;
}

export type CauseCategory =
  | "Timing / async"
  | "Network / external service"
  | "Randomness"
  | "Concurrency / race condition"
  | "Resource limits"
  | "Environment-specific"
  | "Unknown"
  | "None";

export interface SuspectedCause {
  category: CauseCategory;
  evidence: string;
}

export type Classification =
  | "Stable"
  | "Likely flaky"
  | "Possible regression"
  | "Likely defect"
  | "Insufficient evidence";

export type EvidenceStrength = "Small" | "Medium" | "Large";

export interface TestAnalysis {
  testName: string;
  runs: TestRun[];
  totalRuns: number;
  failures: number;
  failureRate: number;
  outcomeChanges: number;
  consecutiveFailures: number;
  classification: Classification;
  evidenceStrength: EvidenceStrength;
  environments: Array<{ label: string; passed: number; failed: number }>;
  builds: Array<{ label: string; passed: number; failed: number }>;
  failurePatterns: FailurePattern[];
  suspectedCause: SuspectedCause;
  explanation: string[];
}
