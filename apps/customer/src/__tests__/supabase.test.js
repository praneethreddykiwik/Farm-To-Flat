import { describe, expect, it, vi } from 'vitest';

// The resolver reads env.supabaseUrl; pin it so the test is independent of the local .env.
vi.mock('../lib/env', () => ({
  env: {
    supabaseUrl: 'https://proj.supabase.co',
    supabaseAnonKey: 'anon',
    apiUrl: 'https://api.fooducia.in',
  },
}));

const { resolveStorageImage, storagePublicUrl, renderedUrl, snapWidth } = await import(
  '../lib/supabase'
);

describe('supabase storage resolver (read-only)', () => {
  it('passes absolute and data URLs through unchanged', () => {
    const http = 'https://images.unsplash.com/photo-1.jpg?w=800';
    expect(resolveStorageImage(http)).toBe(http);
    expect(resolveStorageImage('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });

  it('turns a bucket-relative path into a public Storage URL', () => {
    expect(resolveStorageImage('product-images/p_palak.jpg')).toBe(
      'https://proj.supabase.co/storage/v1/object/public/product-images/p_palak.jpg',
    );
  });

  it('applies the default bucket to a bare key and strips leading slashes', () => {
    expect(storagePublicUrl('/p_tomato.jpg')).toBe(
      'https://proj.supabase.co/storage/v1/object/public/product-images/p_tomato.jpg',
    );
  });

  it('returns null for empty input so the caller shows its fallback tile', () => {
    expect(resolveStorageImage(null)).toBeNull();
    expect(resolveStorageImage('')).toBeNull();
    expect(resolveStorageImage(undefined)).toBeNull();
  });

  it('without a width, serves the original — existing callers are unaffected', () => {
    expect(resolveStorageImage('product-images/p_palak.jpg')).toBe(
      'https://proj.supabase.co/storage/v1/object/public/product-images/p_palak.jpg',
    );
  });
});

describe('rendered (resized) image URLs', () => {
  const ORIGINAL = 'https://proj.supabase.co/storage/v1/object/public/product-images/p_palak.jpg';

  it('rewrites our own Storage URL to the render endpoint at the asked width', () => {
    // Now routed through our own API, not supabase.co — the whole point of the fix.
    expect(renderedUrl(ORIGINAL, 240)).toBe(
      'https://api.fooducia.in/api/v1/img/p_palak.jpg?w=240&v=3',
    );
  });

  it('works from a bucket-relative path too, via resolveStorageImage', () => {
    expect(resolveStorageImage('product-images/p_palak.jpg', undefined, 120)).toBe(
      'https://api.fooducia.in/api/v1/img/p_palak.jpg?w=120&v=3',
    );
  });

  it('snaps to the ladder rather than asking for a pixel-perfect width', () => {
    expect(snapWidth(1)).toBe(120);
    expect(snapWidth(120)).toBe(120);
    expect(snapWidth(121)).toBe(240);
    expect(snapWidth(500)).toBe(960);
    expect(snapWidth(1200)).toBe(1536);
    expect(snapWidth(99999)).toBe(1536); // clamped to the upload size, never an unbounded request
  });

  it('leaves third-party hosts alone — they do not understand these parameters', () => {
    const unsplash = 'https://images.unsplash.com/photo-1.jpg?w=800';
    expect(renderedUrl(unsplash, 240)).toBe(unsplash);
    expect(resolveStorageImage(unsplash, undefined, 240)).toBe(unsplash);
  });

  it('re-sizes our own proxy URL (what the catalogue sends) to the width actually drawn', () => {
    // The catalogue hands out `?w=480&v=2`. The product page draws far wider than that; keeping the
    // 480 is what made every product photo blurry.
    const fromCatalogue = 'https://api.fooducia.in/api/v1/img/1791455759333-npbk1e.png?w=480&v=2';
    expect(renderedUrl(fromCatalogue, 1800)).toBe(
      'https://api.fooducia.in/api/v1/img/1791455759333-npbk1e.png?w=1536&v=3',
    );
    expect(renderedUrl(fromCatalogue, 590)).toBe(
      'https://api.fooducia.in/api/v1/img/1791455759333-npbk1e.png?w=960&v=3',
    );
  });

  it('is stable: re-sizing an already-sized URL to the same width gives the same URL', () => {
    const once = renderedUrl(ORIGINAL, 240);
    expect(renderedUrl(once, 240)).toBe(once);
  });

  it('never rebuilds a proxy-looking URL whose key is not a plain image filename', () => {
    const odd = 'https://api.fooducia.in/api/v1/img/..%2fsecret?w=480';
    expect(renderedUrl(odd, 960)).toBe(odd);
    const other = 'https://evil.example/api/v1/img/x.png?w=480';
    expect(renderedUrl(other, 960)).toBe(other);
  });

  it('passes through null/empty untouched', () => {
    expect(renderedUrl(null, 240)).toBeNull();
    expect(renderedUrl('', 240)).toBe('');
  });
});
