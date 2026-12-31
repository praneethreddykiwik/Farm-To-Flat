import React from 'react';
import { SvgXml } from 'react-native-svg';
import { CUP_XML, CUP_DAILY } from './cups/xml';

/**
 * Cup hero — the pack's signature artwork: a black tile with a glass of microgreens in the pack's
 * accent. Pure vector (SvgXml over an inlined XML string — see cups/xml.js for why not an imported
 * .svg), so it ships over the air and scales crisply at any size.
 *
 * A screen should PREFER an admin-uploaded `pack.image` (rendered through ProductImage) when one is
 * set, and fall back to CupHero otherwise:
 *     plan.image
 *       ? <ProductImage uri={plan.image} name={plan.name} size="fill" ... />
 *       : <CupHero packId={plan.id} size={...} />
 *
 * @param {{ packId?: string, size?: number, width?: number, height?: number, style?: any }} props
 */
export function CupHero({ packId, size = 390, width, height, style }) {
  const xml = CUP_XML[packId] || CUP_DAILY;
  const w = width ?? size;
  const h = height ?? Math.round(w * (452 / 390));
  return <SvgXml xml={xml} width={w} height={h} style={style} />;
}

/** Pack id → cup XML (re-exported so a screen can reach the raw art if it needs to). */
export { CUP_XML as PACK_CUP } from './cups/xml';

export default CupHero;
