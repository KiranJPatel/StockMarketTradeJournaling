-- Seeds a starting TaxRuleset for the two assessment years most likely
-- to be relevant right after a fresh deploy, using the exact figures
-- already exercised by tax-computation.spec.ts's test fixtures (current
-- post-Budget-2024 rates: 20% STCG / 12.5% LTCG under sections 111A/112A,
-- Rs 1,25,000 LTCG exemption, Rs 1 crore tax-audit turnover threshold) —
-- so this is a real, defensible default, not a placeholder. An admin can
-- always correct it later via POST /tax/rulesets (TaxService.createRuleset),
-- which adds a new version rather than mutating these rows.
--
-- Without this seed, TaxService.generateReport 404s unconditionally for
-- every user until an admin manually creates a ruleset — there was
-- previously no admin endpoint AND no seed data, so the tax report
-- feature was unreachable out of the box.
INSERT INTO "tax_rulesets" (
  "id", "assessment_year", "version", "stcg_rate_pct", "ltcg_rate_pct",
  "ltcg_exemption_threshold", "equity_holding_period_months",
  "tax_audit_turnover_threshold", "notes", "created_at"
) VALUES
  (
    gen_random_uuid(), '2026-27', 1, 20.00, 12.50,
    125000.0000, 12,
    10000000.0000, 'Seeded default — Budget 2024 rates (post 23 Jul 2024). Verify before relying on this for filing.',
    now()
  ),
  (
    gen_random_uuid(), '2027-28', 1, 20.00, 12.50,
    125000.0000, 12,
    10000000.0000, 'Seeded default — Budget 2024 rates (post 23 Jul 2024). Verify before relying on this for filing.',
    now()
  )
ON CONFLICT ("assessment_year", "version") DO NOTHING;
