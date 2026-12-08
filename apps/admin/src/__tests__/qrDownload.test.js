/**
 * The saved QR picture's file name (8 Dec 2026). The painting itself needs a browser and was
 * checked there: the downloaded file was read back with a QR reader in both looks.
 */
import { describe, expect, it } from 'vitest';
import { QR_PNG_SIDE, qrFileName } from '../lib/qrDownload.js';

describe('the name of a downloaded QR', () => {
  it('says whose code it is and which look', () => {
    expect(qrFileName('RAVI01', 'light')).toBe('fooducia-qr-RAVI01-light.png');
    expect(qrFileName('RAVI01', 'dark')).toBe('fooducia-qr-RAVI01-dark.png');
  });

  it('lets nothing but letters, digits and dashes into a file name', () => {
    expect(qrFileName('../../etc/passwd', 'light')).toBe('fooducia-qr-etc-passwd-light.png');
    expect(qrFileName('A B\\C:D"E<F>', 'da/rk')).toBe('fooducia-qr-A-B-C-D-E-F-da-rk.png');
    expect(qrFileName('x'.repeat(200), 'light').length).toBeLessThan(70);
  });

  it('still gives a usable name when something is missing', () => {
    expect(qrFileName('', '')).toBe('fooducia-qr-promoter-light.png');
    expect(qrFileName(undefined, undefined)).toBe('fooducia-qr-promoter-light.png');
  });

  it('is big enough to print: at least 1000 px across', () => {
    expect(QR_PNG_SIDE).toBeGreaterThanOrEqual(1000);
  });
});
