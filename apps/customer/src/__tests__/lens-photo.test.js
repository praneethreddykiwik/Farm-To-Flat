import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LENS_MAX_BASE64, LENS_SOURCES, lensPhotoProblem } from '../lib/lensPhoto';

// 15 Dec 2026, owner: "provide option to upload images" — the AI camera offers the camera AND the
// gallery, and a gallery photo meets the same limits as a camera photo.
describe('photo search: camera or gallery', () => {
  it('offers both, camera first', () => {
    expect(LENS_SOURCES.map((s) => s.source)).toEqual(['camera', 'library']);
    expect(LENS_SOURCES[1].label).toMatch(/gallery/i);
  });

  it('a camera-sized JPEG, PNG or WebP goes through', () => {
    for (const contentType of ['image/jpeg', 'image/png', 'image/webp'])
      expect(lensPhotoProblem({ contentType, dataBase64: 'x'.repeat(2_000_000) })).toBe('');
  });

  it('a photo over the server limit, or a type it cannot read, is explained, not sent', () => {
    expect(
      lensPhotoProblem({ contentType: 'image/jpeg', dataBase64: 'x'.repeat(LENS_MAX_BASE64 + 1) }),
    ).toMatch(/too large/);
    expect(lensPhotoProblem({ contentType: 'image/heic', dataBase64: 'x' })).toMatch(/JPEG or PNG/);
    expect(lensPhotoProblem(null)).not.toBe('');
  });

  it("the limit is the server's own", () => {
    const api = readFileSync(new URL('../../../api/src/routes/ai.js', import.meta.url), 'utf8');
    expect(api).toContain('const MAX_BASE64 = 4 * 1024 * 1024;');
    expect(api).toContain("z.enum(['image/jpeg', 'image/png', 'image/webp'])");
  });

  it('gallery photos use the camera settings, and iOS hands HEIC over as JPEG', () => {
    const src = readFileSync(new URL('../lib/photoPicker.js', import.meta.url), 'utf8');
    expect(src).toMatch(/launchImageLibraryAsync\(\{\s*\.\.\.OPTS/);
    expect(src).toContain('Compatible');
    expect(src).toContain('quality: 0.55');
    expect(src).toContain('exif: false');
  });

  it('the button asks where the photo comes from', () => {
    const src = readFileSync(new URL('../components/LensButton.js', import.meta.url), 'utf8');
    expect(src).toContain('LENS_SOURCES');
    expect(src).toContain('lensPhotoProblem(shot)');
    expect(src).toContain('onPress={choose}');
  });
});
