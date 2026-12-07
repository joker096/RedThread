import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

/*
 * Single source of truth for raster brand icons: public/icon.svg.
 * Regenerate with: node scripts/generate-brand-icons.mjs
 */
const iconSvg = await readFile(path.resolve('public/icon.svg'));

const targets = [
  ['public/favicon-16x16.png', 16, 16],
  ['public/favicon-32x32.png', 32, 32],
  ['public/apple-touch-icon.png', 180, 180],
  ['public/icon-192.png', 192, 192],
  ['public/icon-512.png', 512, 512],
  ['public/maskable-512.png', 512, 512],
];

for (const [relativePath, width, height] of targets) {
  await sharp(iconSvg)
    .resize(width, height, { fit: 'cover' })
    .png()
    .toFile(path.resolve(relativePath));
  console.log(`Generated ${relativePath} (${width}x${height})`);
}
