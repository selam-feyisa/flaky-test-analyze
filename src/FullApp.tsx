import { Component, createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useTransform } from "framer-motion";
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useOutletContext, useParams } from "react-router-dom";
import { api, jsonBody, type Project, type User } from "./api";
import { parseRunsCsv, serializeRunsCsv } from "./csv";
import { parseJUnitXml } from "./junit";
import type { Classification, TestAnalysis, TestRun } from "./types";
import "./full-app.css";

type Toast = { id: number; message: string; tone: "success" | "error" };
type SessionContextValue = { user: User | null; setUser: (user: User | null) => void; loading: boolean };
const SessionContext = createContext<SessionContextValue | null>(null);
const ToastContext = createContext<(message: string, tone?: Toast["tone"]) => void>(() => undefined);
const projectColors: Record<Classification, string> = {
  "Likely flaky": "#f59e0b", "Likely defect": "#ef4444", "Possible regression": "#3b82f6", Stable: "#22c55e", "Insufficient evidence": "#94a3b8",
};
const ClassificationChart = lazy(() => import("./ChartPanels").then((module) => ({ default: module.ClassificationChart })));
const FailureTrendChart = lazy(() => import("./ChartPanels").then((module) => ({ default: module.FailureTrendChart })));
const labels = Object.keys(projectColors) as Classification[];
const projectPath = (id: string, path = "dashboard") => `/projects/${id}/${path}`;

function useSession() { const value = useContext(SessionContext); if (!value) throw new Error("Session context is unavailable"); return value; }
function useToast() { return useContext(ToastContext); }
function useProject() { return useOutletContext<Project>(); }

function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const reduce = useReducedMotion();
  const push = (message: string, tone: Toast["tone"] = "success") => {
    const id = Date.now() + Math.random();
    setToasts((items) => [...items, { id, message, tone }]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 3600);
  };
  return <ToastContext.Provider value={push}>{children}<div className="toast-stack" aria-live="polite">{toasts.map((toast) => <motion.div key={toast.id} className={`toast toast-${toast.tone}`} initial={{ opacity: 0, x: reduce ? 0 : 18 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: reduce ? 0 : 18 }} transition={{ duration: .2 }}>{toast.tone === "success" ? "✓" : "!"} {toast.message}</motion.div>)}</div></ToastContext.Provider>;
}

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <main className="center-card"><h1>Something went wrong</h1><p>Try reloading this page. Your saved project data remains on the server.</p><button className="primary-button" onClick={() => window.location.reload()}>Reload page</button></main> : this.props.children; }
}

function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((current) => current + 1);
  useEffect(() => {
    let active = true;
    if (!path) { setLoading(false); return; }
    setLoading(true); setError("");
    api<T>(path).then((value) => { if (active) setData(value); }).catch((failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : "Could not load this page."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path, version]);
  return { data, loading, error, refresh };
}

export default function FullApp() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState(() => localStorage.getItem("flakewatch-theme") || "dark");
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("flakewatch-theme", theme); }, [theme]);
  useEffect(() => {
    api<{ user: User }>("/auth/me").then((result) => setUser(result.user)).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);
  return <SessionContext.Provider value={{ user, setUser, loading }}><ToastProvider><ErrorBoundary><Routes>
    <Route path="/login" element={<AuthPage mode="login" />} />
    <Route path="/register" element={<AuthPage mode="register" />} />
    <Route element={<ProtectedLayout />}>
      <Route path="/" element={<Navigate to="/projects" replace />} />
      <Route path="/projects" element={<ProjectsPage />} />
      <Route path="/projects/:projectId" element={<ProjectLayout theme={theme} setTheme={setTheme} />}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="tests" element={<TestsPage />} />
        <Route path="tests/:testName" element={<TestDetailPage />} />
        <Route path="runs" element={<RunDataPage />} />
        <Route path="import" element={<ImportPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="rules" element={<RulesPage />} />
      </Route>
    </Route>
    <Route path="*" element={<NotFoundPage />} />
  </Routes></ErrorBoundary></ToastProvider></SessionContext.Provider>;
}

function ProtectedLayout() {
  const { user, loading } = useSession();
  const location = useLocation();
  if (loading) return <PageSkeleton />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Outlet />;
}

function AuthPage({ mode }: { mode: "login" | "register" }) {
  const reduce = useReducedMotion();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { setUser } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const registering = mode === "register";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try {
      const result = await api<{ user: User }>(`/auth/${mode}`, { method: "POST", body: JSON.stringify({ email: form.get("email"), password: form.get("password"), ...(registering ? { displayName: form.get("displayName") } : {}) }) });
      setUser(result.user); navigate((location.state as { from?: string } | null)?.from || "/projects", { replace: true });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not sign in."); } finally { setBusy(false); }
  }
  return <main className="auth-screen"><motion.section className="auth-card" initial={{ opacity: 0, y: reduce ? 0 : 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .25, ease: "easeOut" }}>
    <Link className="brand" to="/">◈ <span>FlakeWatch</span></Link><p className="eyebrow">TEST QUALITY WORKSPACE</p><h1>{registering ? "Create your account" : "Welcome back"}</h1><p className="muted">{registering ? "Start a workspace for your test runs." : "Sign in to continue to your projects."}</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <form className="stack-form" onSubmit={submit}>
      {registering && <label>Display name<input name="displayName" required maxLength={80} autoComplete="name" /></label>}
      <label>Email<input name="email" type="email" required maxLength={254} autoComplete="email" /></label>
      <label>Password<input name="password" type="password" required minLength={registering ? 10 : 1} maxLength={128} autoComplete={registering ? "new-password" : "current-password"} />{registering && <small>Use at least 10 characters.</small>}</label>
      <button className="primary-button" disabled={busy}>{busy ? "Please wait…" : registering ? "Create account" : "Sign in"}</button>
    </form>
    <p className="auth-switch">{registering ? "Already registered?" : "New to FlakeWatch?"} <Link to={registering ? "/login" : "/register"}>{registering ? "Sign in" : "Create an account"}</Link></p>
  </motion.section></main>;
}

function ProjectsPage() {
  const reduce = useReducedMotion();
  const { data, loading, error, refresh } = useLoad<{ projects: Project[] }>("/projects");
  const [name, setName] = useState("");
  const [remove, setRemove] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true);
    try { const result = await api<{ project: Project }>("/projects", { ...jsonBody({ name }), method: "POST" }); toast("Project created."); navigate(projectPath(result.project.id)); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not create the project.", "error"); } finally { setBusy(false); }
  }
  async function deleteProject() {
    if (!remove) return; setBusy(true);
    try { await api(`/projects/${remove.id}`, { method: "DELETE" }); toast("Project deleted."); setRemove(null); refresh(); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not delete the project.", "error"); } finally { setBusy(false); }
  }
  return <main className="projects-screen"><header className="projects-header"><Link className="brand" to="/projects">◈ <span>FlakeWatch</span></Link><UserMenu /></header><div className="projects-content"><p className="eyebrow">YOUR WORKSPACES</p><h1>Projects</h1><p className="muted">Each project has its own test observations and analysis settings.</p>
    <form className="create-project" onSubmit={create}><label className="sr-only" htmlFor="project-name">New project name</label><input id="project-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Create a project…" maxLength={100} required /><button className="primary-button" disabled={busy}>Create project</button></form>
    {loading ? <SkeletonGrid /> : error ? <EmptyState title="Projects could not load" detail={error} /> : data?.projects.length ? <div className="project-grid">{data.projects.map((project) => <motion.article layout key={project.id} className="project-card" whileHover={{ y: reduce ? 0 : -3 }}><Link to={projectPath(project.id)}><span className="project-glyph">▦</span><h2>{project.name}</h2><p>Updated {new Date(project.updated_at).toLocaleDateString()}</p><span className="project-card-footer">Open workspace →</span></Link><button className="icon-button project-delete" aria-label={`Delete ${project.name}`} onClick={() => setRemove(project)}>⋯</button></motion.article>)}</div> : <EmptyState title="Create your first project" detail="A project keeps test runs, reports, settings, and team access together." />}
    {remove && <div className="modal-backdrop" role="presentation"><section className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-title"><h2 id="delete-title">Delete “{remove.name}”?</h2><p>This permanently removes its observations, members, tokens, and activity history.</p><div className="modal-actions"><button className="quiet-button" onClick={() => setRemove(null)}>Cancel</button><button className="danger-button" onClick={deleteProject} disabled={busy}>Delete project</button></div></section></div>}
  </div></main>;
}

function ProjectLayout({ theme, setTheme }: { theme: string; setTheme: (value: string) => void }) {
  const { projectId = "" } = useParams();
  const { data, loading, error } = useLoad<{ project: Project }>(`/projects/${projectId}`);
  const [collapsed, setCollapsed] = useState(false);
  const { user, setUser } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const routes = [
    ["runs", "Run data", "▤"],
    ["dashboard", "Overview", "◫"], ["tests", "Tests", "☷"], ["import", "Import", "⇧"], ["reports", "Reports", "▤"],
    ["settings", "Settings", "⚙"], ["activity", "Activity", "◷"], ["rules", "Rules", "ⓘ"],
  ];
  async function logout() { await api("/auth/logout", { method: "POST" }).catch(() => undefined); setUser(null); navigate("/login", { replace: true }); }
  if (loading) return <PageSkeleton />;
  if (error || !data) return <main className="center-card"><h1>Project unavailable</h1><p>{error || "This project could not be found."}</p><Link to="/projects">Back to projects</Link></main>;
  return <div className={`workspace ${collapsed ? "sidebar-collapsed" : ""}`}>
    <motion.aside className="workspace-sidebar" animate={{ width: collapsed ? 76 : 236 }} transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 28 }} aria-label="Project navigation">
      <Link className="brand sidebar-brand" to="/projects"><span className="brand-mark">◈</span>{!collapsed && <span>FlakeWatch</span>}</Link>
      <button className="collapse-button" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>{collapsed ? "›" : "‹"}</button>
      <div className="sidebar-project-label">{collapsed ? "PROJECT" : "PROJECT MENU"}</div>
      <nav className="workspace-nav" aria-label="Project pages">{routes.map(([path, title, icon]) => <NavLink key={path} to={projectPath(projectId, path)} title={collapsed ? title : undefined} className={({ isActive }) => `workspace-link ${isActive ? "selected" : ""}`}><span className="nav-icon" aria-hidden="true">{icon}</span>{!collapsed && <span>{title}</span>}{location.pathname.endsWith(`/${path}`) && <motion.i layoutId="active-underline" className="active-underline" />}</NavLink>)}</nav>
      {!collapsed && <div className="sidebar-note"><span className="signal-dot" /> Heuristic analysis <small>Advisory signals, not proof</small></div>}
      <button className="sidebar-user" onClick={logout} title={`Sign out ${user?.email}`}><span className="user-avatar">{user?.display_name.slice(0, 1).toUpperCase()}</span>{!collapsed && <span><strong>{user?.display_name}</strong><small>Sign out</small></span>}</button>
    </motion.aside>
    <div className="workspace-main">
      <header className="workspace-topbar"><div className="breadcrumbs"><span>Workspace</span><b>/</b><strong>{data.project.name}</strong></div><div className="topbar-controls"><label className="project-switch"><span className="sr-only">Switch project</span><ProjectSwitcher selected={projectId} /></label><button className="theme-button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>{theme === "dark" ? "☀" : "☾"}</button><button className="top-user" onClick={logout} aria-label={`Sign out ${user?.email}`}>{user?.display_name.slice(0, 1).toUpperCase()}</button></div></header>
      <AnimatePresence mode="wait" initial={false}><motion.main key={location.pathname} className="workspace-content" initial={{ opacity: 0, y: reduce ? 0 : 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: reduce ? 0 : -5 }} transition={{ duration: reduce ? .12 : .25, ease: "easeOut" }}><Outlet context={data.project} /></motion.main></AnimatePresence>
    </div>
  </div>;
}

function ProjectSwitcher({ selected }: { selected: string }) {
  const { data } = useLoad<{ projects: Project[] }>("/projects");
  const navigate = useNavigate();
  return <select value={selected} onChange={(event) => navigate(projectPath(event.target.value))} aria-label="Switch project">{(data?.projects || []).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>;
}

function UserMenu() {
  const { user, setUser } = useSession();
  const navigate = useNavigate();
  async function logout() { await api("/auth/logout", { method: "POST" }).catch(() => undefined); setUser(null); navigate("/login"); }
  return <button className="user-menu" onClick={logout} title="Sign out">{user?.display_name} · Sign out</button>;
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: ReactNode; description?: string; action?: ReactNode }) {
  return <div className="content-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1>{description && <p className="muted">{description}</p>}</div>{action}</div>;
}

function Count({ value }: { value: number }) {
  const reduce = useReducedMotion();
  const count = useMotionValue(reduce ? value : 0);
  const rounded = useTransform(count, (latest) => Math.round(latest).toLocaleString());
  useEffect(() => { const control = animate(count, value, { duration: reduce ? 0 : .32, ease: "easeOut" }); return () => control.stop(); }, [count, value, reduce]);
  return <motion.span>{rounded}</motion.span>;
}

function DashboardPage() {
  const project = useProject();
  const reduce = useReducedMotion();
  const { data, loading, error } = useLoad<{ summary: { totalRuns: number; failedRuns: number; testCases: number; labels: Record<Classification, number> }; topFlaky: TestAnalysis[] }>(`/projects/${project.id}/dashboard`);
  const { data: trends } = useLoad<{ builds: Array<{ label: string; failureRate: number }>; days: Array<{ label: string; failureRate: number }> }>(`/projects/${project.id}/trends`);
  if (loading) return <><PageHeading eyebrow="PROJECT OVERVIEW" title={project.name} /><SkeletonGrid /><SkeletonGrid /></>;
  if (error || !data) return <EmptyState title="Dashboard couldn’t load" detail={error || "Try again in a moment."} />;
  const summary = data.summary;
  const metrics = [
    ["Total runs", summary.totalRuns, "Recorded observations", "blue"],
    ["Test cases", summary.testCases, "Unique test names", "violet"],
    ["Failed runs", summary.failedRuns, summary.totalRuns ? `${Math.round(summary.failedRuns / summary.totalRuns * 100)}% of runs` : "No observations yet", "red"],
    ["Likely flaky", summary.labels["Likely flaky"], "Investigate intermittent results", "orange"],
  ] as const;
  return <>
    <PageHeading eyebrow="PROJECT OVERVIEW" title="Quality overview" description="Review test outcomes, patterns, and the evidence behind each signal." />
    <aside className="advisory-banner"><b>Heuristic analysis, not a verdict.</b> Labels are advisory signals based on the available observations, not proof of root cause.</aside>
    <motion.section className="metric-grid" initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: .04 } } }} aria-label="Key metrics">{metrics.map(([title, value, detail, color]) => <motion.article key={title} className={`metric-card metric-${color}`} variants={{ hidden: { opacity: 0, y: reduce ? 0 : 8 }, show: { opacity: 1, y: 0 } }} transition={{ duration: .22 }} whileHover={{ y: reduce ? 0 : -3 }}><span className="metric-label">{title}</span><strong><Count value={value} /></strong><small>{detail}</small></motion.article>)}</motion.section>
    <section className="chart-grid"><article className="panel chart-panel"><div className="panel-title"><div><h2>Classification mix</h2><p>Test cases by current heuristic label</p></div></div>{summary.testCases ? <Suspense fallback={<SkeletonLine />}><ClassificationChart counts={summary.labels} /></Suspense> : <EmptyState title="No classifications yet" detail="Import runs to see label counts." />}</article>
      <article className="panel chart-panel"><div className="panel-title"><div><h2>Failure rate by build</h2><p>Share of failed observations within each build</p></div></div>{trends?.builds.length ? <Suspense fallback={<SkeletonLine />}><FailureTrendChart builds={trends.builds} /></Suspense> : <EmptyState title="No build trend yet" detail="Include a build value when importing observations." />}</article></section>
    <section className="panel top-flaky"><div className="panel-title"><div><h2>Top flakiest tests</h2><p>Likely flaky tests ordered by observed failure rate. Heuristic ranking only.</p></div><Link to={projectPath(project.id, "tests?label=Likely%20flaky")} className="text-link">View tests →</Link></div>{data.topFlaky.length ? data.topFlaky.map((test, index) => <motion.div key={test.testName} className="flaky-row" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: index * .04 }}><Link to={projectPath(project.id, `tests/${encodeURIComponent(test.testName)}`)}><span className="rank">{index + 1}</span><strong>{test.testName}</strong><small>{test.totalRuns} runs · {test.failures} failed</small><b>{Math.round(test.failureRate * 100)}%</b></Link></motion.div>) : <EmptyState title="No likely flaky tests" detail="The current observations do not meet the flaky rule." />}</section>
  </>;
}

function TestsPage() {
  const reduce = useReducedMotion();
  const project = useProject();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const [search, setSearch] = useState(params.get("search") || "");
  const [label, setLabel] = useState(params.get("label") || "");
  const [environment, setEnvironment] = useState("");
  const [sort, setSort] = useState<"testName" | "failureRate" | "totalRuns">("failureRate");
  const [descending, setDescending] = useState(true);
  const [page, setPage] = useState(1);
  const path = `/projects/${project.id}/tests?page=${page}&pageSize=20&search=${encodeURIComponent(search)}${label ? `&label=${encodeURIComponent(label)}` : ""}${environment ? `&environment=${encodeURIComponent(environment)}` : ""}`;
  const { data, loading, error } = useLoad<{ tests: TestAnalysis[]; page: number; total: number; totalPages: number }>(path);
  const tests = useMemo(() => [...(data?.tests || [])].sort((a, b) => {
    const result = sort === "testName" ? a.testName.localeCompare(b.testName) : a[sort] - b[sort];
    return descending ? -result : result;
  }), [data?.tests, sort, descending]);
  return <><PageHeading eyebrow="TEST CATALOG" title="Tests" description="Search, filter, and inspect results across repeated runs." action={<Link className="primary-button" to={projectPath(project.id, "import")}>Import results</Link>} />
    <section className="panel tests-panel"><div className="table-tools"><label className="search-input"><span aria-hidden="true">⌕</span><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search tests…" aria-label="Search tests" /></label><label>Classification<select value={label} onChange={(event) => { setLabel(event.target.value); setPage(1); }}><option value="">All labels</option>{labels.map((item) => <option key={item}>{item}</option>)}</select></label><label>Environment<select value={environment} onChange={(event) => { setEnvironment(event.target.value); setPage(1); }}><option value="">All environments</option>{[...new Set((data?.tests || []).flatMap((test) => test.environments.map((item) => item.label)))].sort().map((item) => <option key={item}>{item}</option>)}</select></label></div>
      {loading ? <TableSkeleton /> : error ? <EmptyState title="Tests could not load" detail={error} /> : tests.length ? <><div className="table-scroll"><table><thead><tr><th><button className="sort-button" onClick={() => { setSort("testName"); setDescending(sort === "testName" ? !descending : false); }}>Test case ↕</button></th><th>Label</th><th><button className="sort-button" onClick={() => { setSort("totalRuns"); setDescending(sort === "totalRuns" ? !descending : true); }}>Runs ↕</button></th><th>Failures</th><th><button className="sort-button" onClick={() => { setSort("failureRate"); setDescending(sort === "failureRate" ? !descending : true); }}>Failure rate ↕</button></th><th>Evidence</th></tr></thead><tbody>{tests.map((test, index) => <motion.tr key={test.testName} initial={{ opacity: 0, y: reduce ? 0 : 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(index * .04, .4) }}><td><Link className="test-table-link" to={projectPath(project.id, `tests/${encodeURIComponent(test.testName)}`)}><motion.span layoutId={`test-${test.testName}`} className="table-test-icon">↗</motion.span>{test.testName}</Link></td><td><LabelBadge label={test.classification} /></td><td>{test.totalRuns}</td><td>{test.failures}</td><td>{Math.round(test.failureRate * 100)}%</td><td>{test.evidenceStrength}</td></motion.tr>)}</tbody></table></div><div className="pagination"><span>{data?.total} test cases</span><div><button disabled={page <= 1} onClick={() => setPage((value) => value - 1)} aria-label="Previous page">←</button><span>Page {page} of {Math.max(data?.totalPages || 0, 1)}</span><button disabled={page >= (data?.totalPages || 0)} onClick={() => setPage((value) => value + 1)} aria-label="Next page">→</button></div></div></> : <EmptyState title="No matching tests" detail="Try a different search or import some observations." action={<Link to={projectPath(project.id, "import")}>Import test results</Link>} />}
    </section></>;
}

function RunDataPage() {
  const project = useProject();
  const toast = useToast();
  const [runs, setRuns] = useState<TestRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState({ testName: "", status: "passed" as TestRun["status"], failureMessage: "", environment: "", build: "" });
  const [busy, setBusy] = useState(false);
  const reload = async () => {
    setLoading(true);
    try { const result = await api<{ runs: TestRun[] }>(`/projects/${project.id}/runs?pageSize=100`); setRuns(result.runs); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not load observations.", "error"); }
    finally { setLoading(false); }
  };
  useEffect(() => { void reload(); }, [project.id]);
  async function add(event: FormEvent) {
    event.preventDefault(); setBusy(true);
    try { await api(`/projects/${project.id}/runs`, { ...jsonBody(draft), method: "POST" }); setDraft({ testName: "", status: "passed", failureMessage: "", environment: "", build: "" }); toast("Observation added."); await reload(); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not add observation.", "error"); }
    finally { setBusy(false); }
  }
  async function remove(id: string) {
    try { await api(`/projects/${project.id}/runs/${id}`, { method: "DELETE" }); setRuns((items) => items.filter((run) => run.id !== id)); toast("Observation removed."); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not remove observation.", "error"); }
  }
  function exportCsv() {
    const url = URL.createObjectURL(new Blob([serializeRunsCsv(runs)], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "flakewatch-runs.csv"; anchor.click(); URL.revokeObjectURL(url);
  }
  async function clear() {
    if (!window.confirm(`Delete all ${runs.length} observations from this project?`)) return;
    try { await api(`/projects/${project.id}/runs`, { method: "DELETE" }); setRuns([]); toast("Project observations cleared."); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not clear observations.", "error"); }
  }
  return <><PageHeading eyebrow="PROJECT DATA" title="Run data" description="Add, edit, remove, or export the observations saved in this project." action={<button className="quiet-button" onClick={exportCsv} disabled={!runs.length}>Export raw CSV</button>} />
    <section className="panel settings-section"><h2>Add observation</h2><form className="run-edit-form" onSubmit={add}><label>Test name<input required maxLength={500} value={draft.testName} onChange={(event) => setDraft({ ...draft, testName: event.target.value })} /></label><label>Outcome<select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as TestRun["status"] })}><option value="passed">Passed</option><option value="failed">Failed</option></select></label><label>Failure message<input maxLength={10000} value={draft.failureMessage} onChange={(event) => setDraft({ ...draft, failureMessage: event.target.value })} /></label><label>Environment<input maxLength={200} value={draft.environment} onChange={(event) => setDraft({ ...draft, environment: event.target.value })} /></label><label>Build<input maxLength={200} value={draft.build} onChange={(event) => setDraft({ ...draft, build: event.target.value })} /></label><button className="primary-button" disabled={busy}>Add observation</button></form></section>
    <section className="panel settings-section"><div className="panel-title"><div><h2>Saved observations</h2><p>{runs.length} observations loaded · data belongs to this project</p></div><button className="danger-link" onClick={() => void clear()} disabled={!runs.length}>Clear all</button></div>
      {loading ? <TableSkeleton /> : runs.length ? <div className="run-editor-list">{runs.map((run) => <EditableObservation key={run.id} run={run} projectId={project.id} onSaved={reload} onRemove={() => void remove(run.id)} />)}</div> : <EmptyState title="No observations yet" detail="Add an observation here or import a CSV or JUnit XML file." action={<Link to={projectPath(project.id, "import")}>Import results</Link>} />}
    </section>
  </>;
}

function EditableObservation({ run, projectId, onSaved, onRemove }: { run: TestRun; projectId: string; onSaved: () => Promise<void>; onRemove: () => void }) {
  const [value, setValue] = useState({ testName: run.testName, status: run.status, failureMessage: run.failureMessage || "", environment: run.environment || "", build: run.build || "", timestamp: run.timestamp || "" });
  const toast = useToast();
  async function save() {
    try { await api(`/projects/${projectId}/runs/${run.id}`, { ...jsonBody({ ...value, timestamp: value.timestamp || undefined }), method: "PATCH" }); toast("Observation updated."); await onSaved(); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not update observation.", "error"); }
  }
  return <article className="run-editor-row"><label>Test<input value={value.testName} onChange={(event) => setValue({ ...value, testName: event.target.value })} /></label><label>Outcome<select value={value.status} onChange={(event) => setValue({ ...value, status: event.target.value as TestRun["status"] })}><option value="passed">Passed</option><option value="failed">Failed</option></select></label><label>Failure message<input value={value.failureMessage} onChange={(event) => setValue({ ...value, failureMessage: event.target.value })} /></label><label>Environment<input value={value.environment} onChange={(event) => setValue({ ...value, environment: event.target.value })} /></label><label>Build<input value={value.build} onChange={(event) => setValue({ ...value, build: event.target.value })} /></label><label>Timestamp (ISO)<input value={value.timestamp} onChange={(event) => setValue({ ...value, timestamp: event.target.value })} placeholder="Optional" /></label><div className="run-row-actions"><button className="quiet-button" onClick={() => void save()}>Save</button><button className="danger-link" onClick={onRemove}>Delete</button></div></article>;
}

function LabelBadge({ label }: { label: Classification }) { return <span className="label-badge" style={{ "--label-color": projectColors[label] } as React.CSSProperties}><i />{label}</span>; }

function TestDetailPage() {
  const project = useProject();
  const { testName = "" } = useParams();
  const { data, loading, error } = useLoad<{ test: TestAnalysis & { firstFailingBuild: string | null; firstFailureAt: string | null; labelHistory: Array<{ label: Classification; reason: string; computedAt: string }> } }>(`/projects/${project.id}/tests/${encodeURIComponent(testName)}`);
  if (loading) return <><PageHeading eyebrow="TEST DETAILS" title="Loading test…" /><TableSkeleton /></>;
  if (error || !data) return <EmptyState title="Test detail unavailable" detail={error || "Test case not found."} action={<Link to={projectPath(project.id, "tests")}>Back to tests</Link>} />;
  const test = data.test;
  const firstFail = test.firstFailingBuild ? `${test.firstFailingBuild}${test.firstFailureAt ? ` · ${new Date(test.firstFailureAt).toLocaleString()}` : ""}` : "No recorded failing build";
  return <><PageHeading eyebrow="TEST DETAILS" title={<><motion.span layoutId={`test-${test.testName}`} className="table-test-icon detail-test-icon">↗</motion.span>{test.testName}</>} description="A review of repeated outcomes. The label is a heuristic signal, not a diagnosis." action={<Link className="quiet-button" to={projectPath(project.id, "tests")}>← All tests</Link>} />
    <section className="panel detail-card"><div className="detail-label-row"><LabelBadge label={test.classification} /><span className="sample-badge">Sample size: {test.evidenceStrength} ({test.totalRuns} observations)</span></div><div className="detail-metrics"><div><span>Runs</span><b>{test.totalRuns}</b></div><div><span>Failures</span><b>{test.failures}</b></div><div><span>Failure rate</span><b>{Math.round(test.failureRate * 100)}%</b></div><div><span>Outcome changes</span><b>{test.outcomeChanges}</b></div></div>
      <section className="detail-section"><h2>Run history</h2><div className="run-squares" role="img" aria-label={`${test.totalRuns} run outcomes: ${test.failures} failed, ${test.totalRuns - test.failures} passed`}>{test.runs.map((run) => <span key={run.id} className={`run-square ${run.status}`} title={`${run.status}${run.build ? ` · ${run.build}` : ""}${run.environment ? ` · ${run.environment}` : ""}`} />)}</div><div className="legend-inline"><span><i className="passed" />Passed</span><span><i className="failed" />Failed</span></div></section>
      <section className="detail-section"><h2>Why this label?</h2><ul className="evidence-points">{test.explanation.map((reason) => <li key={reason}>{reason}</li>)}</ul><p className="first-failure"><strong>First failing build:</strong> {firstFail}</p></section>
      <section className="detail-section"><h2>Failure patterns</h2>{test.failurePatterns.length ? test.failurePatterns.map((pattern) => <div className="pattern-row" key={pattern.signature}><strong>{pattern.message}</strong><span>{pattern.occurrences} occurrences</span></div>) : <p className="muted">No failure message patterns were provided.</p>}</section>
      <Distribution title="Environment breakdown" rows={test.environments} /><Distribution title="Build breakdown" rows={test.builds} />
      <aside className="next-step"><h2>What to do next</h2><p>{test.classification === "Likely flaky" ? "Repeat this test in a clean environment and compare the failed run conditions." : test.classification === "Likely defect" ? "Inspect the repeated failure signature and the change that introduced it." : test.classification === "Possible regression" ? "Review changes between the last passing build and the first failing build." : test.classification === "Stable" ? "Keep monitoring future runs for changes." : "Collect more runs and include timestamps, builds, and failure messages."}</p></aside>
    </section></>;
}

function Distribution({ title, rows }: { title: string; rows: Array<{ label: string; passed: number; failed: number }> }) { return <section className="detail-section"><h2>{title}</h2>{rows.length ? <div className="distribution-list">{rows.map((row) => <div key={row.label}><strong>{row.label}</strong><span>{row.passed} passed · {row.failed} failed</span></div>)}</div> : <p className="muted">No breakdown data is available.</p>}</section>; }

function ImportPage() {
  const project = useProject();
  const [file, setFile] = useState<File | null>(null);
  const [runs, setRuns] = useState<TestRun[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [complete, setComplete] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  async function readFile(selected?: File) {
    if (!selected) return; setFile(selected); setComplete(false); setErrors([]); setRuns([]);
    if (selected.size > 2 * 1024 * 1024) { setErrors(["Files must be 2 MB or smaller."]); return; }
    try {
      const content = await selected.text();
      if (selected.name.toLowerCase().endsWith(".xml")) setRuns(parseJUnitXml(content));
      else { const parsed = parseRunsCsv(content); setRuns(parsed.runs); setErrors(parsed.errors); }
    } catch (failure) { setErrors([failure instanceof Error ? failure.message : "Could not parse this file."]); }
  }
  async function save() {
    if (!file || errors.length || !runs.length) return;
    setBusy(true); setProgress(12);
    const timer = window.setInterval(() => setProgress((value) => Math.min(value + 13, 88)), 120);
    try {
      const content = await file.text();
      const result = await api<{ imported: number; skipped: number }>(`/projects/${project.id}/imports`, { ...jsonBody({ fileName: file.name, content }), method: "POST" });
      setProgress(100); setComplete(true); toast(`Imported ${result.imported}; skipped ${result.skipped} duplicate observations.`);
    } catch (failure) { toast(failure instanceof Error ? failure.message : "Import failed.", "error"); setErrors([failure instanceof Error ? failure.message : "Import failed."]); }
    finally { window.clearInterval(timer); setBusy(false); }
  }
  return <><PageHeading eyebrow="DATA IMPORT" title="Import test results" description="Preview and validate a CSV or JUnit XML file before saving it." />
    <section className="panel import-panel"><div className={`drop-zone ${file ? "has-file" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void readFile(event.dataTransfer.files[0]); }}><span className="upload-glyph">⇧</span><h2>{file ? file.name : "Drop a results file here"}</h2><p>CSV or JUnit XML · up to 2 MB · CSV requires testName and status</p><button className="quiet-button" onClick={() => input.current?.click()}>Choose file</button><input className="sr-only" ref={input} type="file" accept=".csv,.xml,text/csv,text/xml,application/xml" onChange={(event) => void readFile(event.target.files?.[0])} aria-label="Choose CSV or JUnit XML file" /></div>
      {errors.length > 0 && <div className="inline-error" role="alert"><strong>Fix these issues before saving:</strong><ul>{errors.map((message) => <li key={message}>{message}</li>)}</ul></div>}
      {file && !errors.length && <div className="preview-section"><div className="panel-title"><div><h2>Preview</h2><p>{runs.length} observations parsed successfully</p></div><span className="preview-check">{complete ? "✓ Imported" : "Ready"}</span></div><div className="table-scroll"><table><thead><tr><th>Test case</th><th>Status</th><th>Environment</th><th>Build</th><th>Timestamp</th></tr></thead><tbody>{runs.slice(0, 8).map((run, index) => <tr key={`${run.id}-${index}`}><td>{run.testName}</td><td><span className={`label-badge ${run.status}`}>{run.status}</span></td><td>{run.environment || "—"}</td><td>{run.build || "—"}</td><td>{run.timestamp || "—"}</td></tr>)}</tbody></table></div>{runs.length > 8 && <p className="muted">Showing 8 of {runs.length} observations.</p>}
        {busy && <div className="upload-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><motion.i animate={{ width: `${progress}%` }} transition={{ duration: .15 }} /></div>}
        <button className="primary-button" onClick={save} disabled={busy || complete || !runs.length}>{busy ? `Importing ${progress}%…` : complete ? "Import complete ✓" : `Import ${runs.length} observations`}</button></div>}
    </section></>;
}

function ReportsPage() {
  const project = useProject();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function download() {
    setBusy(true);
    try { const response = await fetch(`/api/projects/${project.id}/report.csv`, { credentials: "include" }); if (!response.ok) throw new Error("Report download failed."); const blob = await response.blob(); const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = "flakewatch-analysis-report.csv"; anchor.click(); URL.revokeObjectURL(url); toast("Report downloaded."); }
    catch (failure) { toast(failure instanceof Error ? failure.message : "Could not download the report.", "error"); } finally { setBusy(false); }
  }
  return <><PageHeading eyebrow="REPORTS" title="Analysis reports" description="Export the current project results or print a clean summary." /><section className="panel report-actions"><div className="report-mark">▤</div><div><h2>Project analysis report</h2><p>Includes each test’s heuristic classification, run counts, failure rate, recurring failure pattern, and explanation.</p></div><div className="report-buttons"><button className="primary-button" onClick={download} disabled={busy}>{busy ? "Preparing…" : "Download CSV"}</button><button className="quiet-button" onClick={() => window.print()}>Print view</button></div></section><p className="advisory-banner">The report labels describe observed patterns and are not statistical confidence scores or proof of cause.</p></>;
}

function SettingsPage() {
  const project = useProject();
  const { data: tokenData, loading: tokenLoading, refresh: refreshTokens } = useLoad<{ tokens: Array<{ id: string; name: string; createdAt: string; revokedAt: string | null }> }>(`/projects/${project.id}/tokens`);
  const { data: memberData, loading: memberLoading, refresh: refreshMembers } = useLoad<{ members: Array<{ id: string; email: string; displayName: string; role: string }> }>(`/projects/${project.id}/members`);
  const [minimum, setMinimum] = useState(project.min_observations);
  const [streak, setStreak] = useState(project.min_regression_streak);
  const [projectName, setProjectName] = useState(project.name);
  const [tokenName, setTokenName] = useState("GitHub Actions");
  const [newToken, setNewToken] = useState("");
  const [memberEmail, setMemberEmail] = useState("");
  const toast = useToast();
  async function saveThresholds(event: FormEvent) { event.preventDefault(); try { await api(`/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ minObservations: minimum, minRegressionStreak: streak }) }); toast("Thresholds saved."); } catch (failure) { toast(failure instanceof Error ? failure.message : "Could not save settings.", "error"); } }
  async function renameProject(event: FormEvent) { event.preventDefault(); try { await api(`/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ name: projectName }) }); toast("Project name saved. Reopen the project to refresh its top bar."); } catch (failure) { toast(failure instanceof Error ? failure.message : "Could not rename the project.", "error"); } }
  async function createToken(event: FormEvent) { event.preventDefault(); try { const result = await api<{ token: string }>(`/projects/${project.id}/tokens`, { ...jsonBody({ name: tokenName }), method: "POST" }); setNewToken(result.token); refreshTokens(); toast("Token created. Copy it now; it will not be shown again."); } catch (failure) { toast(failure instanceof Error ? failure.message : "Could not create token.", "error"); } }
  async function revokeToken(tokenId: string) { try { await api(`/projects/${project.id}/tokens/${tokenId}`, { method: "DELETE" }); refreshTokens(); toast("Token revoked."); } catch (failure) { toast(failure instanceof Error ? failure.message : "Could not revoke token.", "error"); } }
  async function addMember(event: FormEvent) { event.preventDefault(); try { await api(`/projects/${project.id}/members`, { ...jsonBody({ email: memberEmail, role: "member" }), method: "POST" }); setMemberEmail(""); refreshMembers(); toast("Project member added."); } catch (failure) { toast(failure instanceof Error ? failure.message : "Could not add member.", "error"); } }
  async function removeMember(userId: string) { try { await api(`/projects/${project.id}/members/${userId}`, { method: "DELETE" }); refreshMembers(); toast("Member removed."); } catch (failure) { toast(failure instanceof Error ? failure.message : "Could not remove member.", "error"); } }
  return <><PageHeading eyebrow="PROJECT SETTINGS" title="Settings" description="Control project analysis thresholds, CI tokens, and membership." />
    <section className="panel settings-section"><h2>Project name</h2><form className="inline-form" onSubmit={renameProject}><input value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={100} aria-label="Project name" required /><button className="primary-button">Save name</button></form></section>
    <section className="panel settings-section"><h2>Analysis thresholds</h2><p>Defaults preserve the current educational rules: 3 observations and a 2-failure regression streak.</p><form className="settings-form" onSubmit={saveThresholds}><label>Minimum observations<input type="number" min={1} max={100} value={minimum} onChange={(event) => setMinimum(Number(event.target.value))} /></label><label>Minimum regression streak<input type="number" min={1} max={100} value={streak} onChange={(event) => setStreak(Number(event.target.value))} /></label><button className="primary-button">Save thresholds</button></form></section>
    <section className="panel settings-section"><h2>Project API tokens</h2><p>Tokens are hashed in storage and shown only once after creation.</p><form className="inline-form" onSubmit={createToken}><input value={tokenName} onChange={(event) => setTokenName(event.target.value)} maxLength={80} aria-label="Token name" required /><button className="primary-button">Create token</button></form>{newToken && <div className="new-token"><strong>Copy this token now</strong><code>{newToken}</code><button className="quiet-button" onClick={() => { void navigator.clipboard.writeText(newToken); toast("Token copied."); }}>Copy token</button><button className="icon-button" aria-label="Hide token" onClick={() => setNewToken("")}>×</button></div>}{tokenLoading ? <SkeletonLine /> : tokenData?.tokens.map((token) => <div className="settings-row" key={token.id}><span>{token.name}</span><small>Created {new Date(token.createdAt).toLocaleDateString()}</small>{token.revokedAt ? <span className="revoked-tag">Revoked</span> : <button className="danger-link" onClick={() => revokeToken(token.id)}>Revoke</button>}</div>)}</section>
    <section className="panel settings-section"><h2>Project members</h2><p>Members need an account before they can be added to this project.</p><form className="inline-form" onSubmit={addMember}><input type="email" value={memberEmail} onChange={(event) => setMemberEmail(event.target.value)} placeholder="person@example.com" aria-label="Member email" required /><button className="primary-button">Add member</button></form>{memberLoading ? <SkeletonLine /> : memberData?.members.map((member) => <div className="settings-row" key={member.id}><span>{member.displayName}</span><small>{member.email} · {member.role}</small>{member.id !== project.owner_id && <button className="danger-link" onClick={() => removeMember(member.id)}>Remove</button>}</div>)}</section>
  </>;
}

function ActivityPage() {
  const project = useProject();
  const { data, loading, error } = useLoad<{ audit: Array<{ id: string; action: string; details: string; createdAt: string; email: string | null; displayName: string | null }>; labels: Array<{ testName: string; label: Classification; reason: string; computedAt: string }> }>(`/projects/${project.id}/activity`);
  return <><PageHeading eyebrow="PROJECT HISTORY" title="Activity" description="Recent project actions and recorded label changes." />{loading ? <TableSkeleton /> : error ? <EmptyState title="Activity unavailable" detail={error} /> : <div className="activity-grid"><section className="panel settings-section"><h2>Audit log</h2>{data?.audit.length ? data.audit.map((entry) => <article className="activity-row" key={entry.id}><span className="activity-dot" /><div><strong>{entry.action.replace(/\./g, " · ")}</strong><p>{entry.displayName || entry.email || "CI token"} · {new Date(entry.createdAt).toLocaleString()}</p><small>{entry.details}</small></div></article>) : <EmptyState title="No activity yet" detail="Project changes and uploads will appear here." />}</section><section className="panel settings-section"><h2>Label history</h2>{data?.labels.length ? data.labels.map((item, index) => <article className="activity-row" key={`${item.testName}-${item.computedAt}-${index}`}><span className="activity-dot" /><div><strong>{item.testName}</strong><p><LabelBadge label={item.label} /> · {new Date(item.computedAt).toLocaleString()}</p><small>{item.reason}</small></div></article>) : <EmptyState title="No label changes yet" detail="Labels are recorded after the project has observations." />}</section></div>}</>;
}

function RulesPage() {
  const rules = [
    ["Likely flaky", "Orange", "At least the configured minimum observations, with both passed and failed outcomes (after the possible regression rule).", "Mixed outcomes are evidence of inconsistency, not proof of a flaky test."],
    ["Likely defect", "Red", "At least the configured minimum observations, all failed, with a repeated normalized failure-message signature.", "Repeated messages can still come from environment or test setup problems."],
    ["Possible regression", "Blue", "At least 5 timestamped observations, one pass-to-fail transition, and a final failure streak at or above the project threshold.", "The heuristic cannot prove which code change caused the change."],
    ["Stable", "Green", "At least the configured minimum observations with no failures.", "A stable sample does not guarantee future success."],
    ["Insufficient evidence", "Grey", "Too few observations or all failures without a repeated signature.", "Collect more runs with timestamps, builds, environments, and failure messages."],
  ] as const;
  return <><PageHeading eyebrow="ANALYSIS GUIDE" title="Rules and limitations" description="Every label comes from a deterministic heuristic and should guide investigation, not replace it." />{rules.map(([label, color, rule, limit], index) => <motion.article className="panel rule-card" key={label} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: index * .04 }}><div><LabelBadge label={label} /><span className="rule-color">{color}</span></div><p><strong>Rule</strong> {rule}</p><p><strong>Limit</strong> {limit}</p></motion.article>)}<aside className="advisory-banner">Failure signatures use the first non-empty log line, case-insensitively and with repeated whitespace normalized. Sample-size labels describe count only; they are not probabilities.</aside></>;
}

function NotFoundPage() { return <main className="center-card"><p className="eyebrow">404</p><h1>Page not found</h1><p className="muted">That route doesn’t exist in this workspace.</p><Link className="primary-button" to="/projects">Go to projects</Link></main>; }
function PageSkeleton() { return <main className="skeleton-page"><SkeletonLine /><SkeletonLine /><SkeletonGrid /><SkeletonGrid /></main>; }
function SkeletonGrid() { return <div className="skeleton-grid" aria-label="Loading"><SkeletonLine /><SkeletonLine /><SkeletonLine /></div>; }
function SkeletonLine() { return <div className="skeleton-line" />; }
function TableSkeleton() { return <div className="panel table-skeleton" aria-label="Loading test data">{Array.from({ length: 6 }, (_, index) => <SkeletonLine key={index} />)}</div>; }
function EmptyState({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) { return <div className="empty-state"><span className="empty-illustration">◌</span><h2>{title}</h2><p>{detail}</p>{action}</div>; }
