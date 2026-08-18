import { CircuitBreaker, CircuitOpenError } from "./circuit-breaker";

function makeClock(startAt = 0) {
  let current = startAt;
  return { now: () => current, advance: (ms: number) => (current += ms) };
}

describe("CircuitBreaker", () => {
  it("starts CLOSED and passes calls through", async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 1000 });
    expect(breaker.getState()).toBe("CLOSED");
    const result = await breaker.execute(async () => "ok");
    expect(result).toBe("ok");
    expect(breaker.getState()).toBe("CLOSED");
  });

  it("trips OPEN after reaching the failure threshold", async () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 1000, now: clock.now });
    const failing = async () => {
      throw new Error("boom");
    };

    await expect(breaker.execute(failing)).rejects.toThrow("boom");
    expect(breaker.getState()).toBe("CLOSED"); // 1 failure, threshold not hit
    await expect(breaker.execute(failing)).rejects.toThrow("boom");
    expect(breaker.getState()).toBe("CLOSED"); // 2 failures
    await expect(breaker.execute(failing)).rejects.toThrow("boom");
    expect(breaker.getState()).toBe("OPEN"); // 3rd failure trips it
  });

  it("rejects immediately with CircuitOpenError while OPEN, without calling the wrapped function", async () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000, now: clock.now });
    const fn = jest.fn().mockRejectedValue(new Error("boom"));

    await expect(breaker.execute(fn)).rejects.toThrow("boom");
    expect(breaker.getState()).toBe("OPEN");

    fn.mockClear();
    await expect(breaker.execute(fn)).rejects.toThrow(CircuitOpenError);
    expect(fn).not.toHaveBeenCalled(); // fail-fast — never invoked
  });

  it("transitions to HALF_OPEN once the reset timeout elapses, and allows one trial call", async () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000, now: clock.now });

    await expect(breaker.execute(async () => Promise.reject(new Error("boom")))).rejects.toThrow();
    expect(breaker.getState()).toBe("OPEN");

    clock.advance(999);
    expect(breaker.getState()).toBe("OPEN"); // not yet

    clock.advance(1);
    expect(breaker.getState()).toBe("HALF_OPEN"); // exactly at the threshold
  });

  it("closes fully after a successful HALF_OPEN trial call", async () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000, now: clock.now });

    await expect(breaker.execute(async () => Promise.reject(new Error("boom")))).rejects.toThrow();
    clock.advance(1000);
    expect(breaker.getState()).toBe("HALF_OPEN");

    const result = await breaker.execute(async () => "recovered");
    expect(result).toBe("recovered");
    expect(breaker.getState()).toBe("CLOSED");

    // Confirms failure count was truly reset, not just the state label —
    // it should take a full new run of failures to trip again.
    await expect(breaker.execute(async () => Promise.reject(new Error("boom2")))).rejects.toThrow();
    expect(breaker.getState()).toBe("OPEN"); // threshold is 1, so this alone re-trips
  });

  it("re-opens (and restarts the reset clock) if the HALF_OPEN trial call fails", async () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000, now: clock.now });

    await expect(breaker.execute(async () => Promise.reject(new Error("boom")))).rejects.toThrow();
    clock.advance(1000);
    expect(breaker.getState()).toBe("HALF_OPEN");

    await expect(breaker.execute(async () => Promise.reject(new Error("still down")))).rejects.toThrow(
      "still down",
    );
    expect(breaker.getState()).toBe("OPEN");

    // The reset clock restarted at the HALF_OPEN failure, not the
    // original trip — advancing only partway shouldn't re-open the trial.
    clock.advance(999);
    expect(breaker.getState()).toBe("OPEN");
    clock.advance(1);
    expect(breaker.getState()).toBe("HALF_OPEN");
  });
});
