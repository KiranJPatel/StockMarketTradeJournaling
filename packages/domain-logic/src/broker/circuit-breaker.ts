export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  /** Consecutive failures (within CLOSED or HALF_OPEN) before tripping OPEN. */
  failureThreshold: number;
  /** How long the breaker stays OPEN before allowing one trial call (HALF_OPEN). */
  resetTimeoutMs: number;
  /** Injectable for deterministic tests — defaults to Date.now. */
  now?: () => number;
}

export class CircuitOpenError extends Error {
  constructor() {
    super("Circuit breaker is open — refusing to call the broker API until the reset window elapses.");
    this.name = "CircuitOpenError";
  }
}

/**
 * Wraps calls to a broker's HTTP API (architecture doc §22: "retry policy
 * and circuit breaker around the HTTP client"). This is deliberately
 * separate from Temporal's own retry policy on the activity — Temporal
 * retries a single activity invocation; this breaker protects against
 * hammering an already-degraded broker API across MANY activity
 * invocations (e.g. many users' sync workflows all hitting Zerodha at
 * once during an outage), which per-activity retries alone don't address.
 *
 * Pure state machine — no timers of its own. `now` is injected so tests
 * don't need real sleeps or fake-timer juggling; `Worker` code (in
 * apps/workflows) just calls `execute()` and lets real wall-clock time
 * pass between calls.
 */
export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
  }

  getState(): CircuitState {
    this.maybeTransitionToHalfOpen();
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    this.maybeTransitionToHalfOpen();

    if (this.state === "OPEN") {
      throw new CircuitOpenError();
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private maybeTransitionToHalfOpen(): void {
    if (
      this.state === "OPEN" &&
      this.openedAt !== null &&
      this.now() - this.openedAt >= this.options.resetTimeoutMs
    ) {
      this.state = "HALF_OPEN";
    }
  }

  private onSuccess(): void {
    // A successful call in any state (including the HALF_OPEN trial) means
    // the dependency has recovered — reset fully.
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  private onFailure(): void {
    if (this.state === "HALF_OPEN") {
      // The trial call failed — the dependency is still down. Reopen and
      // restart the reset-timeout clock.
      this.trip();
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.options.failureThreshold) {
      this.trip();
    }
  }

  private trip(): void {
    this.state = "OPEN";
    this.openedAt = this.now();
  }
}
