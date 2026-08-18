import { generateRecoveryCodes } from "./recovery-codes";

describe("generateRecoveryCodes", () => {
  it("generates the requested number of codes", () => {
    expect(generateRecoveryCodes(10)).toHaveLength(10);
    expect(generateRecoveryCodes(4)).toHaveLength(4);
  });

  it("formats codes as XXXXX-XXXXX", () => {
    for (const code of generateRecoveryCodes(20)) {
      expect(code).toMatch(/^[0-9A-F]{5}-[0-9A-F]{5}$/);
    }
  });

  it("does not repeat codes within a batch", () => {
    const codes = generateRecoveryCodes(50);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
