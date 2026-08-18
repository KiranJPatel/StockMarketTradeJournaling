module.exports = {
  moduleFileExtensions: ["js", "json", "ts"],
  rootDir: ".",
  testRegex: ".*\\.spec\\.ts$",
  transform: {
    "^.+\\.(t|j)s$": "ts-jest",
  },
  collectCoverageFrom: ["src/**/*.(t|j)s"],
  coveragePathIgnorePatterns: [
    "\\.module\\.ts$",
    "main\\.ts$",
    "\\.dto\\.ts$",
  ],
  coverageDirectory: "./coverage",
  testEnvironment: "node",
  // Automatically restores every jest.spyOn/jest.fn mock (including
  // jest.spyOn(Date, "now") — see redis-rate-limit.guard.spec.ts's
  // "refills over time" test) before EACH test, on top of whatever
  // individual afterEach hooks already do. General defensive hygiene —
  // NOT a fix for any specific bug (an intermittent failure in
  // outbox-dispatcher.integration.spec.ts was initially suspected to be
  // a leaked Date.now spy and this setting was added to test that
  // theory; it wasn't the cause — see that spec file's own
  // beforeAll comment for the actual root cause and fix. Left enabled
  // regardless, since restoring mocks between tests is good practice on
  // its own merits).
  restoreMocks: true,
  moduleNameMapper: {
    "^@core/(.*)$": "<rootDir>/src/$1",
    "^@stock-journal/shared$": "<rootDir>/../../packages/shared/src/index.ts",
  },
};
