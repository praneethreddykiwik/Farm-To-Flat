/**
 * Tracker 14 Dec, row 161: Telugu tester saw the sign-in screens in English.
 *
 * Signing out clears the reading language on purpose (so the next person is asked, not left in
 * someone else's language), but only the first-launch intro asked, once per phone. So a Telugu
 * reader who signed out met English sign-in screens with nothing offering Telugu. The welcome
 * screen now asks whenever no language is set.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const welcome = readFileSync(new URL('../../app/(auth)/welcome.js', import.meta.url), 'utf8');

describe('language after signing out', () => {
  // That a real sign-out clears the language is tested in language-persistence.test.js.
  it('the welcome screen offers the three languages whenever none is chosen', () => {
    expect(welcome).toMatch(/useSelector\(selectLanguageUnset\)/);
    expect(welcome).toMatch(/\{languageUnset \? \(\s*<View[^>]*>\s*<LanguagePicker/);
  });
});
