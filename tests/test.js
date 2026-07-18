const assert = require('assert');
const { SaleService } = require('../src/services/saleService');
const AdvancePayoutService = require('../src/services/advancePayoutService');
const ReconciliationService = require('../src/services/reconciliationService');
const WithdrawalService = require('../src/services/withdrawalService');
const WalletService = require('../src/services/walletService');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  PASS - ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL - ${name}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('\n1) Worked example from the assignment (expected total = ₹68)');
test('john_doe: 3 sales of ₹40, 1 rejected + 2 approved => ₹68 final payout', () => {
  const userId = 'john_doe';
  const s1 = SaleService.createSale({ userId, brand: 'brand_1', earning: 40 });
  const s2 = SaleService.createSale({ userId, brand: 'brand_1', earning: 40 });
  const s3 = SaleService.createSale({ userId, brand: 'brand_1', earning: 40 });

  const advances = AdvancePayoutService.runJob(userId);
  assert.strictEqual(advances.length, 3);
  assert.strictEqual(WalletService.getBalance(userId), 12); // 3 * 4

  ReconciliationService.reconcile(s1.id, 'rejected');
  ReconciliationService.reconcile(s2.id, 'approved');
  ReconciliationService.reconcile(s3.id, 'approved');

  // Per-sale settlement (the assignment's "Final Payout"): -4 + 36 + 36 = 68
  const settlementLedger = WalletService.getLedger(userId).filter(
    (t) => t.type === 'SETTLEMENT_CREDIT' || t.type === 'SETTLEMENT_DEBIT'
  );
  const settlementTotal = settlementLedger.reduce((sum, t) => sum + t.amount, 0);
  assert.strictEqual(Math.round(settlementTotal * 100) / 100, 68);

  // Total money actually in the user's wallet = advance already paid (12) + settlement (68) = 80,
  // which independently checks out against the sum of APPROVED earnings (40+40=80).
  assert.strictEqual(WalletService.getBalance(userId), 80);
});

console.log('\n2) Advance payout idempotency');
test('running the advance-payout job twice does not double-pay', () => {
  const userId = 'idempotency_user';
  const sale = SaleService.createSale({ userId, brand: 'brand_2', earning: 100 });

  AdvancePayoutService.runJob(userId);
  AdvancePayoutService.runJob(userId); // second run, same sale still pending
  AdvancePayoutService.runJob(userId); // third run

  assert.strictEqual(WalletService.getBalance(userId), 10); // only ONE 10% credit
});

console.log('\n3) Reconciliation cannot run twice on the same sale');
test('re-reconciling a sale throws', () => {
  const userId = 'double_reconcile_user';
  const sale = SaleService.createSale({ userId, brand: 'brand_3', earning: 50 });
  AdvancePayoutService.runJob(userId);
  ReconciliationService.reconcile(sale.id, 'approved');

  assert.throws(() => ReconciliationService.reconcile(sale.id, 'approved'), /already reconciled/);
});

console.log('\n4) Rejected sale claws back the advance (case 2 from the brief)');
test('₹50 earning, ₹5 advance, rejected => adjustment -₹5', () => {
  const userId = 'reject_case_user';
  const sale = SaleService.createSale({ userId, brand: 'brand_1', earning: 50 });
  AdvancePayoutService.runJob(userId);
  const settlement = ReconciliationService.reconcile(sale.id, 'rejected');
  assert.strictEqual(settlement.finalAmount, -5);
  assert.strictEqual(WalletService.getBalance(userId), 0); // +5 advance, -5 claw back
});

console.log('\n5) Withdrawal 24-hour restriction');
test('second withdrawal within 24h is blocked', () => {
  const userId = 'withdraw_user';
  const sale = SaleService.createSale({ userId, brand: 'brand_1', earning: 100 });
  AdvancePayoutService.runJob(userId); // balance = 10
  WithdrawalService.initiate(userId, 5);
  assert.throws(() => WithdrawalService.initiate(userId, 5), /Only one withdrawal allowed every 24 hours/);
});

console.log('\n6) Failed payout recovery (Q2)');
test('failed withdrawal credits balance back and frees the 24h slot immediately', () => {
  const userId = 'recovery_user';
  const sale = SaleService.createSale({ userId, brand: 'brand_1', earning: 100 });
  AdvancePayoutService.runJob(userId); // balance = 10
  const wd = WithdrawalService.initiate(userId, 10); // balance = 0
  assert.strictEqual(WalletService.getBalance(userId), 0);

  WithdrawalService.recoverFailedPayout(wd.id, 'failed');
  assert.strictEqual(WalletService.getBalance(userId), 10); // credited back

  // Should be able to withdraw again immediately, no 24h block
  const wd2 = WithdrawalService.initiate(userId, 10);
  assert.strictEqual(wd2.status, 'processing');
});

console.log('\n7) Insufficient balance is rejected');
test('withdrawing more than balance throws', () => {
  const userId = 'insufficient_user';
  assert.throws(() => WithdrawalService.initiate(userId, 100), /Insufficient withdrawable balance/);
});

console.log(`\n${passed} test group(s) passed.\n`);
