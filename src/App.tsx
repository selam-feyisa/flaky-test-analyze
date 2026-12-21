import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { analyzeRuns } from "./analysis";
import { parseRunsCsv, serializeRunsCsv } from "./csv";
import { parseJUnitXml } from "./junit";
import { recommendationFor, topEnvironmentFor } from "./recommendations";
import { serializeAnalysisReport } from "./report";
import { sampleRuns } from "./sampleData";
import type { Classification, RunStatus, TestAnalysis, TestRun } from "./types";

type Filter = "All tests" | Classification;
type View = "Overview" | "Test cases" | "Run data" | "Reports";

const classifications: Classification[] = [
  "Stable",
  "Likely flaky",
  "Possible regression",
  "Likely defect",
  "Insufficient evidence",
];

export default function App() {
  const [runs, setRuns] = useState<TestRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedName, setSelectedName] = useState("Checkout submits order");
  const [filter, setFilter] = useState<Filter>("All tests");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("Overview");
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [draft, setDraft] = useState({
    testName: "",
    status: "failed" as RunStatus,
    failureMessage: "",
    environment: "",
    build: "",
    timestamp: new Date().toISOString().slice(0, 16),
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    fetch("/api/runs")
      .then(async (response) => {
        if (!response.ok) throw new Error("API request failed");
        return (await response.json()) as { runs: TestRun[]; initialized: boolean };
      })
      .then(async ({ runs: storedRuns, initialized }) => {
        if (!active) return;
        if (initialized) setRuns(storedRuns);
        else {
          const response = await fetch("/api/runs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ runs: sampleRuns }) });
          if (!response.ok) throw new Error("Could not save sample data");
          if (active) setRuns(sampleRuns);
        }
      })
      .catch(() => { if (active) setErrors(["Could not connect to the FlakeWatch API. Start the app with npm run dev."]); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  function commitRuns(nextRuns: TestRun[]) {
    setRuns(nextRuns);
    saveQueue.current = saveQueue.current
      .then(async () => {
        const response = await fetch("/api/runs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ runs: nextRuns }) });
        if (!response.ok) throw new Error("The server could not save your changes.");
      })
      .catch((error: unknown) => setErrors([error instanceof Error ? error.message : "Could not save changes."]));
  }

  const analyses = useMemo(() => analyzeRuns(runs), [runs]);
  const counts = useMemo(
    () => ({
      flaky: analyses.filter((test) => test.classification === "Likely flaky").length,
      regression: analyses.filter((test) => test.classification === "Possible regression").length,
      defect: analyses.filter((test) => test.classification === "Likely defect").length,
      stable: analyses.filter((test) => test.classification === "Stable").length,
      insufficient: analyses.filter((test) => test.classification === "Insufficient evidence").length,
      failedRuns: runs.filter((run) => run.status === "failed").length,
    }),
    [analyses, runs],
  );
  const visibleTests = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return analyses.filter(
      (test) =>
        (filter === "All tests" || test.classification === filter) &&
        (!needle || test.testName.toLowerCase().includes(needle)),
    );
  }, [analyses, filter, query]);
  const selected: TestAnalysis | undefined =
    visibleTests.find((test) => test.testName === selectedName) ?? visibleTests[0];
  const failureRate = runs.length ? Math.round((counts.failedRuns / runs.length) * 100) : 0;

  function showMessage(message: string) {
    setNotice(message);
    setErrors([]);
  }

  function resetSample() {
    commitRuns(sampleRuns);
    setSelectedName("Checkout submits order");
    setFilter("All tests");
    setQuery("");
    setErrors([]);
    showMessage("Sample dataset restored and saved to the server.");
  }

  function addRun(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const testName = draft.testName.trim();
    if (!testName) {
      setErrors(["Enter a test name before adding an observation."]);
      setNotice("");
      return;
    }
    const timestamp = draft.timestamp ? new Date(draft.timestamp).toISOString() : "";
    const run: TestRun = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      testName,
      status: draft.status,
      ...(draft.status === "failed" && draft.failureMessage.trim()
        ? { failureMessage: draft.failureMessage.trim() }
        : {}),
      ...(draft.environment.trim() ? { environment: draft.environment.trim() } : {}),
      ...(draft.build.trim() ? { build: draft.build.trim() } : {}),
      ...(timestamp ? { timestamp } : {}),
    };
    commitRuns([...runs, run]);
    setSelectedName(testName);
    setDraft((previous) => ({ ...previous, testName: "", failureMessage: "" }));
    showMessage("Observation added and analysis updated.");
  }

  function updateRun(id: string, field: keyof TestRun, value: string) {
    if (field === "testName" && !value.trim()) {
      setErrors(["A test name cannot be empty."]);
      setNotice("");
      return;
    }
    commitRuns(runs.map((run) => {
        if (run.id !== id) return run;
        if (field === "status") {
          if (value === "passed") {
            const { failureMessage: _failureMessage, ...passedRun } = run;
            return { ...passedRun, status: "passed" };
          }
          return { ...run, status: "failed" };
        }
        if (field === "timestamp") {
          return { ...run, timestamp: value ? new Date(value).toISOString() : undefined };
        }
        return { ...run, [field]: value || undefined };
      }));
    setNotice("Edit saved to the server.");
    setErrors([]);
  }

  function removeRun(id: string) {
    commitRuns(runs.filter((run) => run.id !== id));
    showMessage("Observation removed.");
  }

  function importRunsFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const content = String(reader.result ?? "");
        const importedRuns = file.name.toLowerCase().endsWith(".xml")
          ? parseJUnitXml(content)
          : (() => {
              const result = parseRunsCsv(content);
              if (result.errors.length) throw new Error(result.errors.join(" "));
              return result.runs;
            })();
        if (!importedRuns.length) {
          setErrors(["No usable observations were found."]);
          setNotice("");
          return;
        }
        commitRuns(importedRuns);
        setSelectedName(importedRuns[0].testName);
        setFilter("All tests");
        setQuery("");
        showMessage(`Imported ${importedRuns.length} observations from ${file.name}.`);
      } catch (error) {
        setErrors([error instanceof Error ? error.message : "The CSV could not be read."]);
        setNotice("");
      } finally {
        event.target.value = "";
      }
    };
    reader.onerror = () => {
      setErrors(["The selected file could not be read."]);
      setNotice("");
      event.target.value = "";
    };
    reader.readAsText(file);
  }

  function exportCsv() {
    const blob = new Blob([serializeRunsCsv(runs)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "flakewatch-test-runs.csv";
    link.click();
    URL.revokeObjectURL(url);
    showMessage(`Exported ${runs.length} observations as CSV.`);
  }

  function downloadReport() {
    const blob = new Blob([serializeAnalysisReport(analyses)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "flakewatch-analysis-report.csv";
    link.click();
    URL.revokeObjectURL(url);
    showMessage(`Downloaded an analysis report for ${analyses.length} test cases.`);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="FlakeWatch home">
          <span className="brand-mark"><BrandIcon /></span>
          <span>flake<span className="brand-light">watch</span></span>
        </a>
        <nav className="sidebar-nav" aria-label="Primary navigation">
          <button className={`sidebar-link ${view === "Overview" ? "active" : ""}`} title="Dashboard" onClick={() => setView("Overview")}><ChartIcon /><span>Dashboard</span></button>
          <button className={`sidebar-link ${view === "Test cases" ? "active" : ""}`} title="Test cases" onClick={() => setView("Test cases")}><TestsIcon /><span>Tests</span></button>
          <button className={`sidebar-link ${view === "Run data" ? "active" : ""}`} title="Run data" onClick={() => setView("Run data")}><RunsIcon /><span>Run data</span></button>
          <button className={`sidebar-link ${view === "Reports" ? "active" : ""}`} title="Reports" onClick={() => setView("Reports")}><DownloadIcon /><span>Reports</span></button>
        </nav>
        <div className="sidebar-profile">
          <span className="profile-avatar">FW</span>
          <div><strong>FlakeWatch</strong><small>Local workspace</small></div>
        </div>
      </header>

      <main className="page">
        <div className="page-heading">
          <div>
            <div className="eyebrow"><span className="eyebrow-line" /> TEST QUALITY / ANALYSIS</div>
            <h1>{view === "Overview" ? "Quality overview" : view}</h1>
            <p className="page-subtitle">Review repeated test results, spot patterns, and inspect the evidence.</p>
          </div>
          <div className="header-actions">
            <button className="button button-outline" onClick={exportCsv}><DownloadIcon /> Export runs</button>
            <button className="button button-outline" onClick={downloadReport}><DownloadIcon /> Download report</button>
            <button className="button button-primary" onClick={() => fileInput.current?.click()}><UploadIcon /> Import runs</button>
            <input ref={fileInput} className="visually-hidden" type="file" accept=".csv,.xml,text/csv,application/xml,text/xml" onChange={importRunsFile} aria-label="Import test runs CSV or JUnit XML" />
          </div>
        </div>

        <nav className="view-nav" aria-label="Workspace sections">
          {(["Overview", "Test cases", "Run data", "Reports"] as View[]).map((item) => (
            <button key={item} className={view === item ? "view-nav-active" : ""} onClick={() => setView(item)} aria-current={view === item ? "page" : undefined}>
              {item}{item === "Test cases" && <span>{analyses.length}</span>}{item === "Run data" && <span>{runs.length}</span>}
            </button>
          ))}
        </nav>

        {loading && <div className="feedback" role="status"><p>Loading saved observations…</p></div>}
        {(notice || errors.length > 0) && (
          <div className={`feedback ${errors.length ? "feedback-error" : "feedback-success"}`} role={errors.length ? "alert" : "status"}>
            <span className="feedback-icon">{errors.length ? "!" : "✓"}</span>
            <div>
              {notice && <p>{notice}</p>}
              {errors.map((error) => <p key={error}>{error}</p>)}
            </div>
            <button className="feedback-close" aria-label="Dismiss message" onClick={() => { setNotice(""); setErrors([]); }}>×</button>
          </div>
        )}

        {view === "Overview" && <section className="advisory" aria-label="Important analysis note">
          <span className="advisory-icon"><InfoIcon /></span>
          <p><strong>Heuristic analysis, not a verdict.</strong> Results are based on these observations and are signals to investigate, not proof of root cause.</p>
        </section>}

        {view === "Overview" && <>
        <section className="stat-grid dataset-grid" aria-label="Dataset summary">
          <StatCard label="Observations" value={runs.length} helper="Across all test cases" icon={<RunsIcon />} tone="blue" />
          <StatCard label="Test cases" value={analyses.length} helper={`${counts.failedRuns} failing observations`} icon={<TestsIcon />} tone="purple" />
        </section>
        <section className="stat-grid status-grid" aria-label="Test classification totals">
          <StatCard label="Likely flaky" value={counts.flaky} helper="Mixed pass / fail outcomes" icon={<FlakeIcon />} tone="orange" />
          <StatCard label="Possible regression" value={counts.regression} helper="One pass-to-fail change" icon={<ChartIcon />} tone="blue" />
          <StatCard label="Likely defects" value={counts.defect} helper="Repeated failure signature" icon={<BugIcon />} tone="red" />
          <StatCard label="Stable" value={counts.stable} helper="3+ observations, no failures" icon={<CheckIcon />} tone="green" />
          <StatCard label="Needs more data" value={counts.insufficient} helper="Too few runs or unclear pattern" icon={<InfoIcon />} tone="purple" />
        </section>

        <div className="overview-health panel">
          <div className="summary-title">
            <span className="summary-icon"><ChartIcon /></span>
            <div><h3>Run outcomes</h3><p>{runs.length} recorded observations across {analyses.length} test cases</p></div>
            <span className="summary-rate">{failureRate}% <small>failed</small></span>
          </div>
          <div className="health-track" aria-label={`${failureRate}% of recorded runs failed`}><span className="health-failed" style={{ width: `${failureRate}%` }} /><span className="health-passed" style={{ width: `${100 - failureRate}%` }} /></div>
          <div className="health-legend"><span><i className="legend-failed" />Failed <b>{counts.failedRuns}</b></span><span><i className="legend-passed" />Passed <b>{runs.length - counts.failedRuns}</b></span></div>
          <button className="button button-primary" onClick={() => setView("Test cases")}>Review test cases <ChevronIcon /></button>
        </div>
        </>}

        {view === "Test cases" && <section className="analysis-layout">
          <div className="panel test-panel">
            <div className="panel-heading">
              <div>
                <h2>Test cases <span className="count-bubble">{analyses.length}</span></h2>
                <p>Search and select a test to explore its evidence.</p>
              </div>
              <span className="quiet-hint">Select a test to inspect its evidence</span>
            </div>
            <div className="list-tools">
              <label className="search-box">
                <SearchIcon />
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search test cases…" aria-label="Search test cases" />
                {query && <button aria-label="Clear search" onClick={() => setQuery("")}>×</button>}
              </label>
              <label className="filter-select">
                <span className="visually-hidden">Filter by classification</span>
                <select value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
                  <option>All tests</option>
                  {classifications.map((classification) => <option key={classification}>{classification}</option>)}
                </select>
                <ChevronIcon />
              </label>
            </div>
            <div className="test-list" role="list">
              {visibleTests.map((test) => (
                <TestListItem key={test.testName} test={test} selected={selected?.testName === test.testName} onClick={() => setSelectedName(test.testName)} />
              ))}
              {visibleTests.length === 0 && (
                <div className="empty-state">
                  <span className="empty-icon"><SearchIcon /></span>
                  <strong>No matching tests</strong>
                  <span>Try a different search or classification filter.</span>
                  <button className="text-button" onClick={() => { setQuery(""); setFilter("All tests"); }}>Clear filters</button>
                </div>
              )}
            </div>
            <div className="panel-footer">
              <span><span className="mini-dot dot-flaky" /> {counts.flaky} likely flaky</span>
              <span><span className="mini-dot dot-defect" /> {counts.regression} possible regression</span>
              <span><span className="mini-dot dot-defect" /> {counts.defect} likely defect</span>
              <span><span className="mini-dot dot-stable" /> {counts.stable} stable</span>
              <span><span className="mini-dot dot-muted" /> {counts.insufficient} insufficient</span>
            </div>
          </div>

          <div className="right-column">
            <div className="panel detail-panel">
              {selected ? <TestDetail test={selected} /> : <NoSelection />}
            </div>
          </div>
        </section>}

        {view === "Run data" && (
          <section className="panel editor-panel" aria-label="Edit test run data">
            <div className="panel-heading editor-heading">
              <div>
                <div className="eyebrow"><span className="eyebrow-line" /> LOCAL DATA</div>
                <h2>Edit observations</h2>
                <p>Import, add, edit, or remove observations. Changes are saved by the local API.</p>
              </div>
              <div className="editor-actions">
                <button className="button button-small button-outline" onClick={resetSample}><ResetIcon /> Reset sample data</button>
              </div>
            </div>
            <form className="add-run-form" onSubmit={addRun}>
              <label>Test name<input value={draft.testName} onChange={(event) => setDraft({ ...draft, testName: event.target.value })} placeholder="e.g. Search handles empty query" /></label>
              <label>Outcome<select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as RunStatus })}><option value="passed">Passed</option><option value="failed">Failed</option></select></label>
              {draft.status === "failed" && <label>Failure message <span className="optional">optional, first line used for grouping</span><input value={draft.failureMessage} onChange={(event) => setDraft({ ...draft, failureMessage: event.target.value })} placeholder="e.g. AssertionError: expected 200, received 500" /></label>}
              <label>Environment <span className="optional">optional</span><input value={draft.environment} onChange={(event) => setDraft({ ...draft, environment: event.target.value })} placeholder="e.g. Ubuntu 22.04" /></label>
              <label>Build <span className="optional">optional</span><input value={draft.build} onChange={(event) => setDraft({ ...draft, build: event.target.value })} placeholder="e.g. build-191" /></label>
              <button type="submit" className="button button-primary add-button"><span>+</span> Add observation</button>
            </form>
            <div className="editor-list-header">
              <div><strong>{runs.length} observations</strong><span>Edit individual runs or remove them.</span></div>
              <span className="editor-list-note">Card view</span>
            </div>
            <div className="editor-list">
              {runs.map((run) => <EditableRunRow key={run.id} run={run} onUpdate={updateRun} onRemove={removeRun} />)}
              {runs.length === 0 && <div className="no-rows">No observations yet. Add one above or import a CSV.</div>}
            </div>
            <div className="editor-footnote">CSV columns: <code>testName</code>, <code>status</code>, <code>failureMessage</code>, <code>environment</code>, <code>build</code>, <code>timestamp</code>. Only testName and status are required; failureMessage helps identify repeatable defects.</div>
          </section>
        )}

        {view === "Reports" && <section className="panel reports-panel">
          <div className="panel-heading">
            <div><div className="eyebrow"><span className="eyebrow-line" /> EXPORTS</div><h2>Analysis reports</h2><p>Download a shareable CSV summary of the observations currently saved in FlakeWatch.</p></div>
          </div>
          <div className="report-summary-grid">
            <StatCard label="Test cases" value={analyses.length} helper="Included in this report" icon={<TestsIcon />} tone="blue" />
            <StatCard label="Observations" value={runs.length} helper="Saved run results" icon={<RunsIcon />} tone="purple" />
            <StatCard label="Likely flaky" value={counts.flaky} helper="Flagged for review" icon={<FlakeIcon />} tone="orange" />
          </div>
          <div className="report-download-row"><div><strong>FlakeWatch analysis report</strong><span>CSV includes classification, counts, failure rate, patterns, and recommendations.</span></div><button className="button button-primary" onClick={downloadReport}><DownloadIcon /> Download report</button></div>
        </section>}

        <footer className="page-footer">
          <div><span className="footer-mark"><BrandIcon /></span><span>FlakeWatch <b>·</b> a test quality learning tool</span></div>
          <button onClick={resetSample}><ResetIcon /> Reset to sample data</button>
          <span className="footer-disclaimer">Stored in the local project database file. Analysis is advisory.</span>
        </footer>
      </main>
    </div>
  );
}

function StatCard({ label, value, helper, icon, tone }: { label: string; value: number; helper: string; icon: React.ReactNode; tone: string }) {
  return <article className={`stat-card stat-${tone}`}><span className={`stat-icon ${tone}`}>{icon}</span><div className="stat-copy"><span className="stat-label">{label}</span><strong>{value}</strong><span className="stat-helper">{helper}</span></div><span className="stat-accent" /></article>;
}

function TestListItem({ test, selected, onClick }: { test: TestAnalysis; selected: boolean; onClick: () => void }) {
  return (
    <button className={`test-item ${selected ? "test-item-selected" : ""}`} onClick={onClick} role="listitem" aria-current={selected ? "true" : undefined}>
      <span className={`test-status-icon ${statusTone(test.classification)}`}><ClassificationIcon classification={test.classification} /></span>
      <span className="test-item-main">
        <span className="test-name">{test.testName}</span>
        <span className="test-meta">{test.totalRuns} runs <span>·</span> {test.failures} failed</span>
      </span>
      <span className="test-item-trailing">
        <span className={`classification-pill ${statusTone(test.classification)}`}>{test.classification.replace("Likely ", "")}</span>
        <span className="failure-rate">{Math.round(test.failureRate * 100)}%<small>fail</small></span>
      </span>
    </button>
  );
}

function TestDetail({ test }: { test: TestAnalysis }) {
  const statusColor = statusTone(test.classification);
  const environmentPattern = topEnvironmentFor(test);
  return (
    <div className="detail-content">
      <div className="detail-topline">
        <span className={`classification-pill large ${statusColor}`}><ClassificationIcon classification={test.classification} /> {test.classification}</span>
              {test.failures > 0 && <span className={`evidence-label evidence-${test.evidenceStrength.toLowerCase()}`}><span /> Sample size: {test.evidenceStrength} ({test.totalRuns} observations)</span>}
      </div>
      <h2 className="detail-test-name">{test.testName}</h2>
      <p className="detail-caption">Analysis of repeated outcomes</p>

      <div className="metric-row">
        <div><span>Runs observed</span><strong>{test.totalRuns}</strong></div>
        <div><span>Failure rate</span><strong>{Math.round(test.failureRate * 100)}<small>%</small></strong></div>
        <div><span>Outcome changes</span><strong>{test.outcomeChanges}</strong></div>
        <div><span>Fail streak</span><strong>{test.consecutiveFailures}</strong></div>
      </div>

      <div className="evidence-section">
        <h3><span className="evidence-check"><CheckIcon /></span> Why this classification?</h3>
        <ul className="evidence-list">{test.explanation.map((item) => <li key={item}>{item}</li>)}</ul>
        <div className="rule-note"><InfoIcon /><span>Rule: 3+ observations with no failures → stable; 5+ timestamped observations with exactly one pass-to-fail change and a final failure streak of at least two → possible regression; other mixed outcomes in 3+ observations → likely flaky; 3+ failures with a repeated log signature → likely defect. Fewer than 3 runs or all failures without a repeated signature need more data.</span></div>
      </div>

      <section className="next-steps" aria-label="What to do next">
        <h3>What to do next</h3>
        <p>{recommendationFor(test)}</p>
        {test.failures > 0 && <p className="environment-hint"><InfoIcon /> Suspected cause: <strong>{test.suspectedCause.category}</strong>. {test.suspectedCause.evidence}</p>}
        <p className="environment-hint"><InfoIcon /> Environment pattern: {environmentPattern}{environmentPattern !== "No clear environment pattern" ? ". Check for environment-specific configuration or dependencies." : ""}</p>
      </section>

      {test.failures > 0 && (
        <div className="failure-pattern-section">
          <div className="section-title-row">
            <h3>Failure log patterns</h3>
            <span>{test.failurePatterns.length} signature{test.failurePatterns.length === 1 ? "" : "s"}</span>
          </div>
          {test.failurePatterns.length > 0 ? (
            <ul className="failure-pattern-list">
              {test.failurePatterns.map((pattern) => (
                <li key={pattern.signature}>
                  <code>{pattern.message}</code>
                  <span>{pattern.occurrences} of {test.failures} failures</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="no-log-message">No failure messages provided. Add a <code>failureMessage</code> to help distinguish recurring defects from environment or test issues.</p>
          )}
          <p className="pattern-footnote">Patterns are grouped by the first non-empty log line, ignoring letter case and extra spaces.</p>
        </div>
      )}

      <div className="history-section">
        <div className="section-title-row"><h3>Run history</h3><span>{test.totalRuns} observations</span></div>
        <div className="history-list">
          {test.runs.slice(-7).reverse().map((run) => (
            <div className="history-item" key={run.id}>
              <span className={`history-status ${run.status}`}><span /></span>
              <div className="history-main"><strong>{run.status === "passed" ? "Passed" : "Failed"}</strong><span>{run.environment || "Environment not provided"}{run.build ? ` · ${run.build}` : ""}</span></div>
              <time>{formatDate(run.timestamp)}</time>
            </div>
          ))}
          {test.totalRuns > 7 && <div className="history-more">Showing the 7 most recent observations</div>}
        </div>
      </div>

      {(test.environments.length > 0 || test.builds.length > 0) && (
        <div className="distribution-section">
          {test.environments.length > 0 && <Distribution title="Environment" entries={test.environments} />}
          {test.builds.length > 0 && <Distribution title="Build distribution" entries={test.builds.slice(0, 4)} />}
        </div>
      )}
    </div>
  );
}

function Distribution({ title, entries }: { title: string; entries: TestAnalysis["environments"] }) {
  return <div className="distribution"><h4>{title}</h4>{entries.map((entry) => <div className="distribution-row" key={entry.label}><span title={entry.label}>{entry.label}</span><div className="distribution-bar"><i style={{ width: `${(entry.failed / Math.max(1, entry.passed + entry.failed)) * 100}%` }} /></div><b>{entry.failed} fail</b></div>)}</div>;
}

function EditableRunRow({ run, onUpdate, onRemove }: { run: TestRun; onUpdate: (id: string, field: keyof TestRun, value: string) => void; onRemove: (id: string) => void }) {
  const dateValue = toDateTimeLocal(run.timestamp);
  return (
    <article className={`run-card ${run.status}`}>
      <div className="run-card-main">
        <label>
          <span>Test case</span>
          <input aria-label="Test name" value={run.testName} onChange={(event) => onUpdate(run.id, "testName", event.target.value)} />
        </label>
        <label className="run-status-field">
          <span>Outcome</span>
          <select aria-label="Outcome" className={`outcome-select ${run.status}`} value={run.status} onChange={(event) => onUpdate(run.id, "status", event.target.value)}>
            <option value="passed">Passed</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <button className="remove-row" aria-label={`Remove ${run.testName} observation`} onClick={() => onRemove(run.id)}>×</button>
      </div>
      <div className="run-card-details">
        <label><span>Failure message</span><input aria-label={`Failure message for ${run.testName}`} value={run.failureMessage ?? ""} placeholder="No failure message" onChange={(event) => onUpdate(run.id, "failureMessage", event.target.value)} /></label>
        <label><span>Environment</span><input aria-label="Environment" value={run.environment ?? ""} placeholder="Not provided" onChange={(event) => onUpdate(run.id, "environment", event.target.value)} /></label>
        <label><span>Build</span><input aria-label="Build" value={run.build ?? ""} placeholder="Not provided" onChange={(event) => onUpdate(run.id, "build", event.target.value)} /></label>
        <label><span>Timestamp</span><input aria-label="Timestamp" type="datetime-local" value={dateValue} onChange={(event) => onUpdate(run.id, "timestamp", event.target.value)} /></label>
      </div>
    </article>
  );
}

function toDateTimeLocal(value?: string) {
  if (!value) return "";
  const localTimestamp = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  if (localTimestamp && !hasExplicitZone) return `${localTimestamp[1]}T${localTimestamp[2]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function NoSelection() {
  return <div className="empty-detail"><span className="empty-icon"><TestsIcon /></span><h2>Select a test case</h2><p>Choose a test from the list to see its run history and classification evidence.</p></div>;
}

function formatDate(value?: string) {
  if (!value) return "Date not provided";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function statusTone(classification: Classification) {
  if (classification === "Stable") return "tone-stable";
  if (classification === "Likely flaky") return "tone-flaky";
  if (classification === "Possible regression") return "tone-defect";
  if (classification === "Likely defect") return "tone-defect";
  return "tone-insufficient";
}

function ClassificationIcon({ classification }: { classification: Classification }) {
  if (classification === "Stable") return <CheckIcon />;
  if (classification === "Likely flaky") return <FlakeIcon />;
  if (classification === "Likely defect" || classification === "Possible regression") return <BugIcon />;
  return <InfoIcon />;
}

function BrandIcon() { return <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3 28 9.5v13L16 29 4 22.5v-13L16 3Z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round"/><path d="m11 16 3.2 3.2L21.5 12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function RunsIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M4 12h16M4 19h16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><circle cx="8" cy="5" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="10" cy="19" r="2" fill="currentColor"/></svg>; }
function TestsIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="m8 9 1.5 1.5L12 8m1 2h3m-8 5 1.5 1.5L12 14m1 2h3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function FlakeIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v20M4.6 6.2l14.8 11.6M19.4 6.2 4.6 17.8M12 2l-2 2m2-2 2 2M12 22l-2-2m2 2 2-2M4.6 6.2l2.8.2m-2.8-.2.5 2.8m14.3-2.8-2.8.2m2.8-.2-.5 2.8M4.6 17.8l.5-2.8m-.5 2.8 2.8-.2m11.5.2-2.8-.2m2.8.2-.5-2.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function BugIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8h8v8a4 4 0 0 1-8 0V8Zm0 3H4m16 0h-4M7 5 5 3m12 2 2-2M7 15H4m16 0h-3M12 4v4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/><path d="M9 4a3 3 0 0 1 6 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>; }
function InfoIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.6"/><path d="M10 9v5m0-8h.01" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>; }
function DownloadIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m0 0 3.5-3.5M10 12 6.5 8.5M4 14v3h12v-3" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function UploadIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 13V4m0 0L6.5 7.5M10 4l3.5 3.5M4 13v4h12v-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function SearchIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.7" cy="8.7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.7"/><path d="m13 13 4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/></svg>; }
function ChevronIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function ResetIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 8a6.5 6.5 0 1 1-.2 4M4 4v4h4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function CheckIcon() { return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
function ChartIcon() { return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 16V4m0 12h14M6 13l3-4 3 2 4-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>; }
