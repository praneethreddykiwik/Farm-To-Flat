/**
 * Build List rows 2 and 25 (9 Dec 2026): the sign-up questions — their order, asking once, the
 * labels in three languages, keeping the server in step with the phone's setting, and the mock
 * server answering the same routes as the real one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { handle, resetMockState } from '../api/mock/server';
import { contactAskedKey, nextStep, permissionSync, sourceLabel } from '../lib/onboarding';
import { onboardingBusy, setOnboardingBusy } from '../lib/onboardingGate';
import { LANGUAGES, t } from '../lib/i18n';

const base = {
  eligible: true,
  consentRequired: false,
  source: { ask: true },
  sourceDone: false,
  prefs: { asked: false },
  contactDone: false,
  askedOnPhone: false,
};

describe('which question comes next', () => {
  it('asks where they buy vegetables first, then notifications + WhatsApp, then nothing', () => {
    expect(nextStep(base)).toBe('source');
    expect(nextStep({ ...base, sourceDone: true })).toBe('contact');
    expect(nextStep({ ...base, source: { ask: false } })).toBe('contact');
    expect(nextStep({ ...base, sourceDone: true, contactDone: true })).toBe(null);
  });

  it('never asks before the community is chosen, over the privacy notice, or twice', () => {
    expect(nextStep({ ...base, eligible: false })).toBe(null);
    expect(nextStep({ ...base, consentRequired: true })).toBe(null);
    const after = { ...base, source: { ask: false } };
    expect(nextStep({ ...after, prefs: { asked: true } })).toBe(null);
    // Answered on this phone but the save failed: not asked again in a loop.
    expect(nextStep({ ...after, askedOnPhone: true })).toBe(null);
    // An older server without the routes: nothing shown.
    expect(nextStep({ ...base, source: null, prefs: null })).toBe(null);
  });

  it('the phone flag is per account', () => {
    expect(contactAskedKey('cus_1')).not.toBe(contactAskedKey('cus_2'));
    expect(contactAskedKey(null)).not.toMatch(/undefined|null/);
  });

  it('other first-visit sheets can wait on the gate', () => {
    setOnboardingBusy(true);
    expect(onboardingBusy()).toBe(true);
    setOnboardingBusy(false);
    expect(onboardingBusy()).toBe(false);
  });
});

describe('keeping the server in step with the phone', () => {
  it('reports a change only after the customer has answered', () => {
    expect(permissionSync(null, 'granted')).toBe(null);
    expect(permissionSync('not_now', 'granted')).toBe('granted');
    expect(permissionSync('denied', 'granted')).toBe('granted');
    expect(permissionSync('granted', 'denied')).toBe('denied');
    expect(permissionSync('granted', 'granted')).toBe(null);
    expect(permissionSync('not_now', 'undetermined')).toBe(null);
    expect(permissionSync('denied', 'denied')).toBe(null);
  });
});

describe('words in three languages', () => {
  const KEYS = [
    'csTitle',
    'csSub',
    'cs_COMMUNITY_VENDOR',
    'cs_VEG_APP',
    'cs_SUPERMARKET',
    'cs_OTHER',
    'csThanks',
    'closeQuestion',
    'ntTitle',
    'ntReason',
    'ntAllow',
    'ntContinue',
    'ntNotNow',
    'ntOpenSettings',
    'ntOffTitle',
    'ntOffBody',
    'ntOnTitle',
    'ntOnBody',
    'ntNeedsBuild',
    'waTick',
    'waPrivacy',
    'waRowLabel',
    'waRowHint',
    'waOn',
    'waOff',
  ];
  it('every new string exists in English, Hindi and Telugu, and Hindi/Telugu are translated', () => {
    for (const k of KEYS) {
      for (const { code } of LANGUAGES) {
        const s = t(k, code);
        expect(s, `${k}/${code}`).not.toBe(k);
        expect(s).not.toMatch(/undefined|null|NaN/);
      }
      expect(t(k, 'hi'), k).not.toBe(t(k, 'en'));
      expect(t(k, 'te'), k).not.toBe(t(k, 'en'));
    }
  });

  it('the reason names the cut-off and the bag, and no banned words appear', () => {
    // Cut-offs are set per community, so no fixed hour is promised here (tracker row 145).
    expect(t('ntReason', 'en')).toMatch(/cut-off/);
    for (const l of ['en', 'hi', 'te']) expect(t('ntReason', l)).not.toMatch(/9/);
    const banned = /picked|plucked|instant|organic|zero waste|cheapest|boost|cure/i;
    for (const k of KEYS) expect(t(k, 'en')).not.toMatch(banned);
  });

  it('built-in answers are translated; an answer the admin reworded or added shows as typed', () => {
    expect(sourceLabel({ key: 'VEG_APP', label: 'A vegetable app' }, 'te')).toBe(
      t('cs_VEG_APP', 'te'),
    );
    expect(sourceLabel({ key: 'VEG_APP', label: 'An app like Zepto' }, 'te')).toBe(
      'An app like Zepto',
    );
    expect(sourceLabel({ key: 'KIRANA', label: 'The kirana shop' }, 'hi')).toBe('The kirana shop');
  });
});

describe('mock server routes', () => {
  const H = { Authorization: 'Bearer test' };
  beforeAll(async () => {
    resetMockState();
    await handle('POST', '/auth/otp/request', { mobile: '9848000077' });
    await handle('POST', '/auth/otp/verify', { mobile: '9848000077', otp: '123456' });
  });

  it('asks where they buy vegetables only after an address, once', async () => {
    let r = await handle('GET', '/me/current-source', undefined, H);
    expect(r.body.ask).toBe(false);
    await handle(
      'POST',
      '/addresses',
      { communityId: 'com_cyberzon', block: 'Tower B', flat: '1204', recipientName: 'V' },
      H,
    );
    r = await handle('GET', '/me/current-source', undefined, H);
    expect(r.body.ask).toBe(true);
    expect(r.body.options).toHaveLength(4);
    expect((await handle('POST', '/me/current-source', { answer: 'NOPE' }, H)).status).toBe(422);
    await handle('POST', '/me/current-source', { answer: 'SUPERMARKET' }, H);
    await handle('POST', '/me/current-source', { answer: null }, H);
    r = await handle('GET', '/me/current-source', undefined, H);
    expect(r.body).toMatchObject({ ask: false, answer: 'SUPERMARKET' });
  });

  it('stores notification + WhatsApp answers and refuses an empty save', async () => {
    let r = await handle('GET', '/me/contact-prefs', undefined, H);
    expect(r.body.prefs).toMatchObject({ asked: false, whatsappOptIn: null });
    expect((await handle('PUT', '/me/contact-prefs', { via: 'signup' }, H)).status).toBe(422);
    r = await handle(
      'PUT',
      '/me/contact-prefs',
      { whatsappOptIn: false, notifications: 'not_now', via: 'signup' },
      H,
    );
    expect(r.body.prefs).toMatchObject({ asked: true, whatsappOptIn: false });
    r = await handle('PUT', '/me/contact-prefs', { whatsappOptIn: true, via: 'profile' }, H);
    expect(r.body.prefs.whatsappOptIn).toBe(true);
    expect(r.body.prefs.notifications).toBe('not_now');
  });
});
