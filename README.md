# Payout System — User Payout Management (SDE Intern Assignment)

Low-Level Design + working implementation for:
1. **Advance Payout** — 10% of earnings on every pending sale, idempotent job.
2. **Reconciliation** — final payout calculation on approve/reject, netted against any advance already paid.
3. **Withdrawal Restriction** — one withdrawal per user every 24 hours.
4. **Failed Payout Recovery** — cancelled/rejected/failed payouts are credited back and the user can retry immediately.

Full design write-up (ER diagram, class design, edge cases, trade-offs): **[`docs/LLD.md`](docs/LLD.md)**
Relational schema (production-intended): **[`schema.sql`](schema.sql)**

## Stack
Node.js + Express. Storage is an in-memory layer (`src/models/index.js`) whose
object shapes mirror `schema.sql` 1:1, so it's a drop-in swap for a real DB
without touching any service logic — kept this way to stay dependency-light
and fast to run/grade.

## Setup

```bash
npm install
npm start        # starts the API on http://localhost:3000
npm test         # runs the test suite (business-logic + the assignment's worked example)
```

## Project Structure

```
src/
  models/index.js          in-memory tables (mirrors schema.sql)
  services/
    saleService.js          create/fetch sales
    advancePayoutService.js 10% advance payout job (idempotent)
    reconciliationService.js final payout calc on approve/reject
    withdrawalService.js    24h throttle + failed-payout recovery
    walletService.js        single writer for all balance changes + audit ledger
  api/server.js              Express routes
tests/test.js                 business-logic tests, incl. the assignment's ₹68 worked example
docs/LLD.md                   full design doc
schema.sql                    production SQL schema
```

## Quick Walkthrough (matches the assignment's worked example)

```bash
# 1. Create 3 sales of ₹40 each for john_doe
curl -X POST localhost:3000/api/sales -H 'Content-Type: application/json' \
  -d '{"userId":"john_doe","brand":"brand_1","earning":40}'
# ...repeat 3x

# 2. Run the advance payout job -> credits 10% of each pending sale (₹4 x 3 = ₹12)
curl -X POST localhost:3000/api/jobs/advance-payout/run -H 'Content-Type: application/json' \
  -d '{"userId":"john_doe"}'

# 3. Reconcile: 1 rejected, 2 approved
curl -X POST localhost:3000/api/admin/sales/sale_1/reconcile -d '{"status":"rejected"}' -H 'Content-Type: application/json'
curl -X POST localhost:3000/api/admin/sales/sale_2/reconcile -d '{"status":"approved"}' -H 'Content-Type: application/json'
curl -X POST localhost:3000/api/admin/sales/sale_3/reconcile -d '{"status":"approved"}' -H 'Content-Type: application/json'

# 4. Check wallet + full audit trail
curl localhost:3000/api/users/john_doe/wallet     # balance = 80 (12 advance + 68 net settlement)
curl localhost:3000/api/users/john_doe/ledger      # every transaction, itemized

# 5. Withdraw (throttled to 1 per 24h)
curl -X POST localhost:3000/api/users/john_doe/withdrawals -d '{"amount":50}' -H 'Content-Type: application/json'

# 6. Simulate a failed payout -> money credited back, 24h slot freed immediately
curl -X POST localhost:3000/api/withdrawals/wd_1/recover -d '{"reason":"failed"}' -H 'Content-Type: application/json'
```

See `docs/LLD.md` §4 for the full API reference and §5 for edge cases handled.
