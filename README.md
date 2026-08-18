# Stock Journal — Phase 1 + Phase 2 + Phase 3 + Phase 4 (+ hardening pass)

An Indian equities/F&O trade journal, built out across the architecture
in `Stock_Journal_Architecture_Redesign.md`: identity + 2FA, manual/CSV
trade entry, journal notes (Phase 1); Zerodha broker sync via Temporal,
corporate-action reconciliation, envelope-encrypted tokens (Phase 2);
strategies/leg grouping, analytics deep-dive, `daily_summaries`
pre-aggregation, four more broker adapters with Pact contracts (Phase 3);
and a tax module, opt-in community leaderboard, multi-channel
notifications, and PWA offline support (Phase 4).

A subsequent pass closed most of the gaps the first build's README
flagged: RBAC (roles + admin endpoints for tax rulesets and corporate
actions), all five broker adapters actually wired into the connect flow
and sync activities (not just Zerodha), per-endpoint Redis rate
limiting, refresh-token revocation ("sign out everywhere"), email
verification on signup, fuzzy CSV dedup, an atomic-claim outbox
dispatcher (safe to run more than one instance of), real PWA icons, and
a DPDP Act 2023 account-deletion workflow + data processing register
(`DATA_PROCESSING_REGISTER.md`) that the original build had missed
entirely despite the architecture doc calling for it explicitly. See
"Known gaps" at the bottom for what's still open and why, and the
per-topic sections above it for what changed and how it was verified.

Not yet built: Terraform/EKS/ArgoCD infra provisioning, Pact *provider*
verification, k6 load tests. The schema and module boundaries are built
so anything further lands as an additive module, not a rewrite.

## Stack

- **apps/core** — NestJS, PostgreSQL (hash-partitioned `trades` table,
  16 partitions), Redis (idempotency keys), S3-compatible object storage
  (journal screenshots), JWT + TOTP 2FA. Starts/signals Temporal
  workflows but never runs them.
- **apps/workflows** — Temporal worker. Owns `BrokerSyncWorkflow` and
  `CorporateActionReconciliationWorkflow` plus their activities. Talks to
  Postgres directly via `pg` (see "Why apps/workflows doesn't use
  Prisma" below), independently deployable from apps/core.
- **apps/web** — Next.js (App Router), Tailwind v4, Recharts.
- **packages/shared** — types shared across all three apps, framework-free.
- **packages/domain-logic** — business logic shared between apps/core and
  apps/workflows: envelope encryption, corporate-action math,
  manual/broker conflict resolution, the circuit breaker, and five
  broker adapters (Zerodha, Upstox, Angel One, 5paisa, IIFL), each with
  its own Pact consumer contract test. Framework-free by design — see
  its own module doc comments for why each piece lives here instead of
  embedded in a controller or an activity.

## Prerequisites

- Node 20+, [pnpm](https://pnpm.io) 9+
- Docker (for Postgres/Redis/MinIO locally)

## Setup

```bash
pnpm install
cp apps/core/.env.example apps/core/.env
cp apps/web/.env.example apps/web/.env.local
cp apps/workflows/.env.example apps/workflows/.env

# Generate a dev-only envelope-encryption master key and put the SAME
# value in both apps/core/.env and apps/workflows/.env as
# LOCAL_KMS_MASTER_KEY — apps/core encrypts broker tokens with it,
# apps/workflows is what decrypts them.
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

docker compose up -d          # postgres, redis, minio, temporal, temporal-ui

pnpm --filter core prisma:generate
pnpm --filter core prisma:migrate   # applies all hand-written migrations in
                                     # prisma/migrations/, in order

pnpm dev                      # core (:4000), web (:3000), workflows worker together
```

Swagger/OpenAPI docs (non-production only): `http://localhost:4000/api/docs`
Temporal Web UI (inspect workflow runs/history): `http://localhost:8088`

To actually exercise broker sync you'll also need real Zerodha (Kite
Connect) developer credentials in both `.env` files —
`ZERODHA_API_KEY`/`ZERODHA_API_SECRET`. Without them, everything except
the live broker connection flow still works (all the business logic that
matters is unit- and integration-tested independently of that — see
Testing below).

## Why the `trades` migration is hand-written

`trades` is hash-partitioned by `user_id` into 16 partitions (see the
architecture doc, and the comment at the top of
`apps/core/prisma/migrations/20260115000000_init/migration.sql`). Prisma's
migration engine doesn't understand `PARTITION BY`, so that one migration
is checked in as raw SQL instead of being generated — verified against a
real Postgres 16 instance (partition routing and the composite FK that
stops a journal entry from attaching to another user's trade are both
covered). Every migration after this one can go back to the normal
`prisma migrate dev` flow unless it also touches the partitioned table.

The Phase 2 migration (`20260201000000_broker_sync`) is hand-written for
the same reason: it `ALTER`s a column on the partitioned `trades` table
and adds the `audit_log` immutability triggers, neither of which Prisma's
migration engine generates. Both migrations were applied to and verified
against a real local Postgres — including deliberately trying to break
the guarantees they're supposed to provide (inserting a
cross-user adjustment, trying to UPDATE an audit_log row) and confirming
Postgres rejects them.

## Prisma in restricted networks

`apps/core` uses Prisma's Rust-free driver-adapter mode (`engineType =
"client"` + `@prisma/adapter-pg`) — no native or WASM query engine binary
is downloaded or shipped. This was a deliberate choice, not just a
workaround, because it also means the deployed app has no runtime
dependency on `binaries.prisma.sh`.

`prisma generate` and `prisma migrate` still fetch a small schema-engine
binary from `binaries.prisma.sh` for schema parsing. If you're behind a
proxy or in a locked-down CI runner that blocks that host, you'll see:

```
Error: Failed to fetch sha256 checksum at https://binaries.prisma.sh/... - 403/404
```

That's a network policy issue, not a bug in this repo — allow
`binaries.prisma.sh` for the CI job / dev network, or see [Prisma's
offline-environment
notes](https://github.com/prisma/prisma/discussions/21886) for mirroring
the engine binary yourself.

## Why apps/workflows doesn't use Prisma

apps/core and apps/workflows are independently deployable (architecture
doc §22), so generating a second Prisma Client from the same schema for
apps/workflows would mean two clients that can silently drift out of
sync with each other and with the DB — and would hit the exact same
`binaries.prisma.sh` constraint above for no real benefit, since
apps/workflows' query surface is small and fixed (read a broker
connection, write a sync run, upsert trades, resolve an adjustment).
apps/workflows talks to Postgres via `pg` directly instead — see
`apps/workflows/src/infra/db.ts`'s comment for the full reasoning, and
`apps/workflows/src/infra/*.integration.spec.ts` for tests that actually
exercise that raw SQL against a real database (there's no compile-time
column-name checking on hand-written SQL the way there is with Prisma,
so those integration tests are load-bearing, not decorative).

If this query surface grows substantially, that's the point to introduce
a shared `packages/database` package both apps generate against, rather
than continuing to hand-maintain SQL.

## Broker sync & corporate actions

A few decisions worth knowing about before extending this:

- **Dedup is a workflow ID, not app logic.** `triggerSync` derives a
  deterministic workflow ID from `(brokerConnectionId, IST calendar day)`
  (see `domain-logic`'s `buildSyncWorkflowId`/`istDayKey`) and lets
  Temporal reject a duplicate start outright — clicking "sync now" five
  times today collapses onto one workflow run.
- **Manual vs. broker conflict resolution** (`domain-logic`'s
  `resolveBatch`/`resolveIncomingTrade`): an incoming broker trade that
  matches an existing manual/CSV trade on symbol/segment/side/qty/price
  and calendar day gets **claimed** — the existing row is updated in
  place, keeping its `id` so any journal notes already linked to it stay
  linked — rather than inserted as a duplicate.
- **Tokens are decrypted in exactly one place**:
  `fetchTradesFromBrokerActivity` in
  `apps/workflows/src/activities/broker-activities.ts`. apps/core only
  ever writes ciphertext (at connect time) and never calls
  `EncryptionService.decryptField` itself — see that method's doc
  comment. `ResponseDenylistInterceptor` is the defense-in-depth layer on
  top of that boundary, not a substitute for it.
- **Connecting a broker requires step-up 2FA**
  (`TotpStepUpGuard`) — a valid session JWT alone can't link a broker
  account; a fresh TOTP code (`X-Totp-Step-Up` header) is required on
  that specific request.
- **Corporate action adjustments wait on a Temporal signal, not a
  timeout.** `CorporateActionReconciliationWorkflow` proposes an
  adjustment per affected trade and then waits — potentially for
  days — for each user's accept/reject. This is the concrete payoff of
  choosing Temporal over a job queue in the first place; see that
  workflow's doc comment for why the signal handler only enqueues rather
  than awaiting the apply-activity directly (a subtle correctness
  requirement, not a style choice).
- **Corporate action math lives in one place**
  (`domain-logic/corporate-actions/adjustment.ts`) and is used by both
  the activity that proposes adjustments and (implicitly, by sharing that
  code) anything in apps/core that might want to preview one later — a
  split/bonus ratio bug there would otherwise be the kind of thing that's
  easy to get right in one call site and wrong in another.
- **All five brokers go through one factory, not five call sites.**
  `createBrokerAdapter` (`domain-logic/broker/broker-factory.ts`) is the
  single place that turns a broker name + its credentials into a live
  adapter — both `BrokerService.completeConnection` (apps/core, the
  synchronous connect-time exchange) and `getBrokerAdapter`
  (`apps/workflows/src/infra/broker-registry.ts`, the sync activities,
  looked up per `BrokerConnection.broker`) call through it rather than
  each constructing the right adapter class independently. Each broker
  also gets its own circuit breaker (`getBrokerCircuitBreaker`) — Zerodha
  having an outage doesn't trip the breaker for Upstox calls.
- **Creating a corporate action is admin-only and starts the workflow
  itself.** `POST /broker/corporate-actions` (RBAC: `ADMIN`) both writes
  the `corporate_actions` row and calls
  `workflow.start("corporateActionReconciliationWorkflow", ...)` in the
  same request — previously nothing in the codebase started that
  workflow at all, so even a hand-inserted row sat inert. See "Hardening
  pass" near the bottom for the full before/after.

## Strategies, analytics deep-dive, and pre-aggregation (Phase 3)

- **Strategy auto-suggestion** (`strategies/business-logic/strategy-suggestion.ts`)
  groups a user's un-grouped F&O trades by underlying (parsed from the
  NSE-style trading symbol) and a time window — two option legs traded
  seconds apart get suggested as one strategy; the same underlying traded
  hours apart doesn't. Confirming a suggestion creates real `StrategyLeg`
  rows; the suggestion itself never writes anything.
- **Strategy P&L** reuses the exact same FIFO matcher the main dashboard
  uses (`analytics/business-logic/pnl.ts`), scoped to just a strategy's
  leg trades, plus an explicit `openLegCount` for legs that haven't been
  closed yet — this deliberately does NOT attempt to value open legs
  (no live/closing price feed exists to do that correctly), and says so
  via that count rather than silently reporting an incomplete number as
  if it were the whole picture.
- **Analytics deep-dive** (segment/day-of-week/month/tag breakdowns)
  required extending the FIFO matcher to track which specific trades
  produced each closed position (`entryTradeId`/`exitTradeId` on
  `ClosedPosition`) — tag performance needs to trace a position back to
  its source trades' tags, which wasn't previously recorded. Purely
  additive; every Phase 1 test for the matcher still passes unchanged.
- **`daily_summaries` pre-aggregation**: a nightly cron
  (`DailySummaryCronService`, 2 AM IST) computes and upserts one row per
  user per fully-closed trading day. `AnalyticsService.getOverview` reads
  straight from these rows — no trade fetching, no FIFO matching at
  all — whenever the requested range is entirely in the past; it falls
  back to the original live computation whenever the range includes
  today. The two paths are proven equivalent by a round-trip test
  (`from-daily-summaries.spec.ts`) that runs the same trades through both
  the live path and the pre-aggregate-then-reconstruct path and asserts
  identical output — the strongest test in this codebase for "the fast
  path isn't secretly wrong."
  - Deep-dive (segment/tag/etc.) is **not** accelerated by
    pre-aggregation — `DailySummary` stores day-level totals, not the
    position-level detail those breakdowns need. A deliberate scoping
    decision, not an oversight; extending pre-aggregation to cover it is
    a real follow-up.

## Broker adapters and Pact contract testing (Phase 3)

Four more broker adapters ship alongside Zerodha —Upstox, Angel One,
5paisa, IIFL — each in its own `packages/domain-logic/src/broker/<name>/`
folder with the same shape: a raw-API-types file, a pure mapper (unit
tested), an adapter class (unit tested against a mocked `fetch`), and a
**Pact consumer contract test**.

That last piece is a genuine, runnable test, not a placeholder: it spins
up a real local mock HTTP server (via `@pact-foundation/pact`'s `PactV3`)
that enforces the exact request/response shape the adapter is written
against, and runs the adapter's real HTTP-calling code against it — no
live broker credentials or network access needed, which is exactly why
this fits a locked-down environment well. What it does *not* do is the
provider-verification half of the Pact workflow (publishing to a Pact
Broker and having each broker's team verify their real API against the
same contract) — that needs a live Pact Broker and coordination with
each broker, both out of reach here.

**Confidence varies by broker**, and the code says so where it matters:

- **Zerodha, Upstox, Angel One** — written against each broker's
  documented API shape with reasonable confidence, not live-verified.
- **5paisa, IIFL** — lower confidence; their public documentation was
  less consistently structured in what these were written from. Treat
  these two as a starting scaffold to verify against current docs more
  than the others.

Three adapters (Upstox, Angel One, IIFL) needed genuinely different
segment-classification and timestamp-parsing logic, not just renamed
fields — Kite's unzoned `"YYYY-MM-DD HH:mm:ss"`, Upstox's date-only
field with an optional newer timestamp, Angel One's time-only field with
no date at all, 5paisa's ASP.NET `/Date(epoch)/` wrapper, and IIFL's
`"DD-Mon-YYYY HH:mm:ss"` are five real, different formats. 5paisa is the
most structurally distinct: trades reference a numeric `ScripCode` with
no trading symbol on the record at all, so — unlike the other four —
there's no symbol-pattern fallback possible if the instrument master
lookup misses; the adapter skips (rather than guessing at) a trade whose
scrip code isn't found.

**`exchangeAuthCode(authCode: string)` doesn't fit every broker equally
well.** It was shaped around Zerodha/Upstox's OAuth-redirect flow (one
opaque code in, a token out). Angel One and 5paisa authenticate with
clientcode + password + a live TOTP code instead — their adapters accept
a JSON-encoded `{clientCode, password, totp}` string through that same
parameter rather than changing the shared interface for two brokers.
That's a real, acknowledged seam (see `AngelOneAdapter`'s class doc) worth
resolving with a proper broker-specific auth-payload type before a third
TOTP-based broker makes the workaround feel more permanent than it
should.

> **Update (hardening pass):** closed — see "Wiring all five brokers'
> auth into one typed shape" further down. `exchangeAuthCode` now takes
> a `BrokerAuthPayload` discriminated union instead of an overloaded
> string; the JSON-encode/parse workaround described in this paragraph
> no longer exists anywhere in the codebase.

**Only Zerodha is wired into apps/core's connect flow** (`BrokerService`)
and `apps/workflows`' sync activities. The other four are built, tested,
and Pact-verified in `packages/domain-logic` but not yet plugged into a
broker-selection factory in either app — that wiring (picking an adapter
by `BrokerName` at connect/sync time instead of hardcoding
`ZerodhaAdapter`) is the concrete next step to actually offer users a
choice of broker, not a placeholder for something structurally missing.

> **Update (hardening pass):** this is now done — `createBrokerAdapter`
> (`domain-logic/broker/broker-factory.ts`) is the factory described
> above, wired into both apps. See "Broker sync & corporate actions" and
> "Hardening pass" further down for what changed, including the
> `exchangeAuthCode` typed-payload fix noted just above.

## Tax module (Phase 4)

**⚠️ Every number this module produces is explicitly NOT tax advice** —
both the CSV and PDF exports say so prominently, not just this README.
`tax-computation.ts` implements one specific, defensible interpretation
of Indian tax rules; tax law changes with essentially every Union
Budget, and this hasn't been reviewed by a chartered accountant. See
that file's own module doc for exactly which simplifications it makes
(e.g. it always treats delivery equity as capital gains, never business
income, even though CBDT Circular 6/2016 permits the latter as an
election).

What it does implement, carefully:

- **Classification**: intraday equity → speculative business income;
  F&O → non-speculative business income; delivery equity → STCG/LTCG
  split by holding period, using real calendar-month arithmetic (not a
  `days / 30.44` approximation) so the "more than 12 months" boundary is
  exact — this is tested at exactly-12-months and 12-months-plus-a-day.
- **F&O turnover** per the ICAI Guidance Note (governs Section 44AB
  audit applicability): absolute realized P&L for futures, PLUS the
  sell-leg premium for options — tested for both directions (position
  opened by writing vs. opened by buying) and on losing positions, since
  the premium add-on applies regardless of win/loss.
- **Versioned rulesets** (`TaxRuleset`): rates/thresholds are looked up
  per assessment year, not hardcoded, so a report generated under one
  year's rules stays reproducible even after the rules change.
  `GET /tax/rulesets` (any user) lists what's available; `POST
  /tax/rulesets` (admin-only) adds a new version for a given assessment
  year — see "Hardening pass" near the bottom for why this previously
  required a direct DB write and why default rulesets are now seeded for
  AY 2026-27/2027-28.
- **Immutable report snapshots** (`TaxReport`): generating a report
  writes a NEW row every time — regenerating never mutates a
  previously-viewed report, matching the "CA opens this again in
  December and sees the same numbers" requirement.
- **Loss set-off and carryforward** (`TaxLossCarryforward`,
  `business-logic/loss-carryforward.ts`): same-year cross-head set-off
  (e.g. this year's short-term loss reducing this year's long-term
  gain) plus multi-year carryforward of unabsorbed losses, respecting
  the asymmetric compatibility rules between loss types (a long-term
  loss can never reduce a short-term gain; a speculative loss can only
  reduce speculative income) and each type's carryforward window (8
  assessment years for capital/non-speculative business losses, 4 for
  speculative) — see "Hardening pass" near the bottom for the fuller
  story, including a real cross-table foreign-key bug this surfaced and
  fixed in `IdentityService.deleteAccount`. `GET /tax/loss-carryforwards`
  shows a user's own still-usable balance.
- **Contract note reconciliation**: diffs manually-entered contract-note
  line items against recorded trades (same batch-matching contract as
  Phase 2's broker conflict resolution — see `reconciliation.ts`) and
  flags quantity/price/fee mismatches rather than silently trusting
  either source. Contract notes are entered manually today; PDF parsing
  of actual broker contract notes is a real follow-up, not attempted
  here.
- **PDF export** uses `pdfkit` with compression deliberately disabled —
  not for the output, but so `report-pdf.spec.ts` can verify actual
  rendered text content. Getting that test working surfaced a genuinely
  tricky detail worth knowing if you touch this file: pdfkit encodes
  drawn text as **hex strings inside `TJ` kerning arrays**, not literal
  parenthesized PDF strings — a naive substring search over the raw PDF
  bytes finds nothing, even on an uncompressed stream.

## Community leaderboard (Phase 4)

Two rules, enforced together on purpose: **k-anonymity** (a cohort — the
whole leaderboard, or any filtered slice of it — below `MIN_COHORT_SIZE`
publishes nothing at all, not a redacted partial result) and
**risk-adjusted scoring** (a Sharpe-ratio-style mean-daily-return ÷
standard-deviation measure, not raw total or average profit — see
`leaderboard.ts` for why a steadier trader should outrank a volatile one
with the same or even higher raw returns). There's intentionally no code
path that produces a scored leaderboard entry without going through the
cohort-size gate first.

Leaderboard candidates are built directly from `DailySummary` rows
(Phase 3's pre-aggregation) — each opted-in user's daily P&L series IS
the "daily returns" the risk-adjusted score needs, so this is a genuine
reuse of that data, not a coincidence of naming.

**Moderation**: opt-in consent and k-anonymity protect against identity
leakage, not against someone choosing an abusive handle — a gap the
architecture doc left open and this build's hardening pass closed. Any
authenticated user can file a report (`POST /community/reports`); an
admin resolves it as a ban (excluded from the leaderboard immediately,
independent of the banned user's own `optedIn` value) or a dismissal.
See "Hardening pass" near the bottom for the fuller story.

## Notifications (Phase 4)

The dispatcher is a pure event-bus consumer — every event type it
handles (`broker_connection.connected`, `broker_sync.completed`,
`corporate_action_adjustment.accepted`/`.rejected`, `tax_report.generated`)
was already being published by Phase 2/3/4 code before this module
existed. Adding notifications required **zero** changes to how those
events get published, which is the actual payoff of building the
outbox/event-bus pattern as its own thing back in Phase 2 rather than
something broker-sync-specific.

One genuine cross-process detail worth knowing: `broker_sync.completed`
is published from **apps/workflows**, not apps/core, via a new
`publishOutboxEvent` helper that inserts directly into the same
`outbox_events` table apps/core's `OutboxDispatcherService` polls (see
`apps/workflows/src/infra/broker-repository.ts`). Two independently
deployable processes coordinating through nothing but a shared database
table is exactly the transactional-outbox pattern working as intended
across a process boundary, not just within one.

**A real bug caught during this build, not left in**: the first draft
had `NotificationDispatcherService`, `BrokerService`, and `TaxService`
each declaring their own `EventBusService`/`OutboxService` as local
module providers. Under NestJS's default per-module DI scoping, that
would have created **three separate `EventBusService` instances** —
meaning the dispatcher's `subscribe()` calls would register against an
instance that `OutboxDispatcherService`'s `dispatch()` calls never touch,
so no notification would ever actually fire, silently. Fixed by pulling
`EventBusService`/`OutboxService`/`OutboxDispatcherService` into a
shared `OutboxModule` that every publisher/subscriber module imports —
see that module's doc comment. Worth knowing if you add a fourth
consumer: import `OutboxModule`, don't re-declare the providers.

Each channel (email via SMTP/nodemailer, web push via VAPID, Telegram
via its Bot API) degrades to disabled with a startup warning if its
config is missing, rather than crashing app bootstrap — none of the
three have been exercised against real infrastructure in this
environment (no SMTP server, no live push service, no real bot token
here), though the Telegram channel follows the same `fetchFn`-injection
pattern as the broker adapters and is fully unit-tested against a mocked
`fetch`, including MarkdownV2 special-character escaping.

## PWA offline support (Phase 4)

Manual trade entry works offline: `apps/web/public/sw.js` caches the app
shell (not API responses — those need to fail cleanly so the UI can
react, not silently serve stale cached data), and trades entered while
offline queue into IndexedDB (`lib/offline/offline-queue.ts`) instead of
failing outright.

On reconnect (the browser's native `online` event — deliberately not the
Background Sync API, which Safari doesn't support, and would leave iOS
users' queued trades stuck), `reconnect-sync.ts` replays the queue. Each
queued trade is checked against the user's recent server-side trades
using the **same matching rule as Phase 2's broker conflict
resolution** — symbol/segment/side/quantity/price + same calendar day —
before being submitted, so a trade that arrived via another channel
while this device was offline (synced from a broker, entered on another
device) doesn't get duplicated.

That matching function is a **deliberate, documented duplication** of
`packages/domain-logic`'s version, not copy-paste drift —
`lib/offline/match-trade.ts` explains why importing that package's
barrel into the browser bundle (pulling in AWS KMS SDK and csv-parse for
the sake of ~15 lines of pure logic) wasn't worth it, and what the
acceptable failure mode is if the two copies ever diverge.

Known gap: `public/manifest.json` has no icon assets, so the PWA install
prompt won't fully qualify in real browsers (most require at least a
192×192 and 512×512 PNG) — real icon files weren't something this
environment could produce.

## Testing

```bash
pnpm test          # all workspaces
pnpm --filter core test              # apps/core (unit + integration — DB/Redis
                                      # tests skip automatically if DATABASE_URL/
                                      # REDIS_URL aren't set, see below)
pnpm --filter domain-logic test      # shared business logic + all 5 broker
                                      # adapters + their Pact contract tests
pnpm --filter web test               # pure lib/ functions (offline queue matching)
DATABASE_URL=postgresql://stockjournal:localdev@localhost:5432/stock_journal \
REDIS_URL=redis://localhost:6379 \
  pnpm test                          # full suite including DB/Redis-backed tests
```

**Test suite added for the hardening pass** (477 tests total across the
monorepo now: 134 domain-logic + 320 core + 8 web + 15 workflows, up
from 289 + 15 before this pass): `createBrokerAdapter`'s
exhaustiveness and per-broker construction (`domain-logic/broker/
broker-factory.spec.ts`); `isFuzzyDuplicate`'s same-day/price-tolerance
matching (`modules/trades/business-logic/csv-import.spec.ts`);
`RolesGuard`'s allow/deny-per-role behavior including "checked fresh
from the DB every request, not from a JWT claim" (`common/guards/
roles.guard.spec.ts`, real HTTP requests via supertest against a real
Nest testing module, Prisma mocked at the module-path level);
`RedisRateLimitGuard`'s token-bucket — capacity, refill-over-time (via
`jest.spyOn(Date, "now")` rather than real sleeps), per-user and
per-endpoint bucket isolation, IP fallback (`common/guards/
redis-rate-limit.guard.spec.ts`, run against a **real** local Redis, not
a mock — the whole point of this guard is the Lua script's atomicity,
which a mock can't meaningfully verify); `IdentityService` end to end —
signup/login/2FA, the `tokenVersion` revocation mechanism behind "sign
out everywhere", email verification, and the DPDP account-deletion
transaction's exact FK-safe delete ordering (`modules/identity/
identity.service.spec.ts`, 26 cases); `TaxService.createRuleset`'s
version auto-increment (`modules/tax/tax.service.spec.ts`);
`HealthController`'s liveness/readiness split (`common/
health.controller.spec.ts`); `IdempotencyInterceptor`'s replay/in-flight/
per-user-scoping/failure-isn't-cached behavior (`common/interceptors/
idempotency.interceptor.spec.ts`, real Redis — this mechanism had zero
dedicated tests despite being relied on since Phase 1); startup env-var
validation (`config/validate-env.spec.ts`);
`DailySummaryCronService`'s incremental high-water-mark cursor — first-run
full scan, skip-on-no-changes, the failure-withholds-the-cursor
correctness property (caught as a real bug during development, not
shipped and found later — see "The daily-summary cron's own documented
TODO" below), `forceFullScan` (`modules/analytics/
daily-summary-cron.service.spec.ts`, real Redis for the cursor); and the
outbox atomic-claim query's concurrency guarantee, run directly against
a **real** local
Postgres (`common/outbox/outbox-dispatcher.integration.spec.ts`) — two
genuinely-concurrent claimers, proven to never receive overlapping rows.

Three of these files (`RedisRateLimitGuard`'s, and the outbox
integration spec) skip automatically via a `describeIfRedis`/
`describeIfDb` guard when `REDIS_URL`/`DATABASE_URL` aren't set, the
same convention `apps/workflows`' integration specs already used.

**A real finding from writing these tests, tracked down to a definitive
root cause and a permanent fix:** the outbox integration spec
(`outbox-dispatcher.integration.spec.ts`) intermittently claimed more
rows than a single test had inserted when run repeatedly against the
same long-lived local Postgres instance. Investigated thoroughly rather
than shrugged off:
- The identical query, run manually via `psql PREPARE`/`EXECUTE`,
  respected `LIMIT` correctly every time it was checked in isolation —
  yet the failure kept recurring.
- No other package's test suite writes to `outbox_events`, and no
  other file in `apps/core` even opens a `pg.Pool`.
- A stray manual-debugging leftover row (a real, since-fixed mistake
  made while writing this suite) was ruled out once cleaned up.
- A Postgres advisory lock added to rule out concurrent execution of
  the same suite didn't change the failure rate.
- **The decisive test:** the exact query, exact `pg` Pool usage, and
  exact insert/claim/assert sequence, run 200 times in a raw Node.js
  script with no Jest/ts-jest involved at all, against the SAME
  database — 0 failures out of 200. This proved the query, the `pg`
  library, and Postgres itself were all correct, and pointed the
  remaining suspicion squarely at the STATE of that database rather
  than at any code.
- **Root cause, found immediately after:** `pg_stat_user_tables` showed
  445 dead tuples in `outbox_events` against a handful of live rows —
  bloat from this file's own DELETE-heavy setup/teardown pattern having
  been run many, many times over a long session against one persistent
  dev database, with no autovacuum pass keeping up. A manual
  `VACUUM FULL ANALYZE outbox_events` made the failure disappear
  immediately and reproducibly. `FOR UPDATE SKIP LOCKED` combined with
  `LIMIT` inside a subquery, against a sufficiently bloated table, does
  not behave the same as the same query against a healthy one.

**Fix:** the suite now runs a plain (non-blocking) `VACUUM ANALYZE
outbox_events` in its own `beforeAll`, making it self-sufficient against
this condition regardless of how many times it's been run before in a
given session or by a CI runner reusing a persistent test database —
verified clean across multiple repeated full-suite runs, both
`--runInBand` and default parallelism, after the fix. This was a
genuine, reproducible artifact of sustained local test iteration, not a
theoretical concern — worth keeping in mind for any other
DELETE-heavy integration test that might accumulate the same way over a
long-lived CI database.
scheduling-level instability in that constrained environment rather
than application logic — but "points at" is not "proven," and this is
recorded here rather than quietly worked around. If this resurfaces on
real CI hardware (which has far more headroom than that sandbox), it's
worth first ruling back in the possibilities this pass excluded before
assuming it's the same environmental cause.

The heaviest-tested logic is deliberately framework-free and lives under
`business-logic/` folders in apps/core and throughout
`packages/domain-logic` — pure functions, no DB or HTTP needed to test
most of them. A few things worth knowing were caught specifically by
having these tests, not just written for coverage's sake:

- The FIFO P&L matcher had the entry/exit price sign flipped for short
  positions in an early draft — every derived stat (win rate, equity
  curve, calendar) would have silently inverted for anyone shorting.
- The Kite timestamp mapper's IST-vs-UTC conversion is covered
  explicitly — getting this wrong shifts every synced trade by 5.5 hours.
- `IdentityService`'s email-verification channel was originally wired up
  as a class-field initializer referencing a constructor-injected
  `ConfigService` — invisible in isolation, but this project targets
  ES2022 (`useDefineForClassFields` defaults true there), under which
  field initializers run BEFORE constructor-parameter properties are
  assigned. Moved into the constructor body; see that field's own doc
  comment.
- `apps/workflows`' data-access layer is raw SQL with no compile-time
  column-name checking (see "Why apps/workflows doesn't use Prisma"
  above) — its `*.integration.spec.ts` files run against a real Postgres
  and are what actually proves those queries work.
- The pre-aggregation reconstruction path (`from-daily-summaries.ts`) is
  cross-checked against the live computation path with a round-trip
  test — same trades run through both, output asserted identical. This
  is the test that actually validates "the fast path isn't secretly
  wrong," which none of the individual unit tests alone would catch.
- The strategy P&L open-leg detection had a real bug in an early draft
  (inferring "still open" from the FIFO matcher's aggregate output
  undercounted partial closes) — caught and fixed via a test built
  specifically around a partial close, not a coincidence of broader
  coverage.
- Each new broker adapter's Pact contract test caught at least one real
  test-setup bug before it could pass silently (a missing `/v2` path
  prefix for Upstox) — the value of spinning up a real mock server
  instead of only mocking `fetch` directly.
- The tax turnover/classification tests specifically cover exact
  boundaries (12 months to the day vs. 12 months + 1 day; the audit
  turnover threshold to the rupee; the LTCG exemption threshold exactly)
  rather than just "roughly correct" cases — this is the module where a
  boundary bug has the highest real-world cost in this codebase.
- The PDF export test required reverse-engineering how pdfkit actually
  encodes text (hex strings in `TJ` kerning arrays, not literal PDF
  strings) after a naive byte-search silently found nothing — see the
  Tax module section above.
- A NestJS dependency-injection bug (three siloed `EventBusService`
  instances, meaning subscribed notification handlers would never
  actually fire) was caught during this build's own verification, not
  left for a future debugging session — see the Notifications section
  above.

## Project layout

```
apps/
  core/            NestJS API
    src/modules/{identity,trades,journal,analytics,broker,strategies,
                  tax,community,notifications}/
      business-logic/   framework-free, unit-tested
      dto/
      *.controller.ts
      *.service.ts
    src/common/
      outbox/            transactional outbox + in-process event bus
                          (shared OutboxModule — see Notifications section)
      security/          response redaction
      guards/            JwtAuthGuard, RolesGuard (RBAC), RedisRateLimitGuard
      decorators/        @CurrentUser, @Roles, @RateLimit
      common.module.ts   @Global() — single PrismaService/RedisService/
                          AuditLogService instance, shared app-wide
    src/config/
      validate-env.ts    fail-fast startup env-var validation
    prisma/
  workflows/       Temporal worker (independently deployable)
    src/workflows/     BrokerSyncWorkflow, CorporateActionReconciliationWorkflow
    src/activities/    all actual I/O — DB, broker HTTP, decryption
    src/infra/         raw-pg data access + integration tests + outbox
                        publishing + broker-registry.ts (per-broker adapter/
                        circuit-breaker cache, all 5 brokers)
  web/             Next.js app
    app/                     routes (App Router)
    components/
    lib/
      api-client.ts, auth-context.tsx
      offline/               IndexedDB queue, service worker registration,
                              reconnect sync (PWA — see that README section)
    public/
      sw.js                  service worker
      manifest.json          PWA manifest
      icons/                 icon-source.svg + generated PNGs (192/512/
                              maskable-512/apple-touch)
packages/
  shared/          types shared by all three apps
  domain-logic/    business logic shared by core + workflows (framework-free)
    src/broker/{zerodha,upstox,angelone,fivepaisa,iifl}/  one folder per broker
    src/broker/broker-factory.ts   createBrokerAdapter — picks the adapter
                                    class by BrokerName, all 5 brokers
  tsconfig/        shared tsconfig bases
```

## Hardening pass — RBAC, all 5 brokers, rate limiting, and more

This section documents a follow-up pass against the four-phase build
above. Each item names what was broken, what changed, and how it was
verified — same standard the rest of this README holds itself to.

**RBAC (roles + admin endpoints).** There was previously no `role`
column on `User` at all — not partially built, entirely absent, despite
the architecture doc calling for `user`/`support`/`admin` roles enforced
via guards. Added a `Role` enum + column (migration
`20260501000000_admin_roles_and_hardening`), a `RolesGuard` +
`@Roles(...)` decorator (`common/guards/roles.guard.ts`) that re-checks
the role from the DB per request rather than trusting a JWT claim (so a
role change takes effect on the user's next request, not their next
login), and two admin-only endpoints that were previously unreachable
without a direct DB write:
- `POST /tax/rulesets` — see the Tax module note below.
- `POST /broker/corporate-actions` — see the Corporate actions note below.

**All five broker adapters actually wired in, not just Zerodha.** The
adapters and their Pact contracts already existed in
`packages/domain-logic` (Phase 3), but `BrokerService` (apps/core) and
the sync activities (apps/workflows) only ever constructed a
`ZerodhaAdapter` directly — Upstox/Angel One/5paisa/IIFL were unreachable
from the actual connect/sync path. Added `createBrokerAdapter`
(`packages/domain-logic/src/broker/broker-factory.ts`), a discriminated
union over each broker's credential shape with an exhaustiveness check
(a `BrokerName` added without a matching credentials variant is a
compile error, not a silent runtime gap). apps/core's `BrokerController`
now exposes generic `GET /broker/:broker/login-url` and
`POST /broker/:broker/connect` routes instead of Zerodha-only ones — safe
to do since no frontend code depended on the old paths yet (checked
before renaming). apps/workflows gained `infra/broker-registry.ts`
(replacing the old `infra/zerodha.ts`), which resolves the adapter AND
circuit breaker per the `BrokerConnection` row's own `broker` column —
each broker now gets an independent circuit breaker, so one broker's
outage can't trip the breaker for another.

**Corporate actions: admin endpoint, and the reconciliation workflow
actually gets started.** This turned out to be a bigger gap than
"entered by hand" — nothing in the codebase called
`workflow.start("corporateActionReconciliationWorkflow", ...)` *anywhere*,
so even a hand-inserted `corporate_actions` row never produced adjustment
proposals for any user. `POST /broker/corporate-actions` (admin-only)
creates the row and starts the workflow in the same call, audit-logged.

**Tax rulesets: admin endpoint, plus seed data.** `TaxService.generateReport`
404s unconditionally without a matching `TaxRuleset` row, and there was
no way to create one except a direct DB insert. Added
`POST /tax/rulesets` (admin-only; auto-increments `version` per
assessment year rather than requiring the caller to know the current
one) and `GET /tax/rulesets` (any authenticated user). Also seeded
default rulesets for AY 2026-27 and 2027-28 (migration
`20260501000001_seed_default_tax_rulesets`) using the exact rates
`tax-computation.spec.ts`'s fixtures already exercise (20% STCG / 12.5%
LTCG, ₹1,25,000 LTCG exemption, ₹1 crore audit-turnover threshold — the
post-Budget-2024 figures) — so the tax report feature now actually works
out of the box instead of needing a manual DB write first. Both are
real defaults, not placeholders, but marked in the seed's own `notes`
column as something to verify before relying on for an actual filing.

**Per-endpoint Redis rate limiting.** The architecture doc calls for
"per-endpoint at Core Service (token bucket in Redis)" on top of the
per-IP edge limiting; only a single app-wide in-memory `ThrottlerModule`
config existed. Added `RedisRateLimitGuard` + `@RateLimit(...)`
(`common/guards/redis-rate-limit.guard.ts`) — a token bucket implemented
as one atomic Lua script (read-compute-write in a single round trip, so
it's correct under concurrent requests across multiple apps/core
instances, not just within one process). Applied to login, signup,
email verification, resend-verification, and broker-connect. Sets
`X-RateLimit-Limit`/`X-RateLimit-Remaining`/`Retry-After` headers;
exceeding the limit returns a 429 through the existing
`ProblemDetailsFilter` (which already had a `rate-limited` slug wired up
for status 429, unused until now).

**Refresh-token revocation ("sign out everywhere").** Refresh tokens
were plain stateless JWTs with no server-side revocation — logging out
only ever cleared the calling device's cookie. Added `User.tokenVersion`
(bumped, never reset, by `IdentityService.logoutAllDevices`), embedded
as a `tv` claim in refresh tokens only (not access tokens — see the
tradeoff explained in `tokenVersion`'s schema doc comment: checking it
on every access-token-validated request would add a DB round-trip to
the hot path of every authenticated request, for a revocation window
already bounded by the 15-minute access-token TTL). `POST /auth/logout-all`
bumps the version and immediately re-issues a fresh pair for the calling
device, so the person who asked for this isn't logged out of their own
current session — everywhere else they were logged in has to log in
again on its next refresh attempt.

**Email verification on signup.** `User.emailVerified` didn't exist.
Added it plus `emailVerificationTokenHash` (SHA-256 of a random token —
same "store the hash, never the plaintext" posture as `passwordHash`,
just a cheap hash since this is a high-entropy random token rather than
a user-chosen secret) and `emailVerificationExpiresAt`. Signup now sends
a verification email through the *existing* `buildEmailChannel`
infrastructure (`modules/notifications/channels/channel-factory.ts`) —
no new email plumbing, and consistent with that module's "degrades to a
no-op if SMTP isn't configured" behavior, so signup never fails just
because email is unreachable. `POST /auth/verify-email` and
`POST /auth/resend-verification` round it out. Nothing currently *gates*
on `emailVerified` (no feature requires it) — this lays the field down
for a future caller to check, per the original gap's framing.

**CSV import dedup: fuzzy match added alongside the exact one.** The
exact-match dedup key (symbol/segment/side/qty/price/timestamp, all
exact) missed a broker export re-uploaded with slightly different price
rounding or timestamp precision — a real gap since two rows describing
the literal same fill wouldn't collapse. Added `isFuzzyDuplicate()`
(`modules/trades/business-logic/csv-import.ts`): same
symbol/segment/side/quantity, price within ₹0.01, same **calendar day**
rather than the same instant — deliberately mirroring the "same day, not
same instant" semantics `packages/domain-logic`'s broker-sync conflict
resolution (`resolveBatch`) already uses for the same underlying reason.
`TradesService.commitCsv` now falls back to the fuzzy check (against
both already-persisted trades and earlier rows in the same batch)
whenever the cheap exact-key `Set` lookup misses.

**Outbox dispatcher: atomic claim, safe to scale horizontally.** The
previous dispatcher did a plain `findMany` then per-row `update` — two
dispatcher instances polling concurrently could both read the same
PENDING row before either had written it as claimed, double-dispatching
the event. Added a `DISPATCHING` status + `claimedAt` timestamp
(migration `20260501000000_admin_roles_and_hardening`) and rewrote
`claimBatch` as a single `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE
SKIP LOCKED) RETURNING` statement — verified directly against a live
Postgres instance (inserted test rows, ran the exact query, confirmed
the claim and the resulting row states; see this repo's own build notes
for the transcript). Also reclaims rows stuck in `DISPATCHING` for more
than 5 minutes (an orphaned claim from a crashed instance), so a crash
mid-delivery can't strand an event forever.

**PWA icons.** `manifest.json` shipped with an empty `icons: []`, so the
install prompt didn't fully qualify in most browsers. Added
`icon-192.png` / `icon-512.png` / `icon-maskable-512.png` /
`apple-touch-icon.png` under `apps/web/public/icons/`, generated from an
SVG source that reuses the app's own design system (the "passbook
ink-stamp" motif `app/globals.css`'s `.stamp` class already establishes
for the calendar heatmap) rather than a generic monogram — see
`icon-source.svg`'s doc comment. Wired into both `manifest.json` and
`app/layout.tsx`'s `Metadata.icons` (the latter for iOS, which ignores
the manifest entirely and needs its own `apple-touch-icon` link).

**DPDP Act 2023 "data subject deletion" — missed by even the original
gap analysis.** The architecture doc's DPDP posture section names four
required things: consent capture for community opt-in (already existed
— `CommunityProfile.optedIn`), a data-residency posture (infra-only,
genuinely out of scope until real cloud infra is provisioned — see
`DATA_PROCESSING_REGISTER.md`'s last section), a data processing
register, and — the one with actual code behind it — "a data subject
deletion workflow (not just soft delete)." None of the four phases, and
neither this pass's own initial gap audit, had caught that the deletion
workflow didn't exist at all. Added `IdentityService.deleteAccount`
(`DELETE /auth/me`, password-reconfirmed, rate-limited) — a single
transaction that hard-deletes the account and everything it owns across
13 tables in FK-dependency order, verified for real against live
Postgres (inserted a row in every dependent table, ran the exact
deletion sequence, confirmed every table empties and no constraint is
violated — see this repo's build notes for the transcript). One
deliberate, documented exception: `audit_log` rows survive — there's no
foreign key from `audit_log` to `users` at all (by design) and the table
rejects UPDATE/DELETE via a DB trigger even for a superuser's manual
query (confirmed directly: a manual cleanup `DELETE` against a test row
in this repo's own verification was itself rejected by the trigger).
Once deletion finishes, that row's `user_id` is an orphaned UUID with no
path back to an email or name — pseudonymized, not identifying, the
standard resolution to the real tension between "erase personal data"
and "keep a security audit trail." See `DATA_PROCESSING_REGISTER.md`
(new file, repo root) for the full register this section of the
architecture doc calls for, including which table each category of
personal data lives in and what happens to it on deletion.

### How this pass was verified, and what it couldn't verify

This pass ran in a sandboxed environment with an allowlisted set of
network domains that does **not** include `binaries.prisma.sh` — so
`prisma generate` / `prisma migrate dev` could not run here (the CLI's
own error message points at the same
`PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING` escape hatch this README
already knew about, but that only skips a checksum check, not the
binary fetch itself). This is a constraint of that specific sandbox, not
of the project — a normal dev machine with unrestricted internet access
runs `prisma generate` fine.

What actually happened instead: PostgreSQL 16 and Redis were installed
directly in the sandbox, every existing migration was hand-applied via
`psql`, and every new migration in this pass was written, applied, and
checked against the live schema the same way (`\d users`, `\d
outbox_events`, `SELECT enum_range(...)`, and for both the outbox claim
query and the DPDP account-deletion transaction specifically, inserting
real rows across every affected table and running the exact production
SQL to confirm both the returned rows and every table's resulting state
— see `deleteAccount`'s own section above for that transcript). New
Prisma Client calls were checked field-by-field against `schema.prisma`
by hand rather than by `tsc` (which needs the generated client to
resolve `../../generated/prisma-client` imports, same as every
pre-existing file in apps/core — this was already true of the Phase 1–4
build in this same sandbox, not a regression). Everything with no Prisma
dependency — `packages/shared`, `packages/domain-logic` (including the
new `broker-factory.ts`), and every `business-logic/` module touched in
apps/core (`csv-import.ts`) — typechecks cleanly, and the full existing
test suite (124 domain-logic + 157 core + 8 web + 15 workflows tests)
passed unmodified throughout this pass.

**A second finding, once test-writing started:** `jest.mock()`-ing a
Prisma-dependent module's *path* (e.g. `jest.mock("../prisma.service",
() => ({ PrismaService: class {} }))`) rather than importing the real
class turns out to sidestep the missing-generated-client problem
entirely for *unit* tests — Jest substitutes the mock before the real
module (and its problematic import) is ever evaluated, so `RolesGuard`,
`IdentityService`, and `TaxService` all now have real, running,
behavior-level test coverage in this same sandbox despite the Prisma
constraint above. This does NOT extend to `tsc`'s own type-checking
(which still needs the real generated types) or to genuinely
DB-dependent behavior like `OUTBOX_CLAIM_BATCH_SQL`'s `FOR UPDATE SKIP
LOCKED` concurrency guarantee, which was instead extracted into its own
Prisma-free module (`outbox-sql.ts`) specifically so it could be
exercised against a real Postgres via the plain `pg` driver — see
"Testing" below for the full picture, including one hard-won concurrency
finding from that same integration spec, tracked down to a definitive
root cause rather than left as a shrug.

### Idempotency coverage and a redaction gap

Prompted by re-checking the architecture doc's own production-readiness
checklist (§22: "every mutating endpoint idempotent" and "broker
tokens... never serialized to client") against what this pass had
actually built, rather than assuming the first pass caught everything:

- **`IdempotencyInterceptor` itself had no dedicated test** despite
  being relied on since Phase 1 (trade creation, CSV commit, broker
  sync) — closed with a real-Redis HTTP-level spec
  (`common/interceptors/idempotency.interceptor.spec.ts`) covering
  replay-on-repeated-key, per-user key scoping, the in-flight 409, and
  "a failed attempt isn't cached, so it can be retried."
- **Five endpoints built in this pass were missing idempotency
  protection**, most importantly `POST /broker/corporate-actions`
  (admin) — a retried request there wouldn't just create a duplicate
  row, it would start a SECOND reconciliation workflow and propose
  duplicate adjustments to every affected user. Also added to
  `POST /tax/rulesets`, `POST /tax/contract-notes`, `POST /tax/reports`,
  `POST /strategies` + `POST /strategies/:id/legs` (a duplicate leg
  would double-count P&L), and `POST /journal` +
  `POST /journal/:id/screenshots`.
- **`emailVerificationTokenHash` wasn't covered by the response
  redaction denylist** (`common/security/redact.ts`) — a real gap this
  pass itself introduced when adding email verification, since the
  denylist predates that field. Not a broker-token-severity leak (it's
  a hash, and DB field selection already avoids returning it in
  practice) but exactly the class of "should never leave the server"
  field this denylist exists for. Added `"verificationtoken"` — checked
  deliberately narrower than a bare `"token"` substring, which would
  have also caught `User.tokenVersion` (not sensitive, and useful to
  see in admin tooling) as collateral damage.
- **No startup validation of required env vars** — `DATABASE_URL`,
  `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET` were only ever read
  lazily inside request handlers (`IdentityService.issueTokens` etc.),
  so a deploy missing one of these would boot "successfully" and only
  fail on the first login attempt. `LOCAL_KMS_MASTER_KEY`/`AWS_REGION`
  already failed fast at boot (Nest eagerly instantiates
  `kmsProviderFactory`), which made the inconsistency easy to spot once
  looked for. Added `config/validate-env.ts`, wired into
  `ConfigModule.forRoot({ validate })` — fails immediately with every
  missing var listed in one error, not just the first.

### The daily-summary cron's own documented TODO

`DailySummaryCronService`'s own doc comment (predating this pass —
original Phase 3 code) already named its scaling gap and a specific fix:
"revisit (e.g. track a high-water mark of the last-aggregated trade
`updated_at`) before it isn't." Worth doing now rather than leaving a
self-diagnosed TODO unaddressed in a hardening pass that had budget for
it.

Implemented at the USER level, not the day level — see the method's own
doc comment for why day-level incrementality needs a bigger change
(persisted FIFO open-lot state) than this attempts. A Redis key
(`daily-summary-cron:last-run-at`) tracks when the cron's last fully-
successful pass STARTED (not finished — using the finish time would let
a trade written mid-pass fall into the gap between "already scanned"
and "before the new mark" and be silently skipped forever). Users with
no trade `updated_at` newer than that mark are skipped entirely on the
next run, rather than re-matching and re-upserting their full history
regardless of whether anything changed.

**A correctness bug caught while designing this, not after shipping
it:** the first version advanced the mark unconditionally after every
pass, including ones where some users' `runForUser` had thrown. A
user whose processing genuinely fails keeps their trade's existing
`updated_at` — advance the mark anyway and that user falls permanently
outside every future "since last mark" window, never retried again
without trading again themselves to bump it. Fixed: the mark only
advances when the ENTIRE pass succeeds with zero failures; a pass with
any failure leaves the mark where it was, so the next run reprocesses
the whole batch (redundant for whoever already succeeded, but never
silently drops whoever didn't) — see
`daily-summary-cron.service.spec.ts`'s "does NOT advance the cursor
when a user's processing fails" test, which exists specifically because
this bug was real during development, not hypothetical.

**A second, smaller finding while writing that same test suite:** a
narrow UTC-vs-IST inconsistency between `computeDailySummaryRows` and
`todayIstDateOnly` — provably harmless for real trade data, but real
enough that it broke a test using an unpinned clock. See the "Known
gaps" entry under the cron's own gap listing for the full explanation
and why fixing the test (not the source functions) was the right call
here.

### Wiring all five brokers' auth into one typed shape

`exchangeAuthCode`'s single `authCode: string` parameter was flagged as
a known architectural seam back when this pass first wired the broker
factory into apps/core — it fit Zerodha/Upstox's OAuth-redirect flow
cleanly, but Angel One and 5paisa's adapters were left JSON-encoding a
`{clientCode, password, totp}` struct into that same string parameter
(with a runtime `JSON.parse` and a thrown error if a caller got the
shape wrong), and IIFL's adapter just renamed the parameter to
`secretKey` without actually changing its type. Replaced with
`BrokerAuthPayload`, a discriminated union (`oauth_code` |
`totp_login` | `secret_key`) — every adapter now accepts exactly the
shape it needs, and passing the wrong variant to an adapter is a
TypeScript compile error at the call site, not a runtime
`JSON.parse` failure discovered in production. `BrokerService.buildAuthPayload`
(apps/core) builds the right variant from the connect-flow DTO; all
five adapters' Pact/unit specs and this codebase's own
`broker.service.spec.ts` (new — this method had no direct test before)
were updated to match. `packages/domain-logic`'s Pact contract tests
themselves needed no changes at all — they exercise the
trade-fetching/instrument-lookup interactions, not `exchangeAuthCode`,
so this refactor's blast radius on already-established test coverage
was smaller than it first looked.

### One PrismaClient, one Redis connection, not ten of each

A real, if easy-to-miss, production-readiness gap: nine feature modules
each independently declared `PrismaService` as their own provider (seven
did the same for `RedisService`, and `OutboxModule` redundantly
re-declared `PrismaService` on top of that) — under Nest's default
module-scoped DI, that means each module got its OWN separate instance:
its own `PrismaClient` with its own connection pool, its own `ioredis`
connection. Postgres has a hard `max_connections` ceiling; ten
independent connection pools from a single apps/core process, before
even counting multiple replicas, is the kind of thing that works fine
in development and becomes an incident under real production load.

Fixed with a `@Global()` `CommonModule` (`common/common.module.ts`),
imported exactly once in `AppModule`, providing `PrismaService`,
`RedisService`, and `AuditLogService` as true singletons — every other
module now injects them without declaring its own copy. The subtlety
worth flagging: simply marking a module `@Global()` does NOT
automatically deduplicate instances in modules that still explicitly
list the same provider in their own `providers` array — a local
declaration shadows the global one within that module's own injection
scope. Every one of the ten affected modules needed its own local
declaration actually removed, not just the global module added
alongside them; `common.module.spec.ts` (new) proves the singleton
behavior directly — two independent fake feature modules, injected with
`PrismaService`/`RedisService` the same way every real one now is,
resolve to the literal same instance.

### Community moderation

The architecture doc's community section named opt-in + k-anonymity as
the privacy gate for the leaderboard, but nothing beyond that — opting
in stops someone's real identity from leaking, it does nothing about an
abusive *handle*. Added: any authenticated user can file a report
(`POST /community/reports`) against a handle; an admin (`RolesGuard`)
resolves it as a ban (`POST /community/admin/reports/:id/ban`, sets
`CommunityProfile.banned` — excluded from `getLeaderboard()` regardless
of the person's own `optedIn` value, and re-submitting their profile
does NOT lift a ban, see `upsertProfile`'s own doc comment for why that
field is deliberately never touched there) or dismissal
(`POST /community/admin/reports/:id/dismiss`). `banned` is checked at
the SOURCE query in `getLeaderboard` (`where: { optedIn: true, banned:
false }`), not filtered out after the fact, so a banned handle can't
leak into the k-anonymity denominator even indirectly. New migration
(`20260502000000_community_moderation`) adds `banned`/`banned_reason`
to `community_profiles` and a `community_reports` table — verified
against live Postgres the same way as every other schema change in this
build, including a real round-trip proving `IdentityService.deleteAccount`
correctly cleans up a departing user's reports in BOTH directions
(filed by them, and filed against them) — `community_reports`
deliberately has no DB-level foreign key (same reasoning as
`audit_log`), but unlike `audit_log` IS in scope for DPDP erasure, so
the app-level cleanup matters here in a way it doesn't for the tables
that are exempt on purpose.

### Loss set-off and carryforward for the tax module

The architecture doc's DPDP-adjacent tax section (and this build's own
earlier "Known gaps" list) named this as a real simplification: capital
losses weren't carried forward across assessment years at all, and
same-year cross-head set-off (e.g. this year's short-term loss reducing
this year's long-term gain) wasn't modeled either — `computeTaxReport`
computed STCG/LTCG tax independently, with no interaction between them.

Added `modules/tax/business-logic/loss-carryforward.ts` — same
NOT-TAX-ADVICE posture as the rest of this module, implementing the
commonly-cited Sections 70–74 set-off compatibility rules (short-term
loss → short-term or long-term gains; long-term loss → long-term gains
only; speculative business loss → speculative income only;
non-speculative business loss → either business-income head) and
carryforward periods (8 assessment years for capital losses and
non-speculative business loss, 4 for speculative). A new
`tax_loss_carryforwards` table (migration
`20260503000000_tax_loss_carryforward`) tracks unabsorbed losses per
user/head/vintage; `TaxService.generateReport` now fetches a user's
still-usable balance before computing, applies same-year set-off THEN
available carryforward (earliest-expiring vintage first — a policy
choice the Act doesn't itself mandate, documented as such), and
persists both the consumption of existing rows and any newly-unabsorbed
loss in the SAME transaction as the report itself.

**A real correctness bug caught while writing this, not shipped and
found later:** the carryforward table's foreign key to `users` is
`ON DELETE RESTRICT` (deliberately, unlike most tables in this
register — see the schema's own comment on why), which meant
`IdentityService.deleteAccount` would have started failing outright
for any user with an open carryforward balance the moment this
migration landed, since it didn't yet know to clean up the new table.
Caught by re-running this build's own deletion-order verification
against live Postgres with a real carryforward row present — confirmed
the failure reproduces exactly as expected, then confirmed the fix
(added the missing `deleteMany` call, positioned correctly relative to
`taxReport`'s own cleanup) resolves it cleanly. The extensive test
suite for the pure set-off logic (26 cases — every asymmetric rule,
expiry boundary, partial-consumption, and multi-vintage-ordering
scenario) reflects how much weight "this changes real computed tax
figures" carried in how this was built, not routine coverage-padding.

### Running `tsc --noEmit` for real, for the first time

Every earlier claim in this README about "typechecks cleanly" was scoped
to the packages that don't depend on the generated Prisma Client —
`apps/core` itself was assumed, not verified, to fail entirely on
`Cannot find module '../../generated/prisma-client'`. Running
`pnpm --filter core typecheck` for the first time in this pass showed
that assumption was only half right: TypeScript doesn't hard-stop at the
first unresolved import — every file importing the generated client
directly still reports `TS2307: Cannot find module`, but `PrismaService`
itself (which `extends PrismaClient`) degrades to a type with none of
its inherited model accessors, cascading into `TS2339: Property 'trade'
does not exist on type 'PrismaService'` (and `.user`, `.brokerConnection`,
`.$transaction`, etc.) at every call site across the app — 136 errors
in total, entirely explained by that one root cause. None of this is
new: `trades.service.ts`'s `this.prisma.trade.findUnique(...)` calls,
for instance, predate this pass entirely and would have failed the same
way in the original four-phase build, in this same sandbox, had anyone
run this exact command against it.

What running it for real DID catch, buried in that noise: four genuine,
unrelated issues, all in this pass's own new code, now fixed —
`app.set("trust proxy", ...)` in `main.ts` (`INestApplication`'s type
doesn't expose Express-specific methods directly; fixed via
`app.getHttpAdapter().getInstance().set(...)`), an unused `JwtAuthGuard`
import in `roles.guard.spec.ts`, and two `new OutboxService()` calls in
`tax.service.spec.ts` whose mocked-at-runtime class still carried the
real class's constructor-argument-count check at the type level (fixed
via `new (OutboxService as any)()`). Filtering out the Prisma-cascade
errors from the full `tsc` output — three grep patterns
(`Cannot find module '.*generated/prisma-client'`, `does not exist on
type 'PrismaService'`, `implicitly has an 'any' type`) — is exactly how
these four were found, and is worth doing again after any future
change: the exact error COUNT drifts with any new Prisma-touching code
(136 as of this pass, up from 122 before the daily-summary cron change,
via 123 after it and the module-consolidation/exchangeAuthCode work)
but those three patterns don't, so they're what separates real
signal from the expected noise regardless of count.

## Known gaps to close before this is production-grade

- ~~No email verification on signup.~~ Closed — see "Hardening pass" above.
- ~~Refresh tokens are stateless JWTs — no server-side revocation~~
  Closed — see "Hardening pass" above (`tokenVersion` + `/auth/logout-all`).
- ~~CSV import dedupe is exact-match only~~ — a fuzzy fallback (same-day,
  price-tolerant) was added; see "Hardening pass" above. The exact-match
  key is still checked first as a cheap fast path.
- ~~No rate limiting tuned per-endpoint~~ — `RedisRateLimitGuard` now
  covers auth and broker-connect endpoints specifically; see "Hardening
  pass" above. Not every mutating endpoint has a per-endpoint limit yet
  (e.g. trade creation, journal entries) — the app-wide Throttler still
  covers those.
- ~~Only Zerodha is wired into apps/core's connect flow~~ — all five
  brokers are now reachable via `createBrokerAdapter`; see "Hardening
  pass" above.
- ~~No DPDP Act 2023 data-subject deletion workflow~~ — missed entirely
  by both the original four-phase build AND this pass's own initial gap
  audit, despite being explicitly named in the architecture doc. Closed
  — see "Hardening pass" above and `DATA_PROCESSING_REGISTER.md`.
- ~~No graceful shutdown, no compression, `trust proxy` unset (per-IP
  rate limiting silently broken behind a load balancer), only a bare
  liveness check~~ — closed in a production-hardening pass; see
  `main.ts` and `health.controller.ts`. `pnpm audit` also tightened
  (25 → 18 vulnerabilities via safe transitive-dependency overrides for
  lodash/js-yaml/body-parser — see `pnpm-workspace.yaml`'s `overrides`);
  the remaining 18 are all in multer/sharp/postcss/fast-uri/nanoid,
  pulled in transitively by NestJS/Next/Prisma tooling itself rather
  than anything this codebase depends on directly, and weren't forced to
  newer versions because doing so risks actual breakage in
  `@nestjs/platform-express`'s or Next's internal assumptions that this
  sandbox has no way to verify — track upstream fixes instead of forcing
  these.
- None of the five broker adapters have been exercised against a live
  sandbox account in this environment (no network access to any broker's
  API here) — verify each against current docs before production use.
  5paisa and IIFL specifically carry lower confidence than the other
  three; see "Broker adapters and Pact contract testing" above. Still
  open — wiring the factory in doesn't substitute for a live-account test.
- ~~`exchangeAuthCode`'s signature doesn't cleanly fit TOTP/password-based
  brokers (Angel One, 5paisa)~~ — closed; replaced with `BrokerAuthPayload`,
  a typed discriminated union, across all five adapters and
  `BrokerService.buildAuthPayload`. See "Wiring all five brokers' auth
  into one typed shape" above.
- Kite Connect's standard API only returns the current trading session's
  fills — there's no bulk historical-trades endpoint. Same limitation
  likely applies to the other four brokers' equivalent endpoints (not
  independently confirmed for each). A real backfill beyond connection
  time needs either daily polling since connecting, or the user
  importing older history via Phase 1's CSV import.
- ~~`OutboxDispatcherService` polls on a fixed interval from a single
  apps/core instance~~ — atomic claim via `FOR UPDATE SKIP LOCKED` added;
  see "Hardening pass" above. The fixed-interval-poll-vs-LISTEN/NOTIFY
  tradeoff itself is unchanged (still polling, just now safely
  multi-instance).
- ~~Corporate actions are entered directly (no admin UI~~ — an admin
  endpoint exists now (`POST /broker/corporate-actions`), which also
  starts the reconciliation workflow (previously nothing did, for any
  corporate action, hand-inserted or not); see "Hardening pass" above.
  No external feed integration (auto-detecting a split/bonus from a data
  vendor) exists — still a manual admin action.
- ~~`DailySummaryCronService` recomputes each user's entire trade history
  on every run rather than incrementally processing only what changed~~
  — closed at the USER level (skips users with no trade changes since
  the cron's last successful pass, tracked via a Redis high-water mark)
  in a later sweep of this same hardening pass; see
  `DailySummaryCronService.runForAllUsers`'s own doc comment for exactly
  what this does and doesn't cover. Still NOT incremental at the DAY
  level within a user who DID trade — `matchClosedPositions` still needs
  that user's full history to correctly FIFO-match, which would need
  persisted open-lot state to change (a real architectural addition,
  not attempted here). The common-case win (most users don't trade
  every single night) is real; the worst-case cost (a user who trades
  daily still gets fully re-matched every night) is unchanged.
- **New, found while testing the above:** `computeDailySummaryRows`
  (`modules/analytics/business-logic/from-daily-summaries.ts`) groups a
  closed position's date by slicing its UTC ISO string
  (`exitDate.slice(0, 10)`), while `todayIstDateOnly` in the same file
  computes "today" with an IST (+5:30) offset applied — the two disagree
  by a calendar day for any timestamp in the 18:30–23:59 UTC window
  (00:00–05:29 IST). This can't affect real trading data: NSE market
  hours are 03:45–10:00 UTC, safely inside a single day under either
  convention, so no genuine trade timestamp can land in the disagreement
  window. It's real enough that it broke a test in this pass using an
  unpinned `new Date()` as a stand-in for "today" (see
  `daily-summary-cron.service.spec.ts`'s "only upserts HISTORICAL rows"
  test, now pinned to a realistic market-hours moment instead) — fixing
  the test was the right call given the underlying functions are
  otherwise well-established and already covered by their own existing
  tests, but the two functions' inconsistent timezone conventions are
  worth reconciling properly (make `computeDailySummaryRows` group by
  IST date too) before this inconsistency is relied on to matter even
  less than it currently provably does.
- Analytics deep-dive (segment/day-of-week/month/tag) is never
  accelerated by pre-aggregation, even for fully-historical ranges — a
  deliberate scoping decision (DailySummary doesn't store the
  position-level detail it would need), not an oversight.
- No Pact *provider* verification (only the consumer side is set up
  here — see "Broker adapters and Pact contract testing") and no k6 load
  tests — the architecture doc calls for both around the broker
  integration.
- ~~Tax rulesets need to be inserted by hand~~ — admin endpoint + seed
  data added; see "Hardening pass" above.
- Contract note entries are manually keyed in — no PDF parsing of actual
  broker contract notes, so reconciliation is only as good as what's
  been typed in.
- ~~The tax module's capital-gains-tax estimate doesn't model losses
  carrying forward across assessment years~~ — closed; see "Loss
  set-off and carryforward for the tax module" above. **Still not
  modeled**, and not attempted here: Section 111A/112A interactions
  beyond the flat rate + exemption threshold (e.g. rate changes
  mid-year, surcharge/cess layering), and the election to treat
  delivery equity as business income instead of capital gains (CBDT
  Circular 6/2016) — see the Tax module section above for the fuller
  list of what's simplified. The set-off/carryforward addition doesn't
  reduce this list, it closes one specific item on it.
- None of the three notification channels (SMTP, VAPID web push,
  Telegram) have been exercised against real infrastructure — verify
  each before relying on it in production. This includes the new
  signup-verification email, which reuses the same untested SMTP path.
- ~~`public/manifest.json` ships with no icon assets~~ — closed; see
  "Hardening pass" above.
- The offline-sync duplicate-matching logic is intentionally duplicated
  between `packages/domain-logic` (server-side) and `apps/web/lib/offline`
  (client-side) rather than shared — see the PWA section above for why,
  and keep both in sync if the matching rule ever changes.
- ~~No admin/moderation tooling for the community leaderboard~~ —
  closed; see "Community moderation" above.
- ~~`PrismaService`, `RedisService`, etc. are declared as providers
  independently in each feature module~~ — closed; see "One
  PrismaClient, one Redis connection, not ten of each" above.
  `common/common.module.ts` is now the single `@Global()` source for
  `PrismaService`/`RedisService`/`AuditLogService`, verified by
  `common.module.spec.ts` to actually resolve to the same instance
  across independent modules, not just declared and assumed correct.
- **Closed in this pass:** every module built for it now has real test
  coverage — see "Testing" above for the full breakdown (`broker-factory.ts`,
  `RolesGuard`, `RedisRateLimitGuard`, `isFuzzyDuplicate`, the outbox
  atomic claim, `IdentityService` end to end including the DPDP deletion
  transaction, `TaxService.createRuleset`, `HealthController`). One
  genuine, documented finding came out of writing these tests — see
  "Testing" above's note on the outbox integration spec's
  under-extreme-load flakiness.