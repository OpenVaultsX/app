#!/usr/bin/env node
// Counts the visual habits that make a page read as machine-made (glass everywhere, glows, gradient washes, pills,
// endless animations, gradient text, "·"-joined meta strings) and fails when a habit goes over its budget.
// Usage: node scripts/design-check.mjs [--list]   (--list prints every hit with its file and line)

import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIRS = ['app', 'components', 'ui', 'styles'];

// Each rule: what it matches, where, and how many hits the site may have. Budgets are what is left on purpose: the
// header blur, glass panels (one blur in the glass mixin, three soft lights behind the page), the vault art (conic
// gradients, its animations, the aura mask on the vault page), the spinner, the arrow in the contract map's route
// list. One signature effect is a choice; the same effect on every panel is a template.
const RULES = [
  { name: 'Glass blur (backdrop-filter)', re: /(?<!-webkit-)backdrop-filter\s*:/, ext: '.scss', budget: 2 },
  { name: 'Gradient wash (radial-gradient)', re: /radial-gradient\(/, ext: '.scss', budget: 5 },
  { name: 'Conic gradient', re: /conic-gradient\(/, ext: '.scss|.tsx', budget: 2 },
  {
    name: 'Glow shadow (accent-coloured box-shadow)',
    re: /box-shadow:[^;]*(accent|glow|\$glow)/,
    ext: '.scss',
    budget: 0,
  },
  { name: 'Glow filter (drop-shadow)', re: /drop-shadow\(/, ext: '.scss', budget: 0 },
  { name: 'Text shadow glow', re: /text-shadow:/, ext: '.scss', budget: 0 },
  { name: 'Gradient text', re: /background-clip:\s*text/, ext: '.scss', budget: 0 },
  { name: 'Pill shape (radius 999px)', re: /border-radius:\s*999px/, ext: '.scss', budget: 2 },
  // Corners come from the shape tokens (styles/variables.scss): 0 and 50% only as raw values.
  { name: 'Raw radius (use a shape token)', re: /border-radius:[^;]*\b[1-9]\d*px/, ext: '.scss', budget: 0 },
  { name: 'Large radius (>= 18px)', re: /border-radius:\s*(1[89]|[2-9]\d)px/, ext: '.scss', budget: 0 },
  { name: 'Endless animation', re: /\binfinite\b/, ext: '.scss|.tsx', budget: 6 },
  { name: 'Hover lift (translateY on hover)', re: /&:hover[^}]*translateY/s, ext: '.scss', budget: 0, block: true },
  { name: 'Middle-dot meta string', re: /\s·\s/, ext: '.tsx|.json', budget: 0 },
  // Typography stays on the scale in styles/variables.scss: a raw size or weight is how the system drifts.
  { name: 'Font size off the scale (raw px)', re: /font-size:\s*\d+px/, ext: '.scss', budget: 0 },
  { name: 'Font weight off the scale (raw number)', re: /font-weight:\s*\d{3}\b/, ext: '.scss', budget: 0 },
  { name: 'Arrow glyph in copy (→ ↗)', re: /[→↗]/, ext: '.tsx|.json', budget: 1 },
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : files(full);
    return [full];
  });
}

const all = [...DIRS.flatMap((dir) => files(path.join(root, dir))), path.join(root, 'i18n/messages.json')];
const list = process.argv.includes('--list');
let failed = 0;

for (const rule of RULES) {
  const exts = rule.ext.split('|');
  const hits = [];
  for (const file of all.filter((f) => exts.some((ext) => f.endsWith(ext)))) {
    const text = fs.readFileSync(file, 'utf8');
    if (rule.block) {
      // Rules that span lines: count matches in the whole file.
      const count = text.match(new RegExp(rule.re.source, 'gs'))?.length ?? 0;
      for (let i = 0; i < count; i++) hits.push(path.relative(root, file));
      continue;
    }
    text.split('\n').forEach((line, i) => {
      if (rule.re.test(line)) hits.push(`${path.relative(root, file)}:${i + 1}`);
    });
  }
  const over = hits.length > rule.budget;
  if (over) failed++;
  console.log(`${over ? '✗' : '✓'} ${rule.name}: ${hits.length} (budget ${rule.budget})`);
  if (list || over) for (const hit of hits) console.log(`    ${hit}`);
}

process.exit(failed ? 1 : 0);
