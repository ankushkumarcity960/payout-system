const express = require('express');
const { SaleService, AppError } = require('../services/saleService');
const AdvancePayoutService = require('../services/advancePayoutService');
const ReconciliationService = require('../services/reconciliationService');
const WithdrawalService = require('../services/withdrawalService');
const WalletService = require('../services/walletService');

const app = express();
app.use(express.json());

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------------------------------------------------------------- Sales ----

// Create a sale (defaults to status='pending')
app.post(
  '/api/sales',
  asyncHandler(async (req, res) => {
    const sale = SaleService.createSale(req.body);
    res.status(201).json(sale);
  })
);

app.get(
  '/api/sales/:saleId',
  asyncHandler(async (req, res) => {
    res.json(SaleService.getSale(req.params.saleId));
  })
);

app.get(
  '/api/users/:userId/sales',
  asyncHandler(async (req, res) => {
    res.json(SaleService.listByUser(req.params.userId));
  })
);

// ------------------------------------------------------ Advance Payout ----

// Trigger the advance-payout batch job. Safe to call repeatedly (idempotent).
// Optional body: { userId } to scope the run to one user.
app.post(
  '/api/jobs/advance-payout/run',
  asyncHandler(async (req, res) => {
    const { userId } = req.body || {};
    const results = AdvancePayoutService.runJob(userId || null);
    res.json({ processed: results.length, advancePayouts: results });
  })
);

// ------------------------------------------------------ Reconciliation ----

app.post(
  '/api/admin/sales/:saleId/reconcile',
  asyncHandler(async (req, res) => {
    const settlement = ReconciliationService.reconcile(req.params.saleId, req.body.status);
    res.json(settlement);
  })
);

// Bulk reconcile: body = { items: [{ saleId, status }, ...] }
app.post(
  '/api/admin/sales/reconcile-batch',
  asyncHandler(async (req, res) => {
    const { items } = req.body;
    res.json(ReconciliationService.reconcileBatch(items || []));
  })
);

// -------------------------------------------------------------- Wallet ----

app.get(
  '/api/users/:userId/wallet',
  asyncHandler(async (req, res) => {
    const { userId } = req.params;
    res.json({ userId, balance: WalletService.getBalance(userId) });
  })
);

app.get(
  '/api/users/:userId/ledger',
  asyncHandler(async (req, res) => {
    res.json(WalletService.getLedger(req.params.userId));
  })
);

// ---------------------------------------------------------- Withdrawals ----

app.post(
  '/api/users/:userId/withdrawals',
  asyncHandler(async (req, res) => {
    const withdrawal = WithdrawalService.initiate(req.params.userId, req.body.amount);
    res.status(201).json(withdrawal);
  })
);

app.post(
  '/api/withdrawals/:id/complete',
  asyncHandler(async (req, res) => {
    res.json(WithdrawalService.complete(req.params.id));
  })
);

// body: { reason: 'failed' | 'rejected' | 'cancelled' }
app.post(
  '/api/withdrawals/:id/recover',
  asyncHandler(async (req, res) => {
    res.json(WithdrawalService.recoverFailedPayout(req.params.id, req.body.reason));
  })
);

app.get(
  '/api/users/:userId/withdrawals',
  asyncHandler(async (req, res) => {
    res.json(WithdrawalService.listByUser(req.params.userId));
  })
);

// ------------------------------------------------------------ Fallbacks ----

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// Centralized error handler - AppError carries an intentional statusCode,
// anything else is treated as a 500.
app.use((err, req, res, next) => {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Payout system listening on port ${PORT}`));
}

module.exports = app;
