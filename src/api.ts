export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: unknown) { super(message); }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    credentials: "include",
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) throw new ApiError(typeof payload?.error === "string" ? payload.error : "The request failed. Please try again.", response.status, payload?.issues);
  return payload as T;
}

export const jsonBody = (value: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(value) });

export type User = { id: string; email: string; display_name: string; role: "admin" | "member" };
export type Project = { id: string; name: string; owner_id: string; min_observations: number; min_regression_streak: number; created_at: string; updated_at: string; member_role?: "admin" | "member" };
