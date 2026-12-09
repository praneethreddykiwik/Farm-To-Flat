// Rapture7 WP-16: the iPhone WhatsApp fallback carries the tag and appears only with a number.
import { describe, expect, it } from 'vitest';
import { whatsappOrderUrl } from './storeLinks.js';

describe('whatsappOrderUrl', () => {
  it('is empty without a number', () => {
    expect(whatsappOrderUrl({ p: 'AB12' }, '')).toBe('');
  });
  it('writes the tag into the first message', () => {
    const u = whatsappOrderUrl({ c: 'aparna', p: 'AB12', r: '' }, '919876543210');
    expect(u.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(decodeURIComponent(u.split('text=')[1])).toContain('(community aparna, code AB12)');
  });
});
