# Data Processing Register — DPDP Act 2023

Required by `Stock_Journal_Architecture_Redesign.md`'s DPDP Act 2023
posture section ("explicit data processing register, consent capture
for community/public-profile opt-in, data subject deletion workflow...")
and its Phase 4 checklist ("DPDP data processing register complete;
deletion workflow tested end-to-end"). This document is the register;
the deletion workflow it references is `IdentityService.deleteAccount`
(`DELETE /auth/me`) — see the main README's "Hardening pass" section for
how that was built and verified.

This is a living document — update it whenever a migration adds a table
or column that stores personal data, per the "Maintenance" note at the
bottom.

## How to read this register

For each category of personal data processed: what it is, where it
lives (table/column), why it's collected, the legal basis under DPDP,
how long it's kept, and what happens to it when a data principal
(the person the data is about) exercises their deletion right.

**Legal basis key** — DPDP Act 2023 recognizes processing on the basis
of a data principal's **consent** (explicit, informed, given for a
specific purpose) or a small set of **legitimate use** exceptions
(Section 7) that don't require consent, e.g. performing a contract the
person is party to. This product's processing is consent-based
throughout: creating an account is itself the mechanism by which consent
is given for the account/trade-journaling purposes below, and the
community leaderboard is separately, explicitly opt-in.

---

## 1. Account & authentication data

| | |
|---|---|
| **What** | Email, password hash, display name, TOTP secret + recovery code hashes, role, session/refresh-token metadata |
| **Where** | `users` table — `email`, `password_hash`, `display_name`, `totp_secret`, `recovery_code_hashes`, `role`, `token_version` |
| **Why** | Account creation, authentication, 2FA, session management — the product cannot function without this |
| **Legal basis** | Consent (given at signup) |
| **Retention** | Until account deletion (`DELETE /auth/me`) or account inactivity policy (none currently automated — see "Known gaps") |
| **On deletion** | Row hard-deleted. Password hash and TOTP secret are never retained anywhere else (not logged, not in audit_log metadata). |
| **Sensitive?** | Password hash and TOTP secret are the highest-sensitivity fields in this register — see `ResponseDenylistInterceptor` for defense-in-depth against ever including them in an API response, on top of DTOs never selecting them. |

## 2. Email verification & communication

| | |
|---|---|
| **What** | Email-verification token hash + expiry |
| **Where** | `users.email_verification_token_hash`, `users.email_verification_expires_at` |
| **Why** | Confirms the signup email address is real and reachable |
| **Legal basis** | Consent (implicit in signup) |
| **Retention** | Token cleared (set to NULL) once verified or superseded by a resend; the surrounding `users` row's retention is per Section 1 |
| **On deletion** | Deleted with the `users` row |

## 3. Trade & journal data (the core product)

| | |
|---|---|
| **What** | Every trade (symbol, side, quantity, price, timestamps), journal notes, screenshots, strategies/legs |
| **Where** | `trades`, `journal_entries`, `strategies`, `strategy_legs` |
| **Why** | This IS the product — a trade journal | 
| **Legal basis** | Consent (given at signup; this is the primary purpose the person signed up for) |
| **Retention** | Until account deletion. No automatic pruning — a trade journal's entire value is the historical record. |
| **On deletion** | All rows hard-deleted (`deleteAccount`, in FK-dependency order — see that method's doc comment) |

## 4. Broker connection & synced trade data

| | |
|---|---|
| **What** | Which broker(s) are linked, envelope-encrypted access/refresh tokens, sync history |
| **Where** | `broker_connections` (tokens encrypted — see `EncryptionService`), `sync_runs` |
| **Why** | Automatic trade import, the product's core Phase 2 feature |
| **Legal basis** | Consent (explicit action to connect a broker; step-up 2FA required — see `TotpStepUpGuard`) |
| **Retention** | Until disconnected (`DELETE /broker/connections/:id`, which revokes but doesn't delete the row — see `BrokerService.disconnect`) or account deletion |
| **On deletion** | Rows hard-deleted. The plaintext broker access/refresh tokens are decrypted in exactly one place (`fetchTradesFromBrokerActivity`, apps/workflows) and never persisted in plaintext anywhere — see the main README's "Broker sync & corporate actions" section. |
| **Sensitive?** | Broker tokens are the second-highest-sensitivity category here — a leaked token grants read (and on some brokers, trading) access to the person's real brokerage account. This is the specific "worst case that actually matters" the architecture doc's threat-modeling review called for. |

## 5. Tax reports

| | |
|---|---|
| **What** | Generated capital-gains/turnover computations, snapshotted per report, plus a running loss-carryforward ledger (unabsorbed losses from one year, available to reduce a future year's taxable gains — see `modules/tax/business-logic/loss-carryforward.ts`) |
| **Where** | `tax_reports`, `tax_loss_carryforwards` |
| **Why** | Tax-filing assistance (explicitly NOT tax advice — see the main README's Tax module section) |
| **Legal basis** | Consent (explicit action — `POST /tax/reports` generates a report; a carryforward row is a byproduct of that same action, never created independently) |
| **Retention** | `tax_reports`: immutable snapshots, kept until account deletion by design (see that model's own doc comment — "CA opens this again in December and sees the same numbers"). `tax_loss_carryforwards`: kept until fully consumed, expired (8 years for most loss types, 4 for speculative — see loss-carryforward.ts), or account deletion, whichever comes first. |
| **On deletion** | Both hard-deleted with the account. `tax_loss_carryforwards` has a real foreign key to `users` (unlike most tables in this register) — `IdentityService.deleteAccount` deletes these rows explicitly before the user row itself, not just for DPDP completeness but because the database would otherwise reject the deletion outright. |

## 6. Community leaderboard (opt-in only) and its moderation

| | |
|---|---|
| **What** | A chosen handle (never real name/email), opt-in flag, and (new) a ban flag + reason set by an admin resolving a moderation report; plus the reports themselves — who reported whom, and why |
| **Where** | `community_profiles` (`handle`, `opted_in`, `banned`, `banned_reason`), `community_reports` |
| **Why** | Optional, gamified peer comparison — the moderation layer exists because opt-in consent alone doesn't stop someone choosing an abusive handle |
| **Legal basis** | **Separate, explicit consent** for opting in — this is the one place in the product where consent is a distinct, opt-in action rather than bundled into signup. `opted_in` defaults to `false`; a row only appears on the public leaderboard when true, not banned, AND the k-anonymity gate in `community/business-logic/leaderboard.ts` is satisfied. Filing or being the subject of a moderation report is not itself consent-based — any authenticated user can report a handle, the same way any platform allows reporting abuse regardless of the reported party's consent to be reported. |
| **Retention** | Profile: until opted out or account deletion. Reports: until account deletion (either party) — unlike `audit_log`, a moderation report has no comparable "security audit trail" justification for surviving the account it's about. |
| **On deletion** | Both hard-deleted with the account. `community_reports` has no foreign key (same reasoning as `audit_log`/`notification_log` — see those entries) but `IdentityService.deleteAccount` still explicitly deletes matching rows in BOTH directions (reports the departing user filed, and reports filed against them) for DPDP correctness — the absence of a DB-enforced FK here is an implementation detail, not a signal that erasure doesn't apply. |

## 7. Notification preferences & delivery

| | |
|---|---|
| **What** | Channel preferences (email/push/Telegram), web-push subscription endpoints, a send log |
| **Where** | `notification_preferences`, `push_subscriptions`, `notification_log` |
| **Why** | Operational notifications (sync completed, adjustment pending, etc.) |
| **Legal basis** | Consent (implicit in signup for transactional notifications; each channel is independently toggleable) |
| **Retention** | `notification_log` is operational telemetry, not a compliance record (see that model's own doc comment) — no automated pruning exists yet, a real gap for an ops process to add (see "Known gaps") |
| **On deletion** | All three tables' rows for the user are hard-deleted — see `deleteAccount`. |

## 8. Security & audit trail — the one deliberate exception

| | |
|---|---|
| **What** | Action log: who did what, to which entity, when |
| **Where** | `audit_log` |
| **Why** | Security investigation, fraud detection, and — concretely — proving a deletion request was actually honored |
| **Legal basis** | Legitimate use (Section 7) — a security/compliance record, not a record processed for the data principal's own benefit |
| **Retention** | **Permanent, and deliberately survives account deletion.** `audit_log` has no foreign key to `users` at all (by design — see that model's schema doc comment) and is append-only, enforced by a DB trigger that rejects UPDATE/DELETE outright (verified directly: even a manual `DELETE FROM audit_log` in this repo's own build process was rejected by the trigger, not just by application code choosing not to call it). |
| **On deletion** | Rows are **not** deleted. This is the one deliberate, documented exception to "genuine erasure" in this register, and it's a standard, defensible resolution of a real tension in every "right to erasure" regime: erasure applies to *personal* data (which is deleted — see Sections 1–7), not to the security record that a lawful request was received and fulfilled. Once `deleteAccount` finishes, an `audit_log` row's `user_id` is an orphaned UUID that can never be resolved back to an email, name, or any other identifying fact about the person again — pseudonymized, not identifying. |

## What's explicitly NOT in scope for this register

- **Data residency** (DPDP also expects India-only data storage/processing for this kind of financial PII) is an infrastructure/deployment concern — which cloud region a database or KMS key lives in — not something this codebase's application layer controls. No Terraform/infra provisioning exists yet in this repository (see the main README's opening line); this register will need a corresponding entry once that infra is provisioned, naming the actual region(s) in use.
- **Third-party sub-processors** (SMTP provider, hosting, KMS provider) aren't named here because none are pinned down yet — `SMTP_HOST` etc. are placeholder env vars, and `LocalKmsProvider` is explicitly a dev-only stand-in for AWS KMS (see `EncryptionService`'s doc comment). Fill this section in once real vendors are chosen.

## Maintenance

Update this register whenever a migration adds a table or column that
stores personal data about a data principal. As a checklist for that
moment: does `IdentityService.deleteAccount` need a new
`tx.<model>.deleteMany({ where: { userId } })` line for the new table?
If yes, add both the register entry above and the deletion line in the
same change — the two are meant to stay in lockstep, not drift apart.
