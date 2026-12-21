import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test } from 'vitest';
import { z } from 'zod';

const PUBLIC_DIR = resolve(import.meta.dirname, '../../public');
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;

const manifestIconSchema = z.object({
  src: z.string().startsWith('/'),
  sizes: z.string().min(1),
  type: z.string().min(1),
  purpose: z.string().optional(),
});

const webManifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  short_name: z.string().min(1),
  description: z.string().min(1),
  start_url: z.string().startsWith('/'),
  scope: z.string().startsWith('/'),
  display: z.enum(['standalone', 'minimal-ui', 'fullscreen', 'browser']),
  background_color: z.string().min(1),
  theme_color: z.string().min(1),
  icons: z.array(manifestIconSchema).min(2),
});

function readPngDimensions(buffer: Buffer): { readonly width: number; readonly height: number } {
  for (const [index, byte] of PNG_SIGNATURE.entries()) {
    expect(buffer[index], `PNG signature byte ${index}`).toBe(byte);
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

test('web manifest is valid and references existing installable icons', () => {
  const raw = readFileSync(resolve(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8');
  const manifest = webManifestSchema.parse(JSON.parse(raw));

  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/notes');

  const pngIcons = manifest.icons.filter((icon) => icon.type === 'image/png');
  expect(pngIcons.some((icon) => icon.sizes === '192x192')).toBe(true);
  expect(pngIcons.some((icon) => icon.sizes === '512x512')).toBe(true);
  expect(pngIcons.some((icon) => icon.purpose?.includes('maskable'))).toBe(true);

  for (const icon of manifest.icons) {
    const file = readFileSync(resolve(PUBLIC_DIR, icon.src.slice(1)));
    expect(file.byteLength, `${icon.src} must not be empty`).toBeGreaterThan(0);
  }

  for (const icon of pngIcons) {
    const file = readFileSync(resolve(PUBLIC_DIR, icon.src.slice(1)));
    const { width, height } = readPngDimensions(file);
    expect(`${width}x${height}`, `${icon.src} dimensions`).toBe(icon.sizes);
  }
});
