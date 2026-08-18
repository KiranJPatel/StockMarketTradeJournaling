-- Phase 3: adds the remaining broker adapters (Upstox, Angel One,
-- 5paisa, IIFL) to the BrokerName enum. Postgres requires ALTER TYPE ...
-- ADD VALUE as its own statement outside a multi-statement transaction
-- block in older versions; each line here runs as its own implicit
-- transaction under psql's default settings, which is what these need.
ALTER TYPE "BrokerName" ADD VALUE 'UPSTOX';
ALTER TYPE "BrokerName" ADD VALUE 'ANGEL_ONE';
ALTER TYPE "BrokerName" ADD VALUE 'FIVEPAISA';
ALTER TYPE "BrokerName" ADD VALUE 'IIFL';
