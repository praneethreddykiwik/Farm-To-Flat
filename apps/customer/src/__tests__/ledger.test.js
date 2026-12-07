/** One wallet statement row: the words, and the guards for an entry with parts missing. */
import { describe, expect, it } from 'vitest';
import {
  LEDGER_SOURCE_LABEL,
  ledgerRowText,
  ledgerSourceKey,
  ledgerWhen,
  statementHeading,
} from '../lib/ledger';

const entry = {
  id: 'led_1',
  direction: 'CREDIT',
  amountPaise: '50000',
  balanceAfterPaise: '150050',
  source: 'TOPUP',
  reference: 'pay_rzp_1',
  note: 'Wallet top-up',
  createdAt: '2026-12-04T05:30:00.000Z',
};

describe('a statement row', () => {
  it('shows the note, the date and reference, and the running balance in full', () => {
    const r = ledgerRowText(entry);
    expect(r.title).toBe('Wallet top-up');
    expect(r.meta).toMatch(/^4 Dec.* · pay_rzp_1$/);
    expect(r.balance).toBe('₹1,500.50');
    expect(r.sourceKey).toBe('TOPUP');
  });

  it('names the kind of movement when the entry has no note', () => {
    expect(ledgerRowText({ ...entry, note: null }).title).toBe('Top-up');
    expect(ledgerRowText({ ...entry, note: null, source: 'REFUND' }).title).toBe('Refund');
  });

  it('knows an invite reward, which used to read as an adjustment', () => {
    expect(ledgerSourceKey('REFERRAL')).toBe('REFERRAL');
    expect(ledgerRowText({ ...entry, note: '', source: 'REFERRAL' }).title).toBe(
      LEDGER_SOURCE_LABEL.REFERRAL,
    );
    expect(LEDGER_SOURCE_LABEL.REFERRAL).not.toBe(LEDGER_SOURCE_LABEL.ADJUSTMENT);
  });

  it('treats a kind it has never seen as an adjustment', () => {
    expect(ledgerSourceKey('SOMETHING_NEW')).toBe('ADJUSTMENT');
    expect(ledgerSourceKey(undefined)).toBe('ADJUSTMENT');
  });

  it('leaves out the reference when there is none — no trailing dot, no "null"', () => {
    const r = ledgerRowText({ ...entry, reference: null });
    expect(r.meta).not.toMatch(/·|null|undefined/);
    expect(r.meta).toMatch(/^4 Dec/);
  });

  it('does not throw or print "Invalid Date" for an entry with no date', () => {
    expect(ledgerWhen(undefined)).toBe('');
    expect(ledgerWhen(null)).toBe('');
    expect(ledgerWhen('')).toBe('');
    expect(ledgerWhen('not a date')).toBe('');
    expect(ledgerRowText({ ...entry, createdAt: undefined }).meta).toBe('pay_rzp_1');
    expect(ledgerRowText({ ...entry, createdAt: undefined, reference: null }).meta).toBe('');
  });

  it('says no balance rather than "bal ₹0" when the entry carries none', () => {
    expect(ledgerRowText({ ...entry, balanceAfterPaise: undefined }).balance).toBeNull();
    expect(ledgerRowText({ ...entry, balanceAfterPaise: null }).balance).toBeNull();
    expect(ledgerRowText({ ...entry, balanceAfterPaise: '' }).balance).toBeNull();
    // A balance that really is nothing is still a balance.
    expect(ledgerRowText({ ...entry, balanceAfterPaise: '0' }).balance).toBe('₹0');
    expect(ledgerRowText({ ...entry, balanceAfterPaise: 0 }).balance).toBe('₹0');
  });

  it('survives an entry that is not there at all', () => {
    expect(ledgerRowText(undefined)).toEqual({
      sourceKey: 'ADJUSTMENT',
      title: 'Adjustment',
      meta: '',
      balance: null,
    });
  });
});

describe('the statement heading', () => {
  it('counts the entries, so one row does not read as "only the latest"', () => {
    expect(statementHeading(1)).toBe('Statement · 1 entry');
    expect(statementHeading(12)).toBe('Statement · 12 entries');
  });

  it('is just the word while there is nothing to count', () => {
    expect(statementHeading(0)).toBe('Statement');
    expect(statementHeading(undefined)).toBe('Statement');
  });
});
