const { saleSettlements } = require('../models');
const { nextId } = require('../utils/idGenerator');
const { SaleService, AppError } = require('./saleService');
const AdvancePayoutService = require('./advancePayoutService');
const WalletService = require('./walletService');

/**
 * Reconciles a single sale: admin moves it from `pending` to `approved` or
 * `rejected`, and the user's final payout for that sale is settled against
 * whatever advance was already paid.
 *
 *   approved -> finalAmount = earning - advancePaid   (credit remaining)
 *   rejected -> finalAmount = -advancePaid            (claw back the advance)
 *
 * Idempotency: a SaleSettlement is keyed 1:1 by saleId. Once a sale has been
 * settled it cannot be settled again (the sale's status is also no longer
 * `pending`, so a second attempt is rejected on two independent grounds).
 *
 * Note: `advancePaid` is read from the AdvancePayout record if one exists;
 * if the advance-payout job never ran for this sale (edge case), advancePaid
 * defaults to 0 and the full earning is credited/nothing is clawed back.
 */
class ReconciliationService {
  static reconcile(saleId, newStatus) {
    if (!['approved', 'rejected'].includes(newStatus)) {
      throw new AppError(400, "status must be 'approved' or 'rejected'");
    }

    const sale = SaleService.getSale(saleId);

    if (sale.status !== 'pending') {
      throw new AppError(409, `Sale ${saleId} already reconciled as '${sale.status}'`);
    }
    if (saleSettlements.has(saleId)) {
      // Defensive: should be unreachable given the status check above, but
      // guards against any future path that mutates status without settling.
      throw new AppError(409, `Sale ${saleId} already has a settlement record`);
    }

    const advance = AdvancePayoutService.getAdvanceForSale(saleId);
    const advancePaid = advance ? advance.amount : 0;

    const finalAmount =
      newStatus === 'approved' ? round2(sale.earning - advancePaid) : round2(-advancePaid);

    sale.status = newStatus;
    sale.updatedAt = new Date();

    const settlement = {
      id: nextId('settle'),
      saleId,
      userId: sale.userId,
      type: newStatus,
      earning: sale.earning,
      advancePaid,
      finalAmount,
      createdAt: new Date(),
    };
    saleSettlements.set(saleId, settlement);

    WalletService.applyTransaction(
      sale.userId,
      finalAmount,
      newStatus === 'approved' ? 'SETTLEMENT_CREDIT' : 'SETTLEMENT_DEBIT',
      saleId
    );

    return settlement;
  }

  /** Bulk reconcile, e.g. from a CSV/admin-panel batch update. Each sale is settled independently and atomically. */
  static reconcileBatch(items) {
    // items: [{ saleId, status }]
    const results = [];
    const errors = [];
    for (const { saleId, status } of items) {
      try {
        results.push(this.reconcile(saleId, status));
      } catch (err) {
        errors.push({ saleId, error: err.message });
      }
    }
    return { results, errors };
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = ReconciliationService;
