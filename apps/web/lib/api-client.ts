import {
  AnalyticsOverview,
  AuthTokens,
  CreateJournalEntryInput,
  CreateTradeInput,
  CsvColumnMapping,
  CsvImportPreview,
  CsvImportResult,
  CursorPage,
  JournalEntry,
  LoginInput,
  ProblemDetails,
  SignupInput,
  Trade,
  TwoFactorRecoveryCodes,
  TwoFactorSetup,
  UpdateJournalEntryInput,
  UpdateTradeInput,
  User,
} from "@stock-journal/shared";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";

export class ApiError extends Error {
  constructor(
    public readonly problem: ProblemDetails,
  ) {
    super(problem.title);
    this.name = "ApiError";
  }
}

// In-memory only — the refresh token lives in an httpOnly cookie the
// server sets, and the access token deliberately never touches
// localStorage/sessionStorage so it isn't readable by an XSS payload.
// The tradeoff: a hard page refresh drops it until AuthProvider's
// mount-time silent-refresh call runs again.
let accessToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  isFormData?: boolean;
  idempotencyKey?: string;
  /** Internal: prevents infinite retry loops after a refresh attempt. */
  _isRetry?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  if (!options.isFormData && options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    credentials: "include", // send the httpOnly refresh cookie
    body: options.isFormData
      ? (options.body as FormData)
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined,
  });

  if (response.status === 401 && !options._isRetry) {
    const refreshed = await tryRefresh();
    if (refreshed) {
      return request<T>(path, { ...options, _isRetry: true });
    }
    onUnauthorized?.();
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("json") ? await response.json() : undefined;

  if (!response.ok) {
    throw new ApiError(
      (payload as ProblemDetails) ?? {
        type: "unknown",
        title: response.statusText,
        status: response.status,
      },
    );
  }

  return payload as T;
}

async function tryRefresh(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { tokens: AuthTokens };
    setAccessToken(data.tokens.accessToken);
    return true;
  } catch {
    return false;
  }
}

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export const api = {
  auth: {
    signup: (input: SignupInput) =>
      request<{ user: User; tokens: AuthTokens }>("/auth/signup", { method: "POST", body: input }),
    login: (input: LoginInput) =>
      request<{ user: User; tokens: AuthTokens }>("/auth/login", { method: "POST", body: input }),
    refresh: tryRefresh,
    logout: () => request<void>("/auth/logout", { method: "POST" }),
    me: () => request<User>("/auth/me"),
    setupTotp: () => request<TwoFactorSetup>("/auth/totp/setup", { method: "POST" }),
    verifyTotp: (totpCode: string) =>
      request<TwoFactorRecoveryCodes>("/auth/totp/verify", { method: "POST", body: { totpCode } }),
  },
  trades: {
    list: (params: URLSearchParams) => request<CursorPage<Trade>>(`/trades?${params.toString()}`),
    get: (id: string) => request<Trade>(`/trades/${id}`),
    create: (input: CreateTradeInput, idempotencyKey?: string) =>
      request<Trade>("/trades", { method: "POST", body: input, idempotencyKey: idempotencyKey ?? newIdempotencyKey() }),
    update: (id: string, input: UpdateTradeInput) =>
      request<Trade>(`/trades/${id}`, { method: "PATCH", body: input }),
    remove: (id: string) => request<void>(`/trades/${id}`, { method: "DELETE" }),
    previewCsv: (file: File, mapping: CsvColumnMapping) => {
      const form = new FormData();
      form.append("file", file);
      form.append("mapping", JSON.stringify(mapping));
      return request<CsvImportPreview>("/trades/csv/preview", {
        method: "POST",
        body: form,
        isFormData: true,
      });
    },
    commitCsv: (file: File, mapping: CsvColumnMapping) => {
      const form = new FormData();
      form.append("file", file);
      form.append("mapping", JSON.stringify(mapping));
      return request<CsvImportResult>("/trades/csv/commit", {
        method: "POST",
        body: form,
        isFormData: true,
        idempotencyKey: newIdempotencyKey(),
      });
    },
  },
  journal: {
    list: (params: URLSearchParams) =>
      request<CursorPage<JournalEntry>>(`/journal?${params.toString()}`),
    get: (id: string) => request<JournalEntry>(`/journal/${id}`),
    create: (input: CreateJournalEntryInput) =>
      request<JournalEntry>("/journal", { method: "POST", body: input }),
    update: (id: string, input: UpdateJournalEntryInput) =>
      request<JournalEntry>(`/journal/${id}`, { method: "PATCH", body: input }),
    remove: (id: string) => request<void>(`/journal/${id}`, { method: "DELETE" }),
  },
  analytics: {
    overview: (from?: string, to?: string) => {
      const params = new URLSearchParams();
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      return request<AnalyticsOverview>(`/analytics/overview?${params.toString()}`);
    },
  },
};
