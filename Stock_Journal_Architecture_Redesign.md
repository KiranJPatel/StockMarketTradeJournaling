# Indian Stock Trade Journal — Architecture Review & First-Principles Redesign

**Input reviewed:** `Stock Journaling MVP plan.txt` (Next.js/Vercel/Supabase monolith, BullMQ sync, multi-broker OAuth)
**Scope of this document:** Critical review, ground-up redesign, and a rewritten implementation prompt suitable for an AI coding agent.

A note up front, since it shapes everything below: a system built to eventually serve millions of Indian traders does **not** start life as fifteen microservices. It starts as a well-modularized system with hard internal boundaries, an event-sourced sync/workflow layer for the genuinely hard problem (broker integration), and a data tier that can be split later without a rewrite. Where the original plan reaches for distributed-systems machinery too early (Redlock, ad-hoc queues) and reaches for single-vendor conveniences too late (no sharding story, no DR story), this redesign corrects both.

---

## 1. Executive Summary

The original plan is a reasonably complete **feature spec** but an underspecified **system**. Its tech stack (Next.js API routes as the entire backend, BullMQ for everything background, a single Postgres instance via Supabase/Railway) is appropriate for a single-team MVP serving a few thousand users, but the plan simultaneously claims production-grade, millions-of-users, financial-compliance-grade goals. Those two things are in tension, and the plan doesn't resolve it — it just states both.

This redesign resolves the tension by:

- Separating **web/BFF** (Next.js) from **domain/backend** (a NestJS modular monolith) from **long-running workflows** (Temporal.io) — three concerns the original conflates into one Next.js deployment.
- Replacing BullMQ-for-everything with **Temporal** for anything that is genuinely a multi-step saga with retries, human decisions, and history (broker sync, corporate-action reconciliation, tax computation) — and keeping a simple queue only for fire-and-forget jobs (emails, push notifications).
- Treating **broker integration** as the system's core hard problem (external APIs, rate limits, partial failures, reconciliation) and giving it first-class workflow tooling instead of hand-rolled retry/backoff logic.
- Treating **tax computation** as a compliance-grade subsystem with versioned rules, audit trails, and reconciliation reports — not "just another feature."
- Defining an explicit **India data-residency and DPDP 2023 compliance posture**, which the original plan asserts but doesn't actually guarantee given its vendor choices (Vercel/Upstash/Supabase edge functions can execute outside India).
- Giving a **phased roadmap** where each phase ships something real, rather than a single "build everything" prompt.

---

## 2. Critical Issues Found in the Existing Plan

| # | Issue | Why it matters |
|---|---|---|
| 1 | Next.js API routes as the entire backend | Serverless function timeouts (10–60s depending on host) are incompatible with broker sync jobs pulling years of trade history. Mixes request/response and background-trigger code in one deploy unit, blocking independent scaling. |
| 2 | BullMQ for all background work, including multi-step sagas | BullMQ has no built-in workflow history, no compensation/rollback model, no human-in-the-loop signal mechanism. Corporate-action adjustment (fetch → match → propose → user accepts/rejects → apply) is a saga, not a job. Hand-rolling that on top of a job queue reproduces (badly) what a workflow engine gives for free. |
| 3 | Single Postgres via Supabase/Railway, no sharding/replica story, while claiming "10k trades, <1s dashboard" and "millions of users" | These claims are incompatible with a single-writer instance with no defined replica or partitioning strategy. The plan never states at what point (which table, which row count) it would shard. |
| 4 | "AES-256-GCM, key managed via AWS KMS **or** HashiCorp Vault" presented as interchangeable | KMS is an envelope-encryption primitive; Vault is a full secrets lifecycle system with dynamic secrets, leasing, and revocation. They solve different problems and the choice has real operational consequences (Vault requires running/operating a cluster; KMS doesn't). The plan should pick one and say why. |
| 5 | Redis Redlock for token-refresh locking | Redlock's correctness guarantees are contested (Kleppmann's well-known critique) when used as anything beyond a best-effort lock. Fine as a soft lock to reduce duplicate refresh calls, but the plan doesn't specify what happens if two refreshes *do* race — a real failure mode: one refresh can invalidate a token the other just obtained. |
| 6 | Dedup only via `externalTradeId + broker` composite key at insert time | Doesn't prevent a manual "sync now" and a scheduled job from running concurrently for the same connection and racing on quantities/derived fields even if the final row is deduped. Needs connection-level workflow locking (Temporal gives this for free via workflow ID uniqueness). |
| 7 | Tax computation treated as a standard feature | This is the single highest-liability part of the product — wrong F&O turnover or speculative/non-speculative classification causes real financial and legal harm to users. No audit trail, no versioning of tax rules by assessment year, no reconciliation against broker contract notes, no CA-facing explainability. |
| 8 | Leaderboard ranked by raw "profit %" | Trivially gameable (tiny account, one lucky trade). Needs risk-adjusted ranking (e.g., minimum capital/trade-count thresholds, Sharpe-like adjustment) or it actively rewards bad behavior. |
| 9 | "Anonymised" public profiles with no k-anonymity floor | Combining risk score + symbol mix + timing for niche instruments (e.g., illiquid SMID F&O) can re-identify a trader. Needs a minimum cohort size before a stat is shown publicly. |
| 10 | Offline PWA trade entry with no conflict-resolution rule | An offline-created manual trade can later collide with a broker-sourced fetch for the same fill. The plan never says which wins, or how the user reconciles it. |
| 11 | No defined DR/backup/multi-AZ strategy despite "financial platform" framing | One Postgres instance, one Redis instance, no stated RPO/RTO. For money-adjacent data this is a launch blocker, not a nice-to-have. |
| 12 | Security section is a checklist ("OWASP top 10", "Helmet.js"), not a threat model | No explicit story for the worst case that actually matters here: broker token exfiltration. No mention of India's **DPDP Act 2023** obligations despite handling financial PII of Indian citizens. |
| 13 | No observability plan beyond "Sentry + Logtail" | No tracing, no SLOs, no way to go from "sync failed for user X" to root cause across five broker adapters and a queue. |
| 14 | No contract tests for the five broker integrations | These are the highest-risk integration surface — external APIs change under you with no warning. Unit tests alone won't catch a broker silently changing a response shape. |
| 15 | Vendor choices contradict the stated data-residency requirement | Plan says "host on AWS Mumbai/GCP Delhi... use VPC" but also names Vercel, Upstash, Supabase/Railway — none of which contractually guarantee India-only execution/storage by default. This is a direct internal contradiction relevant to RBI/DPDP posture. |

---

## 3. Proposed Architecture

**Guiding principle: modular monolith now, service extraction later, decided by evidence not aesthetics.** The internal module boundaries are designed so that any one module can become its own deployable later without touching the others — that option is bought up front via bounded contexts and an outbox-based event bus, not via running fifteen services from day one.

- **Web/BFF — Next.js (App Router):** rendering, auth session handling, talks to Core Service only through a typed client. Never touches the database directly.
- **Core Service — NestJS (Node/TypeScript), modular monolith:** bounded modules — `Identity`, `Broker`, `Trades`, `Journal`, `Strategies`, `Analytics`, `Tax`, `Community`, `Notifications` — each owns its own Postgres schema (not just tables) and communicates cross-module only via an in-process/outbox event bus. This is the standard "modulith" pattern: monolith deployment, microservice-shaped code.
- **Workflow tier — Temporal.io:** durable execution for Broker Sync, Corporate Action Reconciliation, and Tax Computation. Chosen specifically because these are sagas with retries, backoff, partial failure, and human decisions (accept/reject an adjustment) — not simple jobs.
- **Simple job tier — SQS (or BullMQ if self-hosted) :** fire-and-forget only — outbound email, push notification dispatch, thumbnail generation for screenshots.
- **Data tier — Aurora PostgreSQL (ap-south-1), Prisma or Drizzle ORM, PgBouncer, read replica(s) for analytics reads.** Table partitioning on `trades` by `user_id` hash once volume crosses a defined threshold (see §15). Citus is a documented escape hatch, not a day-one dependency.
- **Cache — ElastiCache Redis, multi-AZ**, used for read-through caching and Temporal's own datastore needs (separate cluster from app cache).
- **Object storage — S3 (ap-south-1)**, signed URLs, SSE-KMS encryption, lifecycle rules for old screenshots/voice notes.
- **Secrets — AWS KMS for envelope encryption of broker tokens; AWS Secrets Manager for app secrets.** Vault is *not* used — it would be the right call only if the team also needs dynamic database credentials or multi-cloud secret federation, which isn't a stated requirement here; adding a Vault cluster is added operational burden without added value at this stage.
- **Event backbone:** starts as an in-process event bus with a transactional outbox table (guarantees "event published" and "DB write committed" are atomic). Graduates to Amazon EventBridge or MSK Kafka only when a specific module (almost certainly `Broker`) needs to scale or deploy independently of the rest.

---

## 4. Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["Clients"]
        WEB["Web / PWA<br/>(Next.js, installable)"]
        TG["Telegram Bot"]
    end

    subgraph Edge["Edge"]
        CF["CloudFront / WAF / Rate Limiting"]
    end

    subgraph App["apps/web — Next.js BFF (Vercel or ECS)"]
        BFF["SSR pages + typed API client<br/>No direct DB access"]
    end

    subgraph Core["Core Service — NestJS Modular Monolith (EKS)"]
        ID["Identity Module"]
        BR["Broker Module"]
        TR["Trades Module"]
        JR["Journal Module"]
        ST["Strategies Module"]
        AN["Analytics Module"]
        TX["Tax Module"]
        CO["Community Module"]
        NT["Notifications Module"]
        OUT["Transactional Outbox"]
    end

    subgraph Workflow["Temporal.io Cluster (EKS)"]
        WF1["Broker Sync Workflow"]
        WF2["Corporate Action Reconciliation Workflow"]
        WF3["Tax Computation Workflow"]
    end

    subgraph Jobs["Simple Jobs — SQS + Workers"]
        J1["Email / Push dispatch"]
        J2["Screenshot processing"]
    end

    subgraph Data["Data Tier — ap-south-1"]
        PG[("Aurora PostgreSQL<br/>primary + read replica")]
        REDIS[("ElastiCache Redis")]
        S3[("S3 — screenshots, voice notes")]
    end

    subgraph External["External Broker APIs"]
        ZER["Zerodha Kite"]
        UPS["Upstox"]
        ANG["Angel One"]
        FIV["5paisa"]
        IIF["IIFL"]
    end

    subgraph Obs["Observability"]
        OTEL["OpenTelemetry Collector"]
        PROM["Prometheus + Grafana"]
        LOKI["Loki (logs)"]
        TEMPO["Tempo (traces)"]
    end

    WEB --> CF --> BFF --> Core
    TG --> Core
    Core --> PG
    Core --> REDIS
    Core --> S3
    OUT -. events .-> Workflow
    BR --> WF1
    WF1 --> ZER & UPS & ANG & FIV & IIF
    WF1 --> PG
    WF2 --> PG
    TX --> WF3 --> PG
    Core -. enqueue .-> Jobs
    Jobs --> S3
    Core --> OTEL
    Workflow --> OTEL
    OTEL --> PROM & LOKI & TEMPO
```

---

## 5. Technology Decisions

| Layer | Original plan | Redesign | Why |
|---|---|---|---|
| Backend framework | Next.js API routes | **NestJS** (Node/TypeScript), Next.js kept web-only | Explicit module boundaries (DI, decorators), first-class support for the modulith pattern, doesn't inherit serverless timeout limits. |
| Background/sync engine | BullMQ | **Temporal.io** for sagas; SQS/BullMQ for simple jobs | Durable execution, automatic retry/backoff with visible history, native support for human-in-the-loop signals (accept/reject adjustment), replaces hand-rolled distributed locking. |
| Database | Postgres via Supabase/Railway | **Aurora PostgreSQL (ap-south-1)**, Prisma/Drizzle, PgBouncer, read replica | Managed HA, multi-AZ failover, guaranteed India residency, defined replica story for analytics reads. |
| Locking | Redis Redlock | **Temporal workflow-ID uniqueness** for sync locking; Redlock (if used at all) restricted to non-critical soft locks | Removes correctness ambiguity from the highest-value locking use case. |
| Secrets/tokens | "KMS or Vault" (undecided) | **AWS KMS** envelope encryption + **Secrets Manager** | Matches actual requirement (encrypt-at-rest for tokens); avoids operating a Vault cluster with no corresponding need for dynamic secrets. |
| Orchestration | ECS Fargate / Vercel (mixed) | **EKS (Kubernetes)**, Helm charts, Argo Rollouts | One consistent scaling/deployment model for Core Service + Temporal workers; canary/blue-green support out of the box via Argo Rollouts. |
| CI/CD | GitHub Actions, push-to-deploy | GitHub Actions → build/test/scan → **GitOps via ArgoCD** | Deploys become declarative and auditable; rollback = git revert. |
| Observability | Sentry + Logtail | **OpenTelemetry** → Prometheus (metrics) + Loki (logs) + Tempo (traces) + Grafana | Single correlated pipeline (trace ID ties a failed sync to its logs and metrics); vendor-neutral. |
| API layer | REST, ad hoc | **REST, versioned (`/api/v1`), OpenAPI-generated client**, cursor pagination, idempotency keys | Removes ambiguity the original left unspecified (pagination style, idempotency). |
| Frontend state | Zustand | **Zustand** (kept — no reason to change) | Original choice is fine; not a bottleneck. |
| Contract testing | None specified | **Pact** for each broker adapter | Broker APIs are the top integration risk; contract tests catch breaking changes before production. |

---

## 6. Data Flow

**Broker Sync (steady state):**
1. Scheduler triggers `BrokerSyncWorkflow(connectionId)` in Temporal — workflow ID is the connection ID, so Temporal itself guarantees only one sync per connection runs at a time (no Redlock needed).
2. Workflow calls the broker's `TradeFetcher` activity with automatic retry/backoff on rate-limit errors.
3. Normalized trades are written via the `Trades` module inside a DB transaction that also inserts an outbox event `TradesIngested`.
4. `Analytics` module's outbox consumer recomputes affected `daily_summaries` rows asynchronously.
5. `CorporateActionReconciliationWorkflow` runs on its own schedule, diffing new trades against the corporate actions table, proposing adjustments, and waiting (via a Temporal signal) for user accept/reject before applying.

**Manual/offline entry:** written directly to `Trades` module with `source=MANUAL`; conflict rule: a manual trade and a later broker-sourced trade are **never silently merged** — if they match on symbol/qty/timestamp window, the UI surfaces both and asks the user which is authoritative, defaulting to the broker-sourced record after 7 days if unresolved.

**Tax report generation:** `TaxComputationWorkflow(userId, assessmentYear)` reads from a read replica, applies the assessment-year-specific ruleset (versioned, see §15), and writes an immutable `tax_reports` snapshot row plus a reconciliation diff against summed broker contract-note values where available.

---

## 7. Component Responsibilities

| Module | Owns | Does not own |
|---|---|---|
| Identity | auth, sessions, 2FA, roles | broker tokens (Broker module owns those, even though both are "credentials") |
| Broker | OAuth flows, token storage/refresh, sync workflows, rate-limit handling | trade business logic, P&L |
| Trades | normalized trade records, manual entry, CSV import, dedup | tax classification (Tax module owns that) |
| Journal | notes, screenshots, voice notes, tags, review scheduler | — |
| Strategies | leg grouping, strategy P&L | Greeks calculation accuracy (best-effort, clearly labeled estimate) |
| Analytics | daily/period aggregates, dashboard queries | raw trade storage |
| Tax | assessment-year rulesets, turnover calc, report generation, audit trail | trade ingestion |
| Community | anonymization, k-anonymity enforcement, leaderboard scoring | any PII |
| Notifications | email/push/Telegram dispatch | business logic that decides *what* to notify |

---

## 8. Security Model

- **AuthN:** NextAuth/Auth.js at the BFF issuing short-lived JWT session tokens validated by Core Service; TOTP 2FA required to unlock broker connections and tax report export specifically (step-up auth for sensitive actions, not just login).
- **AuthZ:** RBAC at the Core Service layer (roles: `user`, `support`, `admin`), enforced via NestJS guards, never trusted from the client.
- **Token custody:** broker OAuth tokens encrypted with envelope encryption (data key generated per token, wrapped by a KMS CMK); ciphertext-only in Postgres; decrypt only inside the Broker module's activity execution, never returned to the BFF or client under any circumstance — enforced by a lint rule/serializer denylist, not just convention.
- **Threat model headline case:** broker token exfiltration via a compromised dependency or SSRF in the sync workflow. Mitigation: sync workers run in a network-isolated node pool with an explicit egress allowlist (only the five broker API domains + KMS), least-privilege IAM role scoped to per-connection decrypt only.
- **DPDP Act 2023 posture:** explicit data processing register, consent capture for community/public-profile opt-in, data subject deletion workflow (not just "soft delete"), data residency guaranteed by using ap-south-1-only managed services (ruling out Vercel Edge/Upstax global replication unless confirmed India-only).
- **Rate limiting:** per-user and per-IP at the edge (WAF) and per-endpoint at Core Service (token bucket in Redis).
- **Audit logging:** every tax report generation, broker connection, and adjustment accept/reject is an immutable audit record — this is the artifact a user hands their CA if questioned.

---

## 9. Scalability Strategy

- **Stateless Core Service** pods behind HPA (CPU + custom queue-depth metric), scaled independently from Temporal workers.
- **Read replica(s)** for all Analytics/dashboard queries; writes never touch the replica path.
- **Redis read-through cache** for dashboard summary queries (`daily_summaries` is already pre-aggregated by design, so cache hit rates should be high).
- **Partitioning trigger, defined explicitly (not vague):** partition `trades` by `user_id` hash into 16 partitions once the table crosses ~50M rows or p95 query latency on the dashboard exceeds 400ms — whichever comes first. Citus (or moving to a sharded Aurora setup) is the documented next step past that if a single partitioned instance still isn't enough.
- **Broker Sync scaling independently:** because sync is a Temporal workflow, its worker pool scales on queue depth, completely decoupled from web traffic scaling.

---

## 10. Reliability Strategy

- **Retries:** Temporal's built-in retry policies (exponential backoff, max attempts, non-retryable error classification) replace hand-rolled backoff logic for all broker calls.
- **Circuit breakers:** `opossum` (Node circuit breaker) around each broker `HttpClient`, tripped on sustained 5xx/timeout, feeding a "broker degraded" status the UI can surface honestly instead of silently failing.
- **Idempotency:** all mutating REST endpoints accept an `Idempotency-Key` header; Temporal workflow IDs provide idempotency at the sync level for free.
- **Dead-letter handling:** failed simple jobs (email/push) go to an SQS DLQ with alerting; failed workflow activities retry per policy, then surface as a workflow-level alert (not silently dropped).
- **Graceful degradation:** if a broker API is down, sync for that broker pauses (circuit open) while others continue; dashboard clearly labels stale data with last-successful-sync timestamp rather than silently showing outdated numbers as current.
- **Health checks:** liveness/readiness probes per pod; Temporal worker health tied to task-queue poll success, not just process uptime.

---

## 11. Deployment Strategy

- Kubernetes (EKS), one cluster per environment (dev/staging/prod), Helm charts per module-group.
- **Blue/green + canary via Argo Rollouts:** new Core Service versions get a canary slice (5% → 25% → 100%) gated on error-rate/latency SLO burn; automatic rollback on breach.
- **GitOps (ArgoCD):** cluster state is a function of the Git repo; rollback is `git revert` + auto-sync, giving a full audit trail of every production change.
- IaC via Terraform for all AWS resources (Aurora, ElastiCache, S3, KMS, EKS, VPC) — no manual console changes to production infra.

---

## 12. CI/CD Pipeline

```
PR opened → lint + typecheck + unit tests → build container →
  Trivy image scan + dependency audit → push to ECR (tagged by commit SHA)
main merge → integration tests → contract tests (Pact, per broker) →
  ArgoCD auto-sync to staging → E2E (Playwright) against staging →
  manual approval gate → canary rollout to prod (Argo Rollouts) →
  SLO-gated promotion to 100%
```

---

## 13. Monitoring & Observability

- **OpenTelemetry** instrumentation across Core Service and Temporal workers, single trace ID propagated from HTTP request through to broker API call.
- **Metrics (Prometheus/Grafana):** request latency/error rate per module, sync success rate per broker, workflow queue depth, tax-report generation latency.
- **Logs (Loki):** structured JSON, correlated by trace ID.
- **Traces (Tempo):** full path visibility for "why did this user's sync fail" without SSH-ing into a pod.
- **SLOs (initial):** dashboard API p95 < 800ms; broker sync success rate ≥ 99% (excluding broker-side outages); tax report generation < 30s for 10k trades. Error budgets tracked per SLO, feeding the canary promotion gate above.

---

## 14. Testing Strategy

| Type | Tool | Focus |
|---|---|---|
| Unit | Jest | Business logic — turnover calc, P&L math, dedup logic |
| Integration | Jest + Testcontainers | Core Service against real Postgres/Redis in CI |
| Contract | **Pact** | Each of the 5 broker adapters — catches upstream API drift before production |
| E2E | Playwright | Signup → connect broker (sandboxed/mocked) → see trades → generate tax report |
| Load | k6 | Dashboard endpoint at 10k-trades/user scale, sync workflow throughput |
| Chaos | Temporal's built-in workflow replay + fault injection on broker activities | Confirms sagas recover correctly from mid-workflow broker outages |
| Security | Semgrep (SAST) + Trivy (container/dependency scan) in CI | Every PR, not just pre-launch |

---

## 15. Database Design

Schema keeps the original's table list (it's reasonable) with these corrections:

- **Per-module schemas** (`identity.*`, `broker.*`, `trades.*`, `tax.*`, etc.) inside one Aurora database — gives the extraction-later option without operating multiple databases now.
- **`trades` partitioning:** declarative hash partitioning on `user_id`, 16 partitions, created up front (even before the volume trigger in §9) — cheap to do at table-creation time, expensive to retrofit.
- **`tax_rulesets` table (new):** `assessment_year`, `rules_json`, `effective_from` — every tax computation references a specific ruleset row, so a report generated in 2026 for AY2024-25 is reproducible and auditable years later even if rules logic changes.
- **`tax_reports` table (new):** immutable snapshot per generation (`user_id`, `assessment_year`, `ruleset_id`, `computed_at`, `report_json`, `reconciliation_diff_json`) — the artifact handed to a CA.
- **`sync_runs` table (new):** `connection_id`, `workflow_id`, `status`, `started_at`, `completed_at`, `error` — gives users and support staff sync history without digging through Temporal directly.
- **Indexes:** composite `(user_id, trade_timestamp)` on `trades` (covers the dashboard's dominant query pattern), partial index on `broker_connections(status) WHERE status = 'needs_reauth'` for the token-refresh sweep.
- **Migrations:** Prisma Migrate (or Atlas if the team wants declarative-diff migrations) — either way, migrations run via CI/CD, never manually against production.
- **Archival:** trades older than 7 years (beyond typical IT scrutiny window) move to a cheaper storage tier (S3 via export) rather than bloating the hot partitioned table indefinitely.

---

## 16. API Design

- Versioned under `/api/v1/`, breaking changes require `/api/v2/` — no in-place breaking changes ever.
- **Pagination:** cursor-based (`?cursor=...&limit=...`) for `trades` and any list that can grow past a page — the original's implied offset pagination degrades badly past tens of thousands of rows.
- **Idempotency:** `Idempotency-Key` header required on all `POST`/`PATCH` that create/mutate financial records; server stores the key+response for 24h and replays it on retry instead of double-processing.
- **Errors:** RFC 7807 `application/problem+json` format consistently, so the frontend and any external API consumers get one predictable error shape.
- **Rate limiting:** documented per-endpoint limits returned via `X-RateLimit-*` headers.
- **Docs:** OpenAPI 3.1 spec generated from NestJS decorators (not hand-written and thus never stale), published at `/api/v1/docs`.

---

## 17. Cost Optimization

- **Aurora Serverless v2** for the primary instance during early-stage variable load (scales down off-hours; Indian market hours are a natural, predictable low-traffic window overnight).
- **Spot instances** for the EKS node pool running Temporal workers and CI runners (tolerant of interruption; workflows resume from history on restart — this is exactly what Temporal is good at).
- **S3 lifecycle rules:** move screenshots/voice notes to Infrequent Access after 90 days, Glacier after 1 year.
- **Redis right-sizing:** cache TTLs tuned against actual dashboard hit rates rather than defaulted to "cache everything forever."
- **Read replica scaling:** one replica at launch, scale count with analytics query volume rather than provisioning for millions-of-users load on day one.

---

## 18. Risk Analysis

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Broker API breaking change goes undetected | Medium | High (bad trade data → bad tax numbers) | Pact contract tests in CI, daily synthetic sync check against sandbox accounts |
| Tax computation bug | Low-Medium | Very High (legal/financial harm to users) | Versioned rulesets, reconciliation diff vs broker statements, CA-reviewable audit trail before "compliance-grade" claims are made publicly |
| Token exfiltration | Low | Very High | Envelope encryption, network-isolated sync workers, least-privilege IAM, no token ever serialized to the client |
| Single-region outage (ap-south-1) | Low | High | Multi-AZ within region for launch; documented (not yet built) DR runbook for cross-region restore from backups, RPO/RTO defined in §21 |
| Public leaderboard gaming/de-anonymization | Medium | Medium | Minimum cohort size (k-anonymity floor), risk-adjusted scoring, no raw symbol-level public data |
| Cost overrun from over-provisioning | Medium | Low-Medium | Serverless/spot where safe, scale triggers tied to measured metrics, not guesses |

---

## 19. Migration Plan

Since this is a greenfield build, "migration" here means migrating *assumptions*, not live data:

1. If any code already exists against the original plan's schema, run both schemas in parallel behind the `Trades`/`Broker` module boundary — the module interface doesn't change even though internals do, so this is a backend-only cutover invisible to the frontend.
2. Backfill `sync_runs` and `tax_rulesets` history retroactively from existing logs if any production data exists, so historical reports remain reproducible.
3. Cut over broker sync from BullMQ jobs to Temporal workflows broker-by-broker (start with the one with the highest bug rate, Zerodha per typical volume, to get value fastest), not all five at once.

---

## 20. Implementation Roadmap

Each phase is independently deployable and demoable.

**Phase 1 — Foundation & Manual Journal (4–6 weeks)**
Identity (auth, 2FA), manual trade entry, CSV import, journaling (notes/tags/screenshots), basic dashboard (P&L curve, win rate) on the modular monolith + Aurora, deployed on EKS with CI/CD and observability wired up from day one (not bolted on later).

**Phase 2 — Broker Sync (4–6 weeks)**
Temporal cluster stood up; Zerodha integration first (highest-value, well-documented SDK), sync workflow, corporate action reconciliation with accept/reject UI, dedup and conflict handling. Ship with one broker before adding four more.

**Phase 3 — Analytics, Strategies, Remaining Brokers (5–7 weeks)**
Options strategy grouping, full analytics deep-dive, remaining four broker adapters (each gets its own Pact contract suite before merge), pre-aggregation cron for `daily_summaries`.

**Phase 4 — Tax Center, Community, Notifications, PWA hardening (5–7 weeks)**
Tax computation workflow with versioned rulesets and CA-facing reports, community leaderboard with k-anonymity floor, Telegram bot, push notifications, offline PWA entry with defined conflict resolution.

Security hardening, load testing, and DR runbook validation happen continuously starting Phase 1 — not as a "Phase 5," since retrofitting them is where most production incidents come from.

---

## 21. Production Readiness Checklist

- [ ] No single points of failure: Aurora Multi-AZ, Redis Multi-AZ, EKS across ≥2 AZs
- [ ] RPO ≤ 15 min / RTO ≤ 4 hr defined and tested via an actual restore drill, not just documented
- [ ] All broker tokens encrypted at rest, never logged, never serialized to client
- [ ] Every mutating endpoint idempotent
- [ ] SLOs defined and dashboarded; canary promotion gated on error budget
- [ ] Contract tests passing for all 5 broker adapters, run nightly against sandbox/staging
- [ ] Tax computation reconciled against at least one real broker contract note per broker before "compliance-grade" is claimed in marketing
- [ ] DPDP data processing register complete; deletion workflow tested end-to-end
- [ ] Chaos test: kill a Temporal worker mid-sync, confirm workflow resumes correctly
- [ ] Load test: dashboard p95 < 800ms at 10k trades/user, 1000 concurrent users
- [ ] Rollback tested: canary rollback actually exercised in staging, not just configured

---

## 22. Updated Master Implementation Prompt

*(This section is written to be handed directly to an AI coding agent.)*

---

**You are a senior full-stack/platform engineer building a production-grade Indian stock trade journaling platform.** Build incrementally, in the four phases below — do not attempt to build all modules simultaneously. Each phase must be independently runnable and demoable before moving to the next.

**Non-negotiable architectural constraints:**

- Monorepo: `pnpm` workspaces + `turborepo`. Apps: `apps/web` (Next.js, App Router, TypeScript, Tailwind, shadcn/ui) — rendering/BFF only, no direct database access. `apps/core` (NestJS, TypeScript) — the domain backend, organized as bounded modules under `src/modules/{identity,broker,trades,journal,strategies,analytics,tax,community,notifications}`, each owning its own Postgres schema and communicating cross-module only through an in-process event bus backed by a transactional outbox table. `apps/workflows` (Temporal.io TypeScript SDK) — durable workflows for broker sync, corporate action reconciliation, and tax computation; do not implement these as BullMQ jobs. Shared packages: `packages/shared` (types/DTOs), `packages/api-client` (generated from the OpenAPI spec), `packages/tsconfig`.
- Database: PostgreSQL (Aurora in production, local Postgres in Docker Compose for dev), Prisma ORM, PgBouncer in front for production. Declare `trades` as hash-partitioned by `user_id` (16 partitions) from the first migration, not retrofitted later. Every mutating write to a financial record happens inside a transaction that also writes an outbox event row.
- Caching: Redis for read-through caching of dashboard aggregate queries only — never as a system of record.
- Object storage: S3-compatible, signed URLs for all screenshot/voice-note access, never public buckets.
- Auth: NextAuth/Auth.js (Credentials + Google OAuth) at the BFF; NestJS guards for RBAC at the Core Service; TOTP 2FA required as step-up auth before broker connection and before tax report export specifically.
- Broker tokens: envelope-encrypted (AWS KMS-backed data keys), ciphertext only in Postgres, decrypted only inside a Temporal activity, never returned in any API response or client-visible log under any circumstance — enforce this with a response serializer denylist, and write a test asserting no token field ever appears in an HTTP response body.
- API: REST under `/api/v1/`, cursor-based pagination on all list endpoints, `Idempotency-Key` header required and enforced on all mutating endpoints, errors returned as `application/problem+json`, OpenAPI 3.1 spec generated from code (not hand-maintained).

**Coding standards:** strict TypeScript (`strict: true`, no implicit `any`), ESLint + Prettier enforced in CI (not just locally), all business logic (turnover calculation, P&L math, dedup logic, corporate-action adjustment math) implemented as pure, independently unit-testable functions separate from NestJS controllers/services — no business logic embedded directly in HTTP handlers or Temporal activities.

**Testing requirements, enforced in CI, not optional:** unit tests (Jest) for all business logic with ≥85% coverage on the `tax` and `broker` modules specifically; integration tests using Testcontainers against real Postgres/Redis; a Pact contract test suite per broker adapter, run nightly against sandbox credentials; Playwright E2E covering signup → connect broker (mocked in CI) → view trades → generate tax report; a k6 load test script targeting the dashboard endpoint at 10k trades/user.

**Security requirements:** run Semgrep and Trivy in CI on every PR; no secret ever committed (enforce with `gitleaks` pre-commit and CI check); rate limiting at both the edge (WAF/CDN) and per-endpoint (Redis token bucket) layers; every broker connection, adjustment accept/reject, and tax report generation writes an immutable audit log row.

**Observability requirements:** OpenTelemetry instrumentation wired in from Phase 1, not added later — every HTTP request and every Temporal activity execution must produce a trace correlated by a single trace ID across Core Service and Workflow tiers; structured JSON logging; Prometheus metrics for request latency/error rate per module and sync success rate per broker; health/readiness endpoints on every deployable.

**Deployment requirements:** Dockerfile per app; Helm charts per deployable; GitHub Actions pipeline: lint/typecheck/unit → build & scan (Trivy) → integration & contract tests → ArgoCD-managed deploy to staging → Playwright E2E against staging → manual approval → canary rollout to production via Argo Rollouts, gated on error-rate/latency SLO burn, with automatic rollback on breach. Terraform for all AWS infrastructure (Aurora, ElastiCache, S3, KMS, EKS, VPC) — no manual console changes permitted against production.

**Documentation requirements:** README per app with local setup (`docker-compose up` for Postgres/Redis/Temporal dev server), architecture decision records (ADRs) for each major choice in this prompt (why Temporal over BullMQ, why a modular monolith over microservices at launch, why KMS over Vault), and a CA-facing document explaining exactly how F&O turnover and speculative/non-speculative classification are computed, versioned per assessment year.

**Build order (do not deviate):**

1. **Phase 1 — Foundation & Manual Journal:** `apps/core` skeleton with Identity module (signup/login/2FA), Trades module (manual entry + CSV import with column-mapping wizard), Journal module (notes/tags/screenshots via S3), a basic Analytics module (cumulative P&L, win rate, calendar heatmap) computed on read (pre-aggregation comes in Phase 3). `apps/web` with auth pages, dashboard, trades table, trade detail. Full CI/CD, observability, and Terraform-provisioned infra stood up now, not deferred.
2. **Phase 2 — Broker Sync:** `apps/workflows` Temporal cluster; Zerodha `AuthProvider`/`TradeFetcher`/`InstrumentLookup` adapter first; `BrokerSyncWorkflow` with retry policy and circuit breaker around the HTTP client; `CorporateActionReconciliationWorkflow` with a Temporal signal for user accept/reject; dedup via workflow-ID-per-connection plus composite-key insert dedup; conflict-resolution rule between manual and broker-sourced trades implemented and tested explicitly.
3. **Phase 3 — Analytics, Strategies, Remaining Brokers:** Strategies module (leg grouping, combined P&L, auto-suggestion by underlying+time-window); full Analytics deep-dive (segment/time/tag performance); `daily_summaries` pre-aggregation cron; Upstox, Angel One, 5paisa, and IIFL adapters, each shipped with its own Pact contract suite before merging.
4. **Phase 4 — Tax Center, Community, Notifications, PWA:** Tax module with versioned `tax_rulesets`, `tax_reports` snapshot generation, reconciliation diff against broker contract notes, PDF/CSV export; Community module with k-anonymity floor enforced before any public stat is shown and risk-adjusted (not raw profit %) leaderboard scoring; Notifications module (email, web push via VAPID, Telegram bot); PWA service worker for offline manual entry with the conflict-resolution rule from Phase 2 applied on reconnect.

Deliver each phase as a working, tested, deployed increment with its own PR(s), not as one final combined submission.

---

*End of document.*