"use client";

/** Browser client for Cockpit first-class API routes. */

export type ApiError = { ok: false; error: string };

/** Thrown on a non-2xx response — same `.message` callers already read, plus
 *  the HTTP status so a caller can branch on e.g. 403 (admin-gated RPC). */
export class ApiRequestError extends Error {
  status: number;
  /** Structured validation errors (e.g. 400 trigger_invalid from workflow routes). */
  errors?: Array<{ path: string; message: string }>;
  /** 409 `waiting` (T#######): unmet predecessors blocking an approve. */
  waitingOn?: Array<{ kind?: string; id?: string; label: string; reason?: string }>;
  /** 409 `review_pending` (T#######): QA/review gates block close; owner may override in UI. */
  reviewPending?: {
    message: string;
    gates: unknown;
    can_override?: boolean;
  };
  constructor(
    message: string,
    status: number,
    errors?: Array<{ path: string; message: string }>,
  ) {
    super(message);
    this.errors = errors;
    this.name = "ApiRequestError";
    this.status = status;
  }
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const waiting = body?.error === "waiting";
    const msg = waiting && typeof body?.message === "string"
      ? body.message
      : typeof body?.error === "string" ? body.error : `HTTP ${res.status}`;
    const err = new ApiRequestError(
      msg,
      res.status,
      Array.isArray(body?.errors) ? body.errors : undefined,
    );
    if (waiting) {
      err.waitingOn = Array.isArray(body?.waiting_on) ? body.waiting_on : [];
    }
    if (body?.error === "review_pending") {
      err.reviewPending = {
        message: typeof body?.message === "string" ? body.message : msg,
        gates: body?.gates ?? null,
        can_override: body?.can_override === true,
      };
    }
    throw err;
  }
  return body as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(path, { method: "GET", credentials: "same-origin" });
  return parse<T>(res);
}

export async function apiSend<T>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body != null ? { "Content-Type": "application/json" } : undefined,
    body: body != null ? JSON.stringify(body) : undefined,
  });
  return parse<T>(res);
}
