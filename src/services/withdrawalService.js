const { withdrawals, getOrCreateUser } = require('../models');
const { nextId } = require('../utils/idGenerator');
const { AppError } = require('./saleService');
const WalletService = require('./walletService');

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const TERMINAL_FAILURE_STATUSES = ['failed', 'rejected', 'cancelled'];

/**
 * Handles user-initiated withdrawals and the 24-hour throttle (Q1 rule 3),
 * plus recovery of failed/cancelled/rejected payouts (Q2).
 *
 * 24-hour rule: `user.lastWithdrawalAt` is set when a withdrawal is
 * INITIATED, and checked on every new withdrawal request. Crucially, if a
 * withdrawal later fails/is cancelled/is rejected, `recoverFailedPayout`
 * clears `lastWithdrawalAt` back to whatever it was before (see below) so
 * the user is immediately free to re-initiate a withdrawal for that amount,
 * as required by Q2 - a failed payout must not burn the user's daily slot.
 */
class WithdrawalService {
  static initiate(userId, amount) {
    if (typeof amount !== 'number' || amount <= 0) {
      throw new AppError(400, 'amount must be a positive number');
    }

    const user = getOrCreateUser(userId);

    if (amount > user.balance) {
      throw new AppError(400, `Insufficient withdrawable balance. Available: ${user.balance}`);
    }

    if (user.lastWithdrawalAt && Date.now() - user.lastWithdrawalAt.getTime() < ONE_DAY_MS) {
      const nextEligible = new Date(user.lastWithdrawalAt.getTime() + ONE_DAY_MS);
      throw new AppError(
        429,
        `Only one withdrawal allowed every 24 hours. Next eligible at ${nextEligible.toISOString()}`
      );
    }

    const withdrawal = {
      id: nextId('wd'),
      userId,
      amount,
      status: 'processing',
      createdAt: new Date(),
      updatedAt: new Date(),
      previousLastWithdrawalAt: user.lastWithdrawalAt, // remembered so we can roll back the throttle timer on failure
    };
    withdrawals.set(withdrawal.id, withdrawal);

    WalletService.applyTransaction(userId, -amount, 'WITHDRAWAL_DEBIT', withdrawal.id);
    user.lastWithdrawalAt = withdrawal.createdAt;

    return withdrawal;
  }

  /** Mark a processing withdrawal as completed (money actually left the system successfully). */
  static complete(withdrawalId) {
    const wd = this.getWithdrawal(withdrawalId);
    if (wd.status !== 'processing') {
      throw new AppError(409, `Withdrawal ${withdrawalId} is not in 'processing' state`);
    }
    wd.status = 'completed';
    wd.updatedAt = new Date();
    return wd;
  }

  /**
   * Q2 - Failed Payout Recovery.
   * Call this when a processing withdrawal comes back as cancelled/rejected/failed
   * from the payment gateway. Credits the amount back to the withdrawable
   * balance and frees up the 24-hour slot so the user can retry immediately.
   */
  static recoverFailedPayout(withdrawalId, reason) {
    const wd = this.getWithdrawal(withdrawalId);

    if (!TERMINAL_FAILURE_STATUSES.includes(reason)) {
      throw new AppError(400, `reason must be one of ${TERMINAL_FAILURE_STATUSES.join(', ')}`);
    }
    if (wd.status !== 'processing') {
      throw new AppError(409, `Withdrawal ${withdrawalId} is not in 'processing' state, cannot recover`);
    }

    wd.status = reason;
    wd.updatedAt = new Date();

    WalletService.applyTransaction(wd.userId, wd.amount, 'WITHDRAWAL_REVERSAL', wd.id);

    const user = getOrCreateUser(wd.userId);
    // Only roll back the throttle timer if no newer withdrawal has been
    // initiated since this one (protects against out-of-order recovery events).
    if (user.lastWithdrawalAt && user.lastWithdrawalAt.getTime() === wd.createdAt.getTime()) {
      user.lastWithdrawalAt = wd.previousLastWithdrawalAt;
    }

    return wd;
  }

  static getWithdrawal(withdrawalId) {
    const wd = withdrawals.get(withdrawalId);
    if (!wd) throw new AppError(404, `Withdrawal ${withdrawalId} not found`);
    return wd;
  }

  static listByUser(userId) {
    return [...withdrawals.values()].filter((w) => w.userId === userId);
  }
}

module.exports = WithdrawalService;
