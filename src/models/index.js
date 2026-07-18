/**
 * In-memory "tables". Each is a Map keyed by primary key.
 *
 * This module plays the role of the persistence layer for this assignment.
 * In production these would be real tables (see /schema.sql) accessed via a
 * repository layer with proper transactions. The shape of the objects here
 * mirrors the SQL schema 1:1 so swapping the storage engine later only
 * touches this file, not the services.
 */

const users = new Map();          // userId -> User
const sales = new Map();          // saleId -> Sale
const advancePayouts = new Map(); // saleId -> AdvancePayout   (1:1 with Sale, so keyed by saleId for O(1) idempotency checks)
const saleSettlements = new Map();// saleId -> SaleSettlement  (1:1 with Sale, keyed by saleId to make reconciliation idempotent)
const withdrawals = new Map();    // withdrawalId -> Withdrawal
const ledger = [];                // append-only WalletTransaction[] (audit trail)

function getOrCreateUser(userId) {
  if (!users.has(userId)) {
    users.set(userId, {
      id: userId,
      balance: 0,               // cached withdrawable balance, derived from ledger
      lastWithdrawalAt: null,   // timestamp of the last ACTIVE (non-reversed) withdrawal initiation
      createdAt: new Date(),
    });
  }
  return users.get(userId);
}

module.exports = {
  users,
  sales,
  advancePayouts,
  saleSettlements,
  withdrawals,
  ledger,
  getOrCreateUser,
};
