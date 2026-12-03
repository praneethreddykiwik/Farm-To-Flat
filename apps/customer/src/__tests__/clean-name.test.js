import { describe, expect, it } from 'vitest';
import { checkName, cleanName } from '../lib/validators';

describe('typing a name in Telugu or Hindi', () => {
  it('keeps the vowel signs', () => {
    expect(cleanName('రాము')).toBe('రాము');
    expect(cleanName('లక్ష్మి')).toBe('లక్ష్మి');
    expect(cleanName('सीता देवी')).toBe('सीता देवी');
    expect(checkName('రాము')).toBe(null);
  });
  it('still drops digits, symbols and emoji', () => {
    expect(cleanName('Ravi123 😀!')).toBe('Ravi ');
    expect(cleanName("D'Souza-Rao Jr.")).toBe("D'Souza-Rao Jr.");
  });
});
