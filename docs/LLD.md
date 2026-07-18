# Low-Level Design — User Payout Management System

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ SALES : has
    USERS ||--o{ WITHDRAWALS : initiates
    USERS ||--o{ WALLET_TRANSACTIONS : owns
    BRANDS ||--o{ SALES : "sold under"
    SALES ||--o| ADVANCE_PAYOUTS : "may have"
    SALES ||--o| SALE_SETTLEMENTS : "settles to"

    USERS {
        string id PK
        numeric balance
        timestamp last_withdrawal_at
    }
    SALES {
        string id PK
        string user_id FK
        string brand_id FK
        numeric earning
        string status
    }
    ADVANCE_PAYOUTS {
        string sale_id PK "1:1 with sale, its existence = idempotency guard"
        string user_id FK
        numeric amount
    }
    SALE_SETTLEMENTS {
        string sale_id PK "1:1 with sale, its existence = idempotency guard"
        string user_id FK
        string type
        numeric advance_paid
        numeric final_amount
    }
    WITHDRAWALS {
        string id PK
        string user_id FK
        numeric amount
        string status
    }
    WALLET_TRANSACTIONS {
        string id PK
        string user_id FK
        string type
        numeric amount
        string ref_id
    }
```

Full DDL: [`schema.sql`](../schema.sql).

## 2. Class Design

```
SaleService
  + createSale({userId, brand, earning}) -> Sale
  + getSale(saleId) -> Sale
  + listByUser(userId) -> Sale[]
  + listPending() -> Sale[]

AdvancePayoutService
  + runJob(userId?) -> AdvancePayout[]      // idempotent batch job
  + getAdvanceForSale(saleId) -> AdvancePayout | null

ReconciliationService
  + reconcile(saleId, status) -> SaleSettlement       // idempotent, single sale
  + reconcileBatch([{saleId, status}]) -> {results, errors}

WithdrawalService
  + initiate(userId, amount) -> Withdrawal            // enforces 24h throttle + balance check
  + complete(withdrawalId) -> Withdrawal
  + recoverFailedPayout(withdrawalId, reason) -> Withdrawal   // Q2
  + listByUser(userId) -> Withdrawal[]

WalletService
  + applyTransaction(userId, amount, type, refId) -> WalletTransaction  // ONLY writer of balance
  + getBalance(userId) -> number
  + getLedger(userId) -> WalletTransaction[]
```

**Design principle: single writer for money.** Every balance change — advance
credit, settlement credit/debit, withdrawal debit, failed-payout reversal —
flows through `WalletService.applyTransaction`. No other service touches
`user.balance` directly. This means:
- There is exactly one audit trail (`wallet_transactions`) for every rupee that moves.
- The cached balance can always be verified/rebuilt by summing the ledger.
- Adding a new money-movement reason later (e.g. bonuses, penalties) doesn't require touching withdrawal/reconciliation logic.

## 3. Key Workflows

### 3.1 Advance Payout Job
1. Job scans `sales` where `status = 'pending'`.
2. For each sale, checks whether an `advance_payouts` row already exists for that `sale_id`.
3. If not: computes `amount = earning * 0.10`, inserts the `advance_payouts` row, and credits the user's wallet.
4. If yes: skip.

**Why this is safe to run N times:** the `advance_payouts` table has `sale_id`
as its **primary key**. Step 2's existence-check plus that PK constraint
means even a race between two concurrent job runs can produce at most one
row per sale — the DB itself rejects the second insert (in the reference
in-memory implementation, a `Map` keyed by `sale_id` gives the same
guarantee). The job never asks "has this sale gotten an advance recently" —
it asks "does this sale have an advance record at all", which is
unambiguous and immune to being run at any frequency.

### 3.2 Reconciliation
1. Admin calls `reconcile(saleId, 'approved' | 'rejected')`.
2. Sale must currently be `pending` — otherwise reject with 409 (already reconciled).
3. Look up any existing `advance_payouts` row for `advance_paid` (defaults to 0 if the advance job never ran for this sale).
4. Compute:
   - `approved`: `final_amount = earning - advance_paid`
   - `rejected`: `final_amount = -advance_paid`
5. Persist a `sale_settlements` row (also `sale_id`-keyed, so it can't be double-inserted) and update `sales.status`.
6. Credit/debit the wallet via `WalletService`.

### 3.3 Withdrawal + 24h Throttle
1. `initiate(userId, amount)` checks `amount <= balance`.
2. Checks `now - user.last_withdrawal_at < 24h` → if true, reject with 429.
3. Debits the wallet immediately (funds are "in flight"), creates a `withdrawals` row with `status='processing'`, sets `last_withdrawal_at = now`.
4. An external payment gateway callback later calls either `complete()` or `recoverFailedPayout()`.

### 3.4 Failed Payout Recovery (Q2)
1. Gateway reports a `processing` withdrawal as `failed` / `rejected` / `cancelled`.
2. `recoverFailedPayout` credits the amount back to the wallet (`WITHDRAWAL_REVERSAL`).
3. It also **rolls back `last_withdrawal_at`** to whatever it was *before* this withdrawal — but only if no newer withdrawal has since been initiated (guards against out-of-order gateway callbacks). This means a failed withdrawal doesn't cost the user their daily slot, exactly as required: *"Allow the user to initiate another withdrawal for that amount."*

## 4. API Endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/sales` | Create a sale (`status='pending'`) |
| GET | `/api/sales/:saleId` | Fetch a sale |
| GET | `/api/users/:userId/sales` | List a user's sales |
| POST | `/api/jobs/advance-payout/run` | Run the (idempotent) advance-payout batch job |
| POST | `/api/admin/sales/:saleId/reconcile` | Reconcile one sale (`{status}`) |
| POST | `/api/admin/sales/reconcile-batch` | Reconcile many sales (`{items:[{saleId,status}]}`) |
| GET | `/api/users/:userId/wallet` | Current withdrawable balance |
| GET | `/api/users/:userId/ledger` | Full transaction audit trail |
| POST | `/api/users/:userId/withdrawals` | Initiate a withdrawal (`{amount}`) |
| POST | `/api/withdrawals/:id/complete` | Mark a withdrawal successful |
| POST | `/api/withdrawals/:id/recover` | Recover a failed/rejected/cancelled withdrawal (`{reason}`) |
| GET | `/api/users/:userId/withdrawals` | List a user's withdrawals |

## 5. Edge Cases Handled

- **Advance-payout job run multiple times** → no double advance (idempotent via `sale_id` PK).
- **Reconciling a sale twice** → rejected with 409.
- **Reconciling a sale that never got an advance** → `advance_paid` defaults to 0; full earning is credited on approval, nothing is clawed back on rejection.
- **Withdrawal with insufficient balance** → rejected with 400 before any state change.
- **Second withdrawal within 24h** → rejected with 429, includes the next-eligible timestamp.
- **Rejected sale where the advance already exceeds remaining earnings** → wallet balance simply goes negative (the system tracks a running ledger, not a floor-at-zero wallet); this is intentional — it correctly represents money the user owes back, and future settlements/withdrawals net against it. Withdrawals are still blocked while balance ≤ 0.
- **Out-of-order gateway callbacks** (e.g. `recover` arrives after a newer withdrawal was already initiated) → the 24h-slot rollback only fires if `last_withdrawal_at` still matches the failed withdrawal's own timestamp, so a newer legitimate throttle window is never accidentally cleared.
- **Concurrent job runs racing on the same sale** → guarded by the same idempotency key used for the single-run case (PK / Map key), not by a separate lock.

## 6. Trade-offs & Design Decisions

- **Ledger-based wallet vs. simple balance field.** Chose an append-only `wallet_transactions` table as the source of truth, with `balance` as a cache. Costs a bit more write volume, but makes the whole system auditable and debuggable — any balance dispute can be traced to an exact set of transactions, which matters a lot for anything touching real money.
- **1:1 keyed idempotency tables vs. a status flag on `sales`.** Using `advance_payouts.sale_id` and `sale_settlements.sale_id` as primary keys (rather than e.g. a `sales.advance_paid_flag` boolean) means the *insert itself* is the idempotency check, enforced by the database, not by application code that could have a bug. It also naturally stores the advance amount/settlement details without a second table lookup.
- **In-memory store for this submission vs. a real DB.** Given the timeline, the working implementation uses in-memory `Map`s that mirror the SQL schema exactly (see `src/models/index.js`). `schema.sql` is the production-intended schema; swapping storage engines only touches the models layer, not the services or API — this was a deliberate boundary.
- **Throttle by "last withdrawal initiated" vs. "last successful withdrawal".** Chose to throttle on *initiation* (funds are debited immediately) because that's when the system commits to processing a payout and is the simplest mental model for users. Q2 is handled as an explicit exception path (roll back the timer on failure) rather than changing the throttle's basic definition to "last success", which would have made the initiation flow ambiguous about whether funds are held during processing.
- **Balance allowed to go negative.** Alternative would be to floor withdrawable balance at 0 and track a separate "amount owed" field. Went with a single signed ledger because it's simpler and mathematically equivalent — a negative balance already fully expresses "owed back", and withdrawals independently check `amount <= balance` so a negative balance can never be withdrawn against.
