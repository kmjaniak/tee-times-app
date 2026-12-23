// Draws a QR code as an SVG, so the app needs no library or outside service for it.
// Only what an invite link needs: plain text up to 106 bytes, "medium" error correction, versions 1 to 6.
// For each version: error correction bytes per block, blocks, data bytes per block, and where the small squares go.
const VERSIONS = [null, [10, 1, 16, 0], [16, 1, 28, 18], [26, 1, 44, 22], [18, 2, 32, 26], [24, 2, 43, 30], [16, 4, 27, 34]];

// Reed-Solomon error correction, over the field QR codes use.
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x > 255) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);
function errorBytes(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) gen = [...gen, 0].map((v, j) => v ^ (j ? mul(gen[j - 1], EXP[i]) : 0));
  const rest = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rest[i]; if (f) gen.forEach((g, j) => { rest[i + j] ^= mul(g, f); }); }
  return rest.slice(data.length);
}

const MASKS = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2,
  (r, c) => (r * c) % 2 + (r * c) % 3, (r, c) => ((r * c) % 2 + (r * c) % 3) % 2, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2];

// The code as rows of true (dark) and false.
export function qrGrid(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = VERSIONS.findIndex((v) => v && v[1] * v[2] >= bytes.length + 2);
  if (version < 0) throw new Error('Too long for a QR code');
  const [ecc, blocks, per, small] = VERSIONS[version], size = 17 + version * 4;

  // The bits: "bytes" mode, the length, the text, then filler.
  let bits = '0100' + bytes.length.toString(2).padStart(8, '0') + bytes.map((b) => b.toString(2).padStart(8, '0')).join('') + '0000';
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; data.length < blocks * per; i++) data.push(i % 2 ? 0x11 : 0xec);
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * per, (i + 1) * per)), checks = parts.map((p) => errorBytes(p, ecc));
  const out = [];
  for (let i = 0; i < per; i++) parts.forEach((p) => out.push(p[i]));
  for (let i = 0; i < ecc; i++) checks.forEach((p) => out.push(p[i]));
  const stream = out.map((b) => b.toString(2).padStart(8, '0')).join('');

  // The fixed marks: three big corner squares, the dotted lines between them, and one small square.
  const grid = Array.from({ length: size }, () => Array(size).fill(null));
  const put = (r, c, v) => { if (r >= 0 && c >= 0 && r < size && c < size) grid[r][c] = v; };
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) {
    const d = Math.max(Math.abs(r - 3), Math.abs(c - 3)); put(r0 + r, c0 + c, d !== 2 && d < 4);
  }
  for (let i = 8; i < size - 8; i++) { put(6, i, i % 2 === 0); put(i, 6, i % 2 === 0); }
  if (small) for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) put(small + r, small + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  const format = (mask) => { // which mask and error correction were used, written twice
    let rem = mask << 10;
    for (let i = 14; i >= 10; i--) if (rem >> i & 1) rem ^= 0x537 << (i - 10);
    const f = (mask << 10 | rem) ^ 0x5412, bit = (i) => !!(f >> i & 1);
    for (let i = 0; i < 15; i++) {
      put(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, bit(i));
      put(8, i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i, bit(i));
    }
    put(size - 8, 8, true);
  };
  format(0);
  const free = grid.map((row) => row.map((v) => v === null));
  let n = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) for (const c of [right, right - 1]) { const r = up ? size - 1 - i : i; if (free[r][c]) grid[r][c] = stream[n++] === '1'; }
  }
  // Try all 8 masks and keep the one that's easiest for a camera to read.
  let best = null;
  MASKS.forEach((flip, mask) => {
    format(mask);
    const g = grid.map((row, r) => row.map((v, c) => (free[r][c] && flip(r, c) === 0 ? !v : v)));
    const score = penalty(g);
    if (!best || score < best.score) best = { g, score };
  });
  return best.g;
}
function penalty(g) {
  const size = g.length, lines = [...g, ...g.map((_, c) => g.map((row) => row[c]))].map((l) => l.map((v) => (v ? 1 : 0)).join(''));
  let p = 0;
  for (const l of lines) {
    for (const run of l.match(/0{5,}|1{5,}/g) || []) p += run.length - 2;
    for (let i = 0; i + 11 <= size; i++) { const s = l.slice(i, i + 11); if (s === '10111010000' || s === '00001011101') p += 40; }
  }
  for (let r = 1; r < size; r++) for (let c = 1; c < size; c++) if (g[r][c] === g[r - 1][c] && g[r][c] === g[r][c - 1] && g[r][c] === g[r - 1][c - 1]) p += 3;
  const dark = lines.slice(0, size).join('').split('1').length - 1;
  return p + 10 * Math.floor(Math.abs(dark * 20 / (size * size) - 10));
}

export function qrSvg(text, label) {
  const g = qrGrid(text), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  svg.setAttribute('viewBox', '-4 -4 ' + (g.length + 8) + ' ' + (g.length + 8)); // cameras need the white border
  svg.setAttribute('class', 'qr'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); svg.setAttribute('shape-rendering', 'crispEdges');
  path.setAttribute('d', g.map((row, r) => row.map((v, c) => (v ? 'M' + c + ' ' + r + 'h1v1h-1z' : '')).join('')).join(''));
  svg.append(path);
  return svg;
}
