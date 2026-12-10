import { describe, expect, it } from 'vitest';
import { noteToShow } from '../lib/voice/note';

const NOTES = new Set(['cleared', 'navigated']);
const cleared = { kind: 'cleared', at: 1 };

describe('the voice panel note belongs to its own sentence (11 Dec 2026)', () => {
  it('shows "Basket cleared" while the words that cleared it are on screen, as they grow', () => {
    const seen = new Map();
    expect(noteToShow([cleared], 'clear the basket', NOTES, seen)).toBe(cleared);
    expect(noteToShow([cleared], 'Clear the basket.', NOTES, seen)).toBe(cleared);
    expect(noteToShow([cleared], 'clear the basket please', NOTES, seen)).toBe(cleared);
  });

  it('goes as soon as the next sentence starts, before it has done anything', () => {
    const seen = new Map();
    noteToShow([cleared], 'clear the basket', NOTES, seen);
    expect(noteToShow([cleared], 'add', NOTES, seen)).toBeNull();
    expect(noteToShow([cleared], 'add tomato', NOTES, seen)).toBeNull();
  });

  it('goes when something newer was done, even in the same sentence', () => {
    const seen = new Map();
    const added = { kind: 'added', at: 2 };
    expect(noteToShow([cleared, added], 'clear the basket and add tomato', NOTES, seen)).toBeNull();
  });

  it('a later note replaces it, and a typed sentence works letter by letter', () => {
    const seen = new Map();
    noteToShow([cleared], 'clear basket', NOTES, seen);
    const nav = { kind: 'navigated', at: 3 };
    expect(noteToShow([cleared, nav], 'open orders', NOTES, seen)).toBe(nav);
    expect(noteToShow([cleared, nav], 'open orders now', NOTES, seen)).toBe(nav);
    expect(noteToShow([cleared, nav], 'o', NOTES, seen)).toBeNull();
  });

  it('nothing done: no note', () => {
    expect(noteToShow([], 'hello', NOTES, new Map())).toBeNull();
  });
});
