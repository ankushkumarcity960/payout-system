const { sales, getOrCreateUser } = require('../models');
const { nextId } = require('../utils/idGenerator');

const VALID_STATUSES = ['pending', 'approved', 'rejected'];

class SaleService {
  static createSale({ userId, brand, earning }) {
    if (!userId || !brand || typeof earning !== 'number' || earning <= 0) {
      throw new AppError(400, 'userId, brand and a positive numeric earning are required');
    }
    getOrCreateUser(userId);

    const sale = {
      id: nextId('sale'),
      userId,
      brand,
      earning,
      status: 'pending',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    sales.set(sale.id, sale);
    return sale;
  }

  static getSale(saleId) {
    const sale = sales.get(saleId);
    if (!sale) throw new AppError(404, `Sale ${saleId} not found`);
    return sale;
  }

  static listByUser(userId) {
    return [...sales.values()].filter((s) => s.userId === userId);
  }

  static listPending() {
    return [...sales.values()].filter((s) => s.status === 'pending');
  }
}

class AppError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

module.exports = { SaleService, VALID_STATUSES, AppError };
