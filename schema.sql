-- User Payout Management System - Relational Schema (PostgreSQL syntax)
-- The in-memory store in src/models/index.js mirrors this schema 1:1,
-- so this is the reference design for the production version.

CREATE TABLE users (
    id              VARCHAR(64) PRIMARY KEY,
    name            VARCHAR(255),
    balance         NUMERIC(14,2) NOT NULL DEFAULT 0,   -- cached, derived from wallet_transactions
    last_withdrawal_at TIMESTAMPTZ,                      -- drives the 24h throttle
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE brands (
    id              VARCHAR(64) PRIMARY KEY,
    name            VARCHAR(255) NOT NULL
);

CREATE TABLE sales (
    id              VARCHAR(64) PRIMARY KEY,
    user_id         VARCHAR(64) NOT NULL REFERENCES users(id),
    brand_id        VARCHAR(64) NOT NULL REFERENCES brands(id),
    earning         NUMERIC(14,2) NOT NULL CHECK (earning > 0),
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sales_user_status ON sales(user_id, status);

-- 1:1 with sales. Its mere existence for a sale_id IS the idempotency guard
-- for the advance-payout job -- enforced by the PRIMARY KEY, not app logic alone.
CREATE TABLE advance_payouts (
    sale_id         VARCHAR(64) PRIMARY KEY REFERENCES sales(id),
    user_id         VARCHAR(64) NOT NULL REFERENCES users(id),
    amount          NUMERIC(14,2) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 1:1 with sales. Its existence is the idempotency guard for reconciliation.
CREATE TABLE sale_settlements (
    sale_id         VARCHAR(64) PRIMARY KEY REFERENCES sales(id),
    user_id         VARCHAR(64) NOT NULL REFERENCES users(id),
    type            VARCHAR(16) NOT NULL CHECK (type IN ('approved', 'rejected')),
    earning         NUMERIC(14,2) NOT NULL,
    advance_paid    NUMERIC(14,2) NOT NULL DEFAULT 0,
    final_amount    NUMERIC(14,2) NOT NULL,  -- can be negative (rejected claw-back)
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE withdrawals (
    id              VARCHAR(64) PRIMARY KEY,
    user_id         VARCHAR(64) NOT NULL REFERENCES users(id),
    amount          NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    status          VARCHAR(16) NOT NULL DEFAULT 'processing'
                        CHECK (status IN ('processing', 'completed', 'failed', 'rejected', 'cancelled')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_withdrawals_user_created ON withdrawals(user_id, created_at DESC);

-- Append-only audit trail. Every single balance mutation in the system,
-- of any kind, is recorded here. user.balance can always be rebuilt by
-- summing this table, so the cached balance can never silently drift
-- without a way to detect/correct it.
CREATE TABLE wallet_transactions (
    id              VARCHAR(64) PRIMARY KEY,
    user_id         VARCHAR(64) NOT NULL REFERENCES users(id),
    type            VARCHAR(32) NOT NULL CHECK (type IN (
                        'ADVANCE_CREDIT', 'SETTLEMENT_CREDIT', 'SETTLEMENT_DEBIT',
                        'WITHDRAWAL_DEBIT', 'WITHDRAWAL_REVERSAL'
                    )),
    amount          NUMERIC(14,2) NOT NULL,   -- signed: positive = credit, negative = debit
    ref_id          VARCHAR(64) NOT NULL,     -- sale_id or withdrawal_id that caused this entry
    balance_after   NUMERIC(14,2) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_wallet_txn_user ON wallet_transactions(user_id, created_at);
