import { describe, expect, it, vi } from 'vitest';
import { buildProductIndex } from '../lib/voice/products';
import { createVoiceSession } from '../lib/voice/session';

const P = (id, name, unit, increment, aliases) => ({
  id,
  name,
  unit,
  increment: String(increment),
  aliases,
  dailyCap: 100,
});
const PRODUCTS = [
  P('tom', 'Tomato', 'KG', 0.25, ['tamatar', 'టమాటా']),
  P('oni', 'Onion', 'KG', 0.25, ['pyaz', 'ఉల్లిపాయ']),
  P('spi', 'Spinach', 'BUNCH', 1, ['palak', 'పాలకూర']),
];
const index = buildProductIndex(PRODUCTS);

function setup(start = {}) {
  const basket = new Map(Object.entries(start));
  const writes = [];
  const exec = {
    getQty: (id) => basket.get(id) || 0,
    setQty: (p, q) => {
      writes.push(`${p.id}=${q}`);
      if (q > 0) basket.set(p.id, q);
      else basket.delete(p.id);
    },
    basket: () =>
      [...basket].map(([id, qty]) => ({ product: PRODUCTS.find((p) => p.id === id), qty })),
    navigate: vi.fn(),
    openProduct: vi.fn(),
    search: vi.fn(),
    setLanguage: vi.fn(),
    repeatLast: vi.fn(),
    checkout: vi.fn(),
    track: vi.fn(),
    cancelOrder: vi.fn(),
    stop: vi.fn(),
  };
  const s = createVoiceSession({ index, exec });
  return { s, basket, writes, exec, state: () => Object.fromEntries(basket) };
}

describe('voice session: acting while the shopper talks', () => {
  it('adds a finished request at once and waits on the one still being spoken', () => {
    const { s, state } = setup();
    s.update('1 kg tomato');
    expect(state()).toEqual({}); // still talking about tomatoes
    s.update('1 kg tomato and 2');
    expect(state()).toEqual({ tom: 1 }); // "and" closed the tomato request
    s.update('1 kg tomato and 2 bunches spinach', { final: true });
    expect(state()).toEqual({ tom: 1, spi: 2 });
  });

  it('follows the recogniser when it rewrites an earlier word', () => {
    const { s, state } = setup();
    s.update('2 kg onion and');
    expect(state()).toEqual({ oni: 2 });
    s.update('1 kg tomato and', {}); // it heard "1 kg tomato", not "2 kg onion"
    expect(state()).toEqual({ tom: 1 });
    s.update('1 kg tomato and half kilo onion', { final: true });
    expect(state()).toEqual({ tom: 1, oni: 0.5 });
  });

  it('never applies the same request twice as the sentence grows', () => {
    const { s, writes } = setup();
    s.update('tomato 1 kg and');
    s.update('tomato 1 kg and onion');
    s.update('tomato 1 kg and onion 2');
    s.update('tomato 1 kg and onion 2 kg', { final: true });
    expect(writes).toEqual(['tom=1', 'oni=2']);
  });

  it('more, less and remove start from what is already in the basket', () => {
    const { s, state } = setup({ tom: 1, spi: 2 });
    s.update('more tomato and less spinach', { final: true });
    expect(state()).toEqual({ tom: 1.25, spi: 1 });
    s.update('remove spinach', { final: true });
    expect(state()).toEqual({ tom: 1.25 });
  });

  it('undo takes back the last change, from an earlier sentence too', () => {
    const { s, state } = setup();
    s.update('1 kg tomato', { final: true });
    s.update('2 bunches spinach', { final: true });
    s.update('undo', { final: true });
    expect(state()).toEqual({ tom: 1 });
    s.update('undo', { final: true });
    expect(state()).toEqual({});
  });

  it('clearing waits for the pause, and can be undone', () => {
    const { s, state } = setup({ tom: 1, oni: 2 });
    s.update('clear the basket');
    expect(state()).toEqual({ tom: 1, oni: 2 });
    s.update('clear the basket', { settled: true });
    expect(state()).toEqual({});
    s.update('clear the basket', { final: true });
    s.update('undo', { final: true });
    expect(state()).toEqual({ tom: 1, oni: 2 });
  });

  it('screens and checkout open once, after the pause', () => {
    const { s, exec } = setup();
    s.update('open my orders');
    expect(exec.navigate).not.toHaveBeenCalled();
    s.update('open my orders', { settled: true });
    s.update('open my orders', { final: true });
    expect(exec.navigate).toHaveBeenCalledTimes(1);
    expect(exec.navigate).toHaveBeenCalledWith('orders');
    s.update('टमाटर एक किलो और checkout', { final: true });
    expect(exec.checkout).toHaveBeenCalledTimes(1);
  });

  it('a tapped undo puts the line back', () => {
    const { s, state } = setup();
    const { effects } = s.update('1 kg tomato and 2 bunches spinach', { final: true });
    expect(s.undoEffect(effects[0])).toBe(true);
    expect(state()).toEqual({ spi: 2 });
    expect(s.undoEffect(effects[0])).toBe(false);
  });
});
