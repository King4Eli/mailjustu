// The one fetch wrapper both apps use. Auth is the HttpOnly session
// cookie (sent automatically, same origin); every request carries the
// custom header the server requires as CSRF protection.

export class ApiError extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

let unauthorizedHandler: (() => void) | null = null;

// Called whenever an authenticated request comes back 401.
export function onUnauthorized(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

// Fallback when the response has no JSON `{ error }`, e.g. an HTML 502
// from a proxy while the server restarts.
function statusMessage(status: number): string {
  if (status === 400) return "The request was invalid.";
  if (status === 403) return "You don't have permission to do that.";
  if (status === 404) return "Not found.";
  if (status === 413) return "That's too large to upload.";
  if (status === 429) return "Too many requests. Please wait and try again.";
  if (status === 502 || status === 503 || status === 504)
    return "The server is unavailable right now. Please try again shortly.";
  if (status >= 500) return "Something went wrong on the server.";
  return `Request failed (${status})`;
}

export async function rawRequest(path: string, options: RequestInit = {}): Promise<Response> {
  const isForm = options.body instanceof FormData;
  try {
    return await fetch(`/api${path}`, {
      credentials: "same-origin",
      ...options,
      headers: {
        "X-Requested-With": "mailjustu",
        ...(options.body && !isForm ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    });
  } catch {
    throw new ApiError(
      navigator.onLine === false
        ? "You're offline. Check your internet connection."
        : "Can't reach the server. Check your connection and try again.",
    );
  }
}

export async function errorFrom(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => ({}));
  return new ApiError((typeof body?.error === "string" && body.error) || statusMessage(res.status), res.status);
}

// JSON request; a 401 triggers the unauthorized handler (back to sign-in).
export async function request<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await rawRequest(path, options);
  if (res.status === 401) {
    unauthorizedHandler?.();
    throw new ApiError("Your session ended, please sign in again", 401);
  }
  if (!res.ok) throw await errorFrom(res);
  return res.json() as Promise<T>;
}

export const json = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export type Role = "super" | "domain" | "user";
export interface Me {
  email: string;
  role: Role;
  domain: string;
}

// null when signed out. Not via request(): a 401 here is the normal
// "not signed in" answer, not an expired session.
export async function getMe(): Promise<Me | null> {
  const res = await rawRequest("/auth/me");
  if (res.status === 401) return null;
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

// Not via request(): a 401 here means wrong credentials.
export async function login(email: string, password: string): Promise<Me> {
  const res = await rawRequest("/auth/login", json("POST", { email, password }));
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

export async function logout() {
  await rawRequest("/auth/logout", { method: "POST" }).catch(() => {});
}

export function changePassword(currentPassword: string, newPassword: string) {
  return request("/auth/password", json("POST", { currentPassword, newPassword }));
}

export function getVersion(): Promise<{ ok: boolean; version: string }> {
  return request("/ping");
}
