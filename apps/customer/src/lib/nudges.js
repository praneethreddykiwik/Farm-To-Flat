/**
 * The pure parts of three small nudges (Rapture7 rows 9, 10, 22), kept free of React Native so
 * they are unit-tested:
 *   - the second-order offer's countdown and wording — every number from the server's answer;
 *   - when the "tomorrow's basket" sheet may open on its own, and what it offers.
 * Nothing here decides a discount: the server does, and the basket shows what it applied.
 */
import { formatPaise } from './money';
import { t } from './i18n';

/** "6 days 4 h", "1 day 3 h", "5 h" — never "0 h" or a negative. */
export function offerLeftText(msLeft, lang) {
  const ms = Math.max(0, Number(msLeft) || 0);
  const d = Math.floor(ms / 864e5);
  const h = Math.floor((ms % 864e5) / 3600e3);
  if (d >= 2) return t('offerLeftDays', lang, { d, h });
  if (d === 1) return t('offerLeftOneDay', lang, { h });
  return t('offerLeftHours', lang, { h: Math.max(1, h) });
}

/** The offer's lines in the shopper's language. `offer` is GET /nudges → offer. */
export function offerCopy(offer, lang, msLeft) {
  const threshold = Number(offer.thresholdPaise) || 0;
  const cap = Number(offer.capPaise) || 0;
  const withThreshold = threshold > 0 && cap > 0;
  const money = (p) => formatPaise(p);
  return {
    title: t('offerPopupTitle', lang, { pct: offer.pct }),
    body: withThreshold
      ? t('offerPopupBody', lang, {
          days: offer.withinDays,
          pct: offer.pct,
          threshold: money(threshold),
          cap: money(cap),
          lowPct: offer.lowPct,
        })
      : t('offerPopupBodyPlain', lang, { days: offer.withinDays, pct: offer.pct }),
    banner: t('offerBanner', lang, { left: offerLeftText(msLeft, lang), pct: offer.pct }),
    bannerSub: withThreshold
      ? t('offerBannerSub', lang, { threshold: money(threshold), cap: money(cap) })
      : t('offerBannerSubPlain', lang),
  };
}

/** Milliseconds left on the offer at `now`, from the server's end time. */
export const offerMsLeft = (offer, now = Date.now()) =>
  offer?.endsAt ? Math.max(0, Date.parse(offer.endsAt) - now) : 0;

/**
 * May the tomorrow's-basket sheet open by itself in the basket?
 * Only when the feature is on, the customer has not said "don't show this again", there is
 * something to suggest, nothing is ordered for that morning yet, the basket is empty or has one
 * line, and it has not already been closed / skipped today on this phone.
 */
export function mayPromptBasket({ data, cartCount, dismissedOn, today }) {
  if (!data || data.enabled === false || data.off) return false;
  if (data.alreadyOrdered) return false;
  if (!data.sameWeekday && !data.lastOrder) return false;
  if (cartCount > 1) return false;
  return dismissedOn !== today;
}

/** The options the sheet shows, in order: same weekday, last order, then "choose my own". */
export function basketOptions(data, lang) {
  const out = [];
  const day = Number.isInteger(data?.weekday) ? t(`wd${data.weekday}`, lang) : '';
  const line = (b) =>
    t('tbItems', lang, { count: b.items.length, total: formatPaise(b.totalPaise) });
  // WP-8: the household's usual basket, first, on a morning it chose.
  if (data?.chosenDay && data?.usual)
    out.push({
      choice: 'usual',
      title: t('tbUsual', lang),
      sub: line(data.usual),
      gone: data.usual.unavailableCount || 0,
      basket: data.usual,
    });
  if (data?.sameWeekday)
    out.push({
      choice: 'same_weekday',
      title: t('tbSameWeekday', lang, { day }),
      sub: line(data.sameWeekday),
      gone: data.sameWeekday.unavailableCount || 0,
      basket: data.sameWeekday,
    });
  if (data?.lastOrder)
    out.push({
      choice: 'last_order',
      title: t('tbLastOrder', lang),
      sub: line(data.lastOrder),
      gone: data.lastOrder.unavailableCount || 0,
      basket: data.lastOrder,
    });
  return out;
}

/** The tracking list's action for a choice (Tracking Event List row 34). */
export const ACTION_OF = {
  usual: 'confirmed',
  same_weekday: 'confirmed',
  last_order: 'confirmed',
  custom: 'edited',
  skip: 'skipped',
  never: 'skipped',
};
