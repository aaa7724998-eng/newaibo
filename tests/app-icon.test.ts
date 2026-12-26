import fs from 'node:fs';
import { expect, it } from 'vitest';

const pwa = new URL('../src/pwa/', import.meta.url);

it('every manifest icon exists at the size it claims, with one maskable', () => {
  const { icons } = JSON.parse(fs.readFileSync(new URL('manifest.webmanifest', pwa), 'utf8'));
  for (const icon of icons) {
    const png = fs.readFileSync(new URL(icon.src, pwa));
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
  }
  expect(icons.filter((i: { purpose: string }) => i.purpose === 'maskable')).toHaveLength(1);
});
