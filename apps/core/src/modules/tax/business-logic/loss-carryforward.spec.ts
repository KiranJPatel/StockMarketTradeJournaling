import {
  addAssessmentYears,
  applySetOffAndCarryforward,
  CarriedForwardLoss,
  isCarryforwardStillUsable,
} from "./loss-carryforward";

describe("addAssessmentYears", () => {
  it("adds the 8-year STCL/LTCL/non-speculative window", () => {
    expect(addAssessmentYears("2026-27", 8)).toBe("2034-35");
  });

  it("adds the 4-year speculative window", () => {
    expect(addAssessmentYears("2026-27", 4)).toBe("2030-31");
  });

  it("handles the two-digit-suffix century rollover", () => {
    expect(addAssessmentYears("2099-00", 1)).toBe("2100-01");
  });

  it("throws on a malformed assessment year", () => {
    expect(() => addAssessmentYears("2026", 8)).toThrow(/Invalid assessment year/);
  });
});

describe("isCarryforwardStillUsable", () => {
  it("is NOT usable in the same year the loss was incurred — that's ordinary same-year set-off, not carryforward", () => {
    expect(isCarryforwardStillUsable("STCL", "2026-27", "2026-27")).toBe(false);
  });

  it("is usable the very next assessment year", () => {
    expect(isCarryforwardStillUsable("STCL", "2026-27", "2027-28")).toBe(true);
  });

  it("is usable at exactly the 8-year boundary for STCL/LTCL/NON_SPECULATIVE", () => {
    expect(isCarryforwardStillUsable("STCL", "2026-27", "2034-35")).toBe(true);
    expect(isCarryforwardStillUsable("LTCL", "2026-27", "2034-35")).toBe(true);
    expect(isCarryforwardStillUsable("NON_SPECULATIVE", "2026-27", "2034-35")).toBe(true);
  });

  it("is expired one year past the 8-year boundary", () => {
    expect(isCarryforwardStillUsable("STCL", "2026-27", "2035-36")).toBe(false);
  });

  it("is usable at exactly the 4-year boundary for SPECULATIVE, expired past it", () => {
    expect(isCarryforwardStillUsable("SPECULATIVE", "2026-27", "2030-31")).toBe(true);
    expect(isCarryforwardStillUsable("SPECULATIVE", "2026-27", "2031-32")).toBe(false);
  });
});

describe("applySetOffAndCarryforward — same-year cross-head set-off", () => {
  const zero = { speculativeIncome: 0, nonSpeculativeIncome: 0, shortTermCapitalGains: 0, longTermCapitalGains: 0 };

  it("a non-speculative business loss reduces speculative business income", () => {
    const result = applySetOffAndCarryforward(
      { ...zero, speculativeIncome: 50_000, nonSpeculativeIncome: -20_000 },
      [],
      "2026-27",
    );
    expect(result.adjusted.speculativeIncome).toBe(30_000);
    expect(result.adjusted.nonSpeculativeIncome).toBe(0);
    expect(result.newCarryforwards).toEqual([]);
  });

  it("a short-term capital loss reduces long-term capital gains", () => {
    const result = applySetOffAndCarryforward(
      { ...zero, shortTermCapitalGains: -10_000, longTermCapitalGains: 25_000 },
      [],
      "2026-27",
    );
    expect(result.adjusted.longTermCapitalGains).toBe(15_000);
    expect(result.adjusted.shortTermCapitalGains).toBe(0);
  });

  it("a long-term capital loss does NOT reduce short-term gains — asymmetric rule", () => {
    const result = applySetOffAndCarryforward(
      { ...zero, longTermCapitalGains: -10_000, shortTermCapitalGains: 25_000 },
      [],
      "2026-27",
    );
    expect(result.adjusted.shortTermCapitalGains).toBe(25_000); // untouched
    expect(result.adjusted.longTermCapitalGains).toBe(-10_000); // unabsorbed
    expect(result.newCarryforwards).toEqual([{ lossType: "LTCL", amount: 10_000 }]);
  });

  it("a speculative business loss does NOT reduce non-speculative business income — asymmetric rule", () => {
    const result = applySetOffAndCarryforward(
      { ...zero, speculativeIncome: -5_000, nonSpeculativeIncome: 20_000 },
      [],
      "2026-27",
    );
    expect(result.adjusted.nonSpeculativeIncome).toBe(20_000); // untouched
    expect(result.adjusted.speculativeIncome).toBe(-5_000); // unabsorbed
    expect(result.newCarryforwards).toEqual([{ lossType: "SPECULATIVE", amount: 5_000 }]);
  });

  it("a fully-absorbed loss produces no new carryforward", () => {
    const result = applySetOffAndCarryforward(
      { ...zero, speculativeIncome: 100_000, nonSpeculativeIncome: -40_000 },
      [],
      "2026-27",
    );
    expect(result.newCarryforwards).toEqual([]);
  });

  it("a partially-absorbed loss carries forward only the unabsorbed remainder", () => {
    const result = applySetOffAndCarryforward(
      { ...zero, speculativeIncome: 10_000, nonSpeculativeIncome: -40_000 },
      [],
      "2026-27",
    );
    expect(result.adjusted.speculativeIncome).toBe(0);
    expect(result.newCarryforwards).toEqual([{ lossType: "NON_SPECULATIVE", amount: 30_000 }]);
  });

  it("with no offsetting gain available, the full loss carries forward", () => {
    const result = applySetOffAndCarryforward({ ...zero, shortTermCapitalGains: -15_000 }, [], "2026-27");
    expect(result.newCarryforwards).toEqual([{ lossType: "STCL", amount: 15_000 }]);
  });

  it("multiple simultaneous losses and gains all resolve correctly in one pass", () => {
    const result = applySetOffAndCarryforward(
      {
        speculativeIncome: -2_000,
        nonSpeculativeIncome: 50_000,
        shortTermCapitalGains: -8_000,
        longTermCapitalGains: 30_000,
      },
      [],
      "2026-27",
    );
    // speculative loss can't touch non-speculative gain (asymmetric) -> unabsorbed
    expect(result.adjusted.speculativeIncome).toBe(-2_000);
    expect(result.adjusted.nonSpeculativeIncome).toBe(50_000);
    // STCL -> LTCG is allowed
    expect(result.adjusted.shortTermCapitalGains).toBe(0);
    expect(result.adjusted.longTermCapitalGains).toBe(22_000);
    expect(result.newCarryforwards).toEqual([{ lossType: "SPECULATIVE", amount: 2_000 }]);
  });
});

describe("applySetOffAndCarryforward — prior-year carryforward consumption", () => {
  const zero = { speculativeIncome: 0, nonSpeculativeIncome: 0, shortTermCapitalGains: 0, longTermCapitalGains: 0 };

  function stclCarryforward(overrides: Partial<CarriedForwardLoss> = {}): CarriedForwardLoss {
    return { id: "cf1", lossType: "STCL", remainingAmount: 10_000, incurredAssessmentYear: "2025-26", ...overrides };
  }

  it("applies an available prior-year STCL carryforward against this year's LTCG", () => {
    const cf = stclCarryforward();
    const result = applySetOffAndCarryforward({ ...zero, longTermCapitalGains: 30_000 }, [cf], "2026-27");

    expect(result.adjusted.longTermCapitalGains).toBe(20_000);
    expect(result.consumedCarryforwards).toEqual([{ carryforwardId: "cf1", consumedAmount: 10_000 }]);
  });

  it("mutates the input carryforward's remainingAmount — callers persist this directly", () => {
    const cf = stclCarryforward({ remainingAmount: 10_000 });
    applySetOffAndCarryforward({ ...zero, longTermCapitalGains: 30_000 }, [cf], "2026-27");
    expect(cf.remainingAmount).toBe(0);
  });

  it("does NOT apply an expired carryforward", () => {
    const cf = stclCarryforward({ incurredAssessmentYear: "2010-11" }); // 16 years before 2026-27, way past 8
    const result = applySetOffAndCarryforward({ ...zero, longTermCapitalGains: 30_000 }, [cf], "2026-27");

    expect(result.adjusted.longTermCapitalGains).toBe(30_000);
    expect(result.consumedCarryforwards).toEqual([]);
  });

  it("does NOT apply an LTCL carryforward against STCG — the same asymmetric rule holds via carryforward too", () => {
    const cf = stclCarryforward({ lossType: "LTCL" });
    const result = applySetOffAndCarryforward({ ...zero, shortTermCapitalGains: 30_000 }, [cf], "2026-27");

    expect(result.adjusted.shortTermCapitalGains).toBe(30_000);
    expect(result.consumedCarryforwards).toEqual([]);
  });

  it("only partially consumes a carryforward larger than the available gain", () => {
    const cf = stclCarryforward({ remainingAmount: 50_000 });
    const result = applySetOffAndCarryforward({ ...zero, longTermCapitalGains: 20_000 }, [cf], "2026-27");

    expect(result.adjusted.longTermCapitalGains).toBe(0);
    expect(result.consumedCarryforwards).toEqual([{ carryforwardId: "cf1", consumedAmount: 20_000 }]);
    expect(cf.remainingAmount).toBe(30_000);
  });

  it("consumes the EARLIEST-expiring vintage first when multiple compatible carryforwards exist", () => {
    const older = stclCarryforward({ id: "older", incurredAssessmentYear: "2023-24", remainingAmount: 5_000 });
    const newer = stclCarryforward({ id: "newer", incurredAssessmentYear: "2025-26", remainingAmount: 5_000 });
    // Deliberately passed in reverse (newer first) — ordering in the
    // result must come from the function's own policy, not input order.
    const result = applySetOffAndCarryforward(
      { ...zero, longTermCapitalGains: 6_000 },
      [newer, older],
      "2026-27",
    );

    expect(result.consumedCarryforwards).toEqual([
      { carryforwardId: "older", consumedAmount: 5_000 },
      { carryforwardId: "newer", consumedAmount: 1_000 },
    ]);
  });

  it("a non-speculative carryforward applies to speculative income first, then non-speculative with the remainder", () => {
    const cf: CarriedForwardLoss = {
      id: "cf-nonspec",
      lossType: "NON_SPECULATIVE",
      remainingAmount: 15_000,
      incurredAssessmentYear: "2025-26",
    };
    const result = applySetOffAndCarryforward(
      { ...zero, speculativeIncome: 5_000, nonSpeculativeIncome: 20_000 },
      [cf],
      "2026-27",
    );

    expect(result.adjusted.speculativeIncome).toBe(0);
    expect(result.adjusted.nonSpeculativeIncome).toBe(10_000); // 20,000 - remaining 10,000 of the 15,000 cf
    expect(result.consumedCarryforwards).toEqual([{ carryforwardId: "cf-nonspec", consumedAmount: 15_000 }]);
  });

  it("same-year set-off happens BEFORE carryforward consumption — a same-year loss is used first, sparing older carryforwards from being consumed unnecessarily", () => {
    const cf = stclCarryforward({ remainingAmount: 10_000 });
    const result = applySetOffAndCarryforward(
      { ...zero, shortTermCapitalGains: -3_000, longTermCapitalGains: 10_000 },
      [cf],
      "2026-27",
    );

    // Same-year STCL (3,000) absorbed into LTCG first, leaving 7,000 of
    // LTCG for the carryforward to (partially) absorb.
    expect(result.adjusted.longTermCapitalGains).toBe(0);
    expect(result.consumedCarryforwards).toEqual([{ carryforwardId: "cf1", consumedAmount: 7_000 }]);
    expect(cf.remainingAmount).toBe(3_000);
  });

  it("ignores a carryforward that's already fully exhausted (remainingAmount 0)", () => {
    const cf = stclCarryforward({ remainingAmount: 0 });
    const result = applySetOffAndCarryforward({ ...zero, longTermCapitalGains: 20_000 }, [cf], "2026-27");
    expect(result.adjusted.longTermCapitalGains).toBe(20_000);
    expect(result.consumedCarryforwards).toEqual([]);
  });
});
