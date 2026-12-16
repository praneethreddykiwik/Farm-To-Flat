import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('pop-ups rise above the keyboard (tracker 16 Dec 2026, 1)', () => {
  it('the sheet does not expect Android to shrink the window, which this app does not do', () => {
    expect(JSON.parse(read('app.json')).expo.android.softwareKeyboardLayoutMode).toBe('pan');
    const sheet = read('src/ui/Sheet.js');
    expect(sheet).toMatch(/android_keyboardInputMode="adjustPan"/);
    expect(sheet).toMatch(/keyboardBehavior="interactive"/);
  });
});

describe('hints stay on one line, level with the icon (tracker 16 Dec 2026, 3)', () => {
  it('the shared box and the search bar draw their hint through FieldHint', () => {
    for (const p of ['src/ui/Input.js', 'src/components/SearchBar.js']) {
      expect(read(p)).toMatch(/<FieldHint/);
      expect(read(p)).toMatch(/\{\.\.\.hintProps\(/);
      expect(read(p)).not.toMatch(/^\s+placeholder=/m);
    }
  });
});

describe('product grids have equal margins (tracker 16 Dec 2026, 4)', () => {
  it('every two-column grid centres the card in its column', () => {
    for (const p of ['app/(tabs)/index.js', 'app/search.js'])
      expect(read(p)).toMatch(
        /alignItems: 'center' \}\}>\s*<ProductCard product=\{item\} index=\{index\} width=\{CARD_W\}/,
      );
  });
});
