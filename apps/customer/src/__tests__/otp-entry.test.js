import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nextOtp } from '../lib/validators';

// The owner: "there is a UI problem when entering the OTP in the field" (15 Dec 2026). Each case
// below was seen on the iPhone simulator before the fix.

/** Type `keys` one at a time into a field that holds `start`, the way the phone reports it. */
const type = (start, keys, len = 6) =>
  [...keys].reduce((code, k) => nextOtp(code, code + k, len), start);

describe('typing a code', () => {
  it('fills the boxes in order', () => {
    expect(type('', '123456')).toBe('123456');
  });
  it('ignores a seventh digit', () => {
    expect(type('123456', '7')).toBe('123456');
  });
  it('deletes from the end', () => {
    expect(nextOtp('1234', '123')).toBe('123');
    expect(nextOtp('1', '')).toBe('');
  });
  it('a digit typed with the cursor before the others still goes in the next box', () => {
    // Before: "12", tap the first box, "9" → "912".
    expect(nextOtp('12', '912')).toBe('129');
    expect(nextOtp('123', '1293')).toBe('1239');
  });
  it('drops anything that is not a digit', () => {
    expect(type('', '1a2 3')).toBe('123');
  });
});

describe('pasting or auto-filling a code', () => {
  it('takes the code out of the whole WhatsApp message (a native limit used to leave nothing)', () => {
    expect(nextOtp('', 'Your Fooducia code is 123456')).toBe('123456');
    expect(
      nextOtp('', '*482913* is your verification code. For your security, do not share it.'),
    ).toBe('482913');
    expect(nextOtp('', 'Code 123456. Valid for 10 minutes')).toBe('123456');
  });
  it('a whole code replaces digits already typed instead of being added to them', () => {
    // Before: "12" + "123456" was sent as "121234" and used up one of three tries.
    expect(nextOtp('12', '12123456')).toBe('123456');
    expect(nextOtp('111111', '111111654321')).toBe('654321');
  });
  it('a code written with a space or dash still counts as a whole code', () => {
    expect(nextOtp('', '123 456')).toBe('123456');
    expect(nextOtp('9', '9123-456')).toBe('123456');
  });
  it('an auto-filled code that iOS inserts twice is taken once', () => {
    expect(nextOtp('', '123456123456')).toBe('123456');
    expect(nextOtp('123456', '123456123456')).toBe('123456');
  });
  it('a selection typed or pasted over is taken as it now stands', () => {
    expect(nextOtp('123456', '7')).toBe('7');
    expect(nextOtp('123456', 'code 654321')).toBe('654321');
  });
  it('works for the four-digit door code too', () => {
    expect(nextOtp('', 'Door code 4821', 4)).toBe('4821');
    expect(type('', '48215', 4)).toBe('4821');
  });
});

describe('the code fields themselves', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  const otp = read('app/(auth)/otp.js');

  it('the sign-in code field lets nextOtp do the limiting (no native maxLength)', () => {
    const field = otp.slice(
      otp.indexOf('<TextInput'),
      otp.indexOf('/>', otp.indexOf('<TextInput')),
    );
    expect(field).not.toMatch(/maxLength/);
    expect(field).toMatch(/nextOtp\(prev, \w+, LEN\)/);
    expect(field).toMatch(/textContentType="oneTimeCode"/);
  });
  it('its cursor is held after the last digit, so a tap on a box cannot move it', () => {
    // Before: "12", tap the first box, "9" → "912", and Delete did nothing.
    const field = otp.slice(
      otp.indexOf('<TextInput'),
      otp.indexOf('/>', otp.indexOf('<TextInput')),
    );
    expect(field).toMatch(/onSelectionChange=\{keepCaretAtEnd\}/);
    expect(otp).toMatch(/input\.current\?\.setSelection\?\.\(n, n\)/);
  });
  it('change-number and delete-account codes take a pasted message and iOS auto-fill', () => {
    for (const p of ['app/change-mobile.js', 'app/delete-account.js']) {
      const src = read(p);
      expect(src, p).toMatch(/nextOtp\(/);
      expect(src, p).toMatch(/textContentType="oneTimeCode"/);
      expect(src, p).not.toMatch(/maxLength=\{6\}/);
    }
  });
  it('text fields stop growing at the same size as the rest of the app text', () => {
    expect(read('src/ui/Input.js')).toMatch(/maxFontSizeMultiplier=\{1\.4\}/);
    expect(read('src/ui/Text.js')).toMatch(/maxFontSizeMultiplier=\{1\.4\}/);
  });
});
