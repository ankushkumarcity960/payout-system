const { sales, advancePayouts } = require('../models');
const { nextId } = require('../utils/idGenerator');
const WalletService = require('./walletService');

const ADVANCE_RATE = 0.10;

/**
 * Runs the advance-payout job.
 *
 * Idempotency: an AdvancePayout row is keyed 1:1 by saleId. Before creating
 * a new one we check `advancePayouts.has(saleId)`. This means running the
 * job twice (cron misfire, retry, manual re-trigger) can NEVER double-pay a
 * sale, because the second run simply skips sales that already have an
 * advance payout record — regardless of how many times the job executes.
 *
 * Only `pending` sales are eligible. Sales that have already moved to
 * approved/rejected are no longer eligible for an advance (they should have
 * already been reconciled).
 */
class AdvancePayoutService {
  static runJob(userId = null) {
    const eligibleSales = [...sales.values()].filter(
      (s) => s.status === 'pending' && (!userId || s.userId === userId) && !advancePayouts.has(s.id)
    );

    const results = [];

    for (const sale of eligibleSales) {
      // Guard is redundant with the filter above but kept for safety in case
      // of concurrent job invocations racing on the same sale.
      if (advancePayouts.has(sale.id)) continue;

      const amount = round2(sale.earning * ADVANCE_RATE);

      const advance = {
        id: nextId('adv'),
        saleId: sale.id,
        userId: sale.userId,
        amount,
        createdAt: new Date(),
      };
      advancePayouts.set(sale.id, advance);

      WalletService.applyTransaction(sale.userId, amount, 'ADVANCE_CREDIT', sale.id);

      results.push(advance);
    }

    return results;
  }

  static getAdvanceForSale(saleId) {
    return advancePayouts.get(saleId) || null;
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = AdvancePayoutService;
