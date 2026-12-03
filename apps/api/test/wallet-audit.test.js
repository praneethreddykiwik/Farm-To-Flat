import { describe, expect, it } from 'vitest';
import { creditKind, summariseWallet } from '../src/lib/wallet-audit.js';

const e = (direction, source, reference, amountPaise, createdAt = '2026-12-01T10:00:00.000Z') => ({
  direction,
  source,
  reference,
  amountPaise: String(amountPaise),
  createdAt,
});

describe('where a wallet balance came from', () => {
  it('tells a Razorpay top-up from a mock one', () => {
    expect(creditKind(e('CREDIT', 'TOPUP', 'pay_QwErTy123', 1))).toBe('GATEWAY');
    expect(creditKind(e('CREDIT', 'TOPUP', 'pay_rzp_1730000000000', 1))).toBe('MOCK');
  });

  it('counts a late payment returned to the wallet as cash, an order refund as not new money', () => {
    expect(creditKind(e('CREDIT', 'REFUND', 'F2F-4319:gateway', 1))).toBe('GATEWAY');
    expect(creditKind(e('CREDIT', 'REFUND', 'F2F-4319:addition:pay_ab12', 1))).toBe('GATEWAY');
    expect(creditKind(e('CREDIT', 'REFUND', 'F2F-4320', 1))).toBe('ORDER_REFUND');
  });

  it('marks a balance made only of gifts and corrections as having no cash behind it', () => {
    const s = summariseWallet([
      e('CREDIT', 'REFERRAL', 'F2F-1', 3000),
      e('CREDIT', 'ADJUSTMENT', 'adj_x', 50000),
      e('DEBIT', 'ADJUSTMENT', 'adj_y', 10000),
    ]);
    expect(s).toMatchObject({
      backing: 'NO_CASH',
      referralPaise: 3000,
      staffCreditPaise: 50000,
      staffDebitPaise: 10000,
    });
  });

  it('adds up the owner’s own example: a late payment, an order and its refund', () => {
    const s = summariseWallet([
      e('CREDIT', 'REFUND', 'F2F-4319:gateway', 132000, '2026-10-04T10:33:00.000Z'),
      e('DEBIT', 'ORDER', 'F2F-4320', 73800, '2026-10-06T15:26:00.000Z'),
      e('CREDIT', 'REFUND', 'F2F-4320', 73800, '2026-10-06T15:34:00.000Z'),
    ]);
    expect(s).toMatchObject({
      backing: 'CASH',
      gatewayPaise: 132000,
      spentPaise: 73800,
      orderRefundPaise: 73800,
      firstGatewayAt: '2026-10-04T10:33:00.000Z',
      lastAt: '2026-10-06T15:34:00.000Z',
    });
  });

  it('says mixed when both kinds are present, and unknown for legacy rows', () => {
    const s = summariseWallet([
      e('CREDIT', 'TOPUP', 'pay_real', 20000),
      e('CREDIT', 'UNKNOWN', null, 500),
    ]);
    expect(s).toMatchObject({ backing: 'MIXED', unknownPaise: 500 });
  });
});

describe('GET /admin/wallet-audit', async () => {
  process.env.NODE_ENV = 'test';
  const { default: request } = await import('supertest');
  const { app } = await import('../src/index.js');
  const { roleMayAccess } = await import('../src/routes/admin/auth.js');

  it('is for the owner only', () => {
    expect(roleMayAccess('SUPER_ADMIN', '/wallet-audit', 'GET')).toBe(true);
    for (const role of ['ADMIN', 'PROCUREMENT', 'FULFILMENT'])
      expect(roleMayAccess(role, '/wallet-audit', 'GET')).toBe(false);
  });

  it('lists only wallets that hold money, with masked numbers and no raw mobile', async () => {
    const mobile = '9224155088';
    await request(app).post('/api/v1/auth/otp/request').send({ mobile });
    const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
    const cid = v.body.customer?.id || v.body.customerId;
    const before = await request(app).get('/api/v1/admin/wallet-audit');
    expect(before.status).toBe(200);
    expect(before.body.wallets.every((w) => Number(w.balancePaise) > 0)).toBe(true);
    expect(JSON.stringify(before.body)).not.toContain(mobile);
    expect(before.body.totals).toHaveProperty('noCashPaise');
    void cid;
  });
});
