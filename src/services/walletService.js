const { getOrCreateUser, ledger } = require('../models');
const { nextId } = require('../utils/idGenerator');

/**
 * All balance mutations MUST go through this service. This guarantees:
 *  - a single place that updates `user.balance`
 *  - a full audit trail (append-only ledger) for every credit/debit
 *  - balance can always be recomputed/reconciled from the ledger if it ever drifts
 */
class WalletService {
  /**
   * @param {string} userId
   * @param {number} amount - positive number to credit, negative to debit
   * @param {string} type - transaction type, e.g. 'ADVANCE_CREDIT'
   * @param {string} refId - id of the originating entity (saleId, withdrawalId, etc.)
   */
  static applyTransaction(userId, amount, type, refId) {
    const user = getOrCreateUser(userId);
    user.balance = round2(user.balance + amount);

    const entry = {
      id: nextId('txn'),
      userId,
      type,
      amount: round2(amount),
      refId,
      balanceAfter: user.balance,
      createdAt: new Date(),
    };
    ledger.push(entry);
    return entry;
  }

  static getBalance(userId) {
    return getOrCreateUser(userId).balance;
  }

  static getLedger(userId) {
    return ledger.filter((t) => t.userId === userId);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = WalletService;
