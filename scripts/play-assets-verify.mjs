/**
 * `node scripts/play-assets-verify.mjs` — read android/play/*.png back and check each
 * one against the Play spec it was cut to, from the file's own bytes rather than from
 * what the generator believes it wrote.
 *
 * Worth being a separate file: the generator asserts nothing, and an asset that is the
 * wrong shape is caught by Play at upload, hours later, with a message that names the
 * rule and not the file. The IHDR is read by hand because there is no image library in
 * this repo and one PNG header is 8 lines of struct unpacking.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'android', 'play');

const COLOUR = {
  0: 'grayscale', 2: 'RGB (24-bit)', 3: 'palette', 4: 'gray+alpha', 6: 'RGBA (32-bit)',
};

/** width, height, bit depth and colour type, straight out of the IHDR. */
function ihdr(file) {
  const b = fs.readFileSync(file).subarray(0, 33);
  if (b.subarray(1, 4).toString() !== 'PNG') throw new Error(`${file} is not a PNG`);
  // 8 signature + 4 length + 4 "IHDR" = 16, then width, then height at 20.
  return {
    width: b.readUInt32BE(16),
    height: b.readUInt32BE(20),
    depth: b[24],
    colour: b[25],
    bytes: fs.statSync(file).size,
  };
}

const MB = 1024 * 1024;
const RULES = [
  {
    file: 'icon-512.png',
    want: 'app icon: 512x512, PNG, under 1 MB',
    check: (m) => m.width === 512 && m.height === 512 && m.bytes < 1 * MB,
  },
  {
    file: 'feature-graphic-1024x500.png',
    want: 'feature graphic: 1024x500, PNG, under 15 MB',
    check: (m) => m.width === 1024 && m.height === 500 && m.bytes < 15 * MB,
  },
];

// Every phone shot: 9:16 or 16:9, each side 320..3840, under 8 MB each, and Play
// takes between two and eight of them.
const phones = fs.readdirSync(OUT).filter((f) => f.startsWith('phone-') && f.endsWith('.png')).sort();
for (const f of phones) {
  RULES.push({
    file: f,
    want: 'phone screenshot: 9:16 or 16:9, sides 320..3840, under 8 MB',
    check: (m) => {
      const ratio = m.width / m.height;
      const ok = Math.abs(ratio - 9 / 16) < 0.005 || Math.abs(ratio - 16 / 9) < 0.005;
      const sides = [m.width, m.height].every((n) => n >= 320 && n <= 3840);
      return ok && sides && m.bytes < 8 * MB;
    },
  });
}

let bad = 0;
console.log(`\n  Google Play common visual assets — ${path.relative(ROOT, OUT)}\n`);
for (const r of RULES) {
  const file = path.join(OUT, r.file);
  if (!fs.existsSync(file)) {
    console.log(`  ✗ ${r.file} — missing`);
    bad++;
    continue;
  }
  const m = ihdr(file);
  const ok = r.check(m);
  if (!ok) bad++;
  console.log(
    `  ${ok ? '✓' : '✗'} ${r.file.padEnd(30)} ${String(m.width).padStart(4)}x${String(m.height).padEnd(4)}`
    + ` ${COLOUR[m.colour] || m.colour}  ${(m.bytes / 1024).toFixed(0).padStart(4)} KB`,
  );
  if (!ok) console.log(`      wanted ${r.want}`);
}

if (phones.length < 2 || phones.length > 8) {
  console.log(`  ✗ Play takes 2-8 phone screenshots; there are ${phones.length}`);
  bad++;
}

console.log(bad ? `\n  ${bad} problem(s)\n` : `\n  all ${RULES.length} assets within spec\n`);
process.exit(bad ? 1 : 0);
