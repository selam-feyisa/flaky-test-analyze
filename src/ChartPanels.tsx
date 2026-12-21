import { Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Classification } from "./types";

const labelColors: Record<Classification, string> = {
  "Likely flaky": "#f59e0b", "Likely defect": "#ef4444", "Possible regression": "#3b82f6", Stable: "#22c55e", "Insufficient evidence": "#94a3b8",
};

export function ClassificationChart({ counts }: { counts: Record<Classification, number> }) {
  const entries = (Object.keys(labelColors) as Classification[]).map((name) => ({ name, value: counts[name], color: labelColors[name] }));
  return <div className="donut-layout"><div className="donut-chart"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={entries} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="82%" paddingAngle={2} animationDuration={320}>{entries.map((entry) => <Cell key={entry.name} fill={entry.color} />)}</Pie><Tooltip /></PieChart></ResponsiveContainer></div><ul className="legend-list">{entries.map((entry) => <li key={entry.name}><i style={{ background: entry.color }} />{entry.name}<strong>{entry.value}</strong></li>)}</ul></div>;
}

export function FailureTrendChart({ builds }: { builds: Array<{ label: string; failureRate: number }> }) {
  return <div className="trend-chart"><ResponsiveContainer width="100%" height="100%"><LineChart data={builds}><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis domain={[0, 1]} tickFormatter={(value: number) => `${Math.round(value * 100)}%`} tick={{ fontSize: 11 }} /><Tooltip formatter={(value) => [`${Math.round(Number(value) * 100)}%`, "Failure rate"]} /><Line type="monotone" dataKey="failureRate" stroke="#4e9bff" strokeWidth={3} dot={{ r: 3 }} isAnimationActive animationDuration={320} /></LineChart></ResponsiveContainer></div>;
}
