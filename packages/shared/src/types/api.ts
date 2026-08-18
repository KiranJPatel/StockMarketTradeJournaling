/**
 * Every list endpoint in apps/core returns this shape. Cursor is an
 * opaque, base64-encoded string — callers must not parse it.
 */
export interface CursorPage<T> {
  data: T[];
  pageInfo: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface CursorPageParams {
  cursor?: string;
  limit?: number; // server clamps to [1, 100], default 25
}

/**
 * RFC 7807 problem+json, as mandated by the architecture doc for every
 * non-2xx response. `type` is a stable machine-readable slug (not a URI
 * we host docs at yet) — treat it as an error code.
 */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  /** Field-level validation errors, present for 422 responses. */
  errors?: Record<string, string[]>;
}

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key" as const;
