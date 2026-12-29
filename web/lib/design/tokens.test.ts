import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { render } from '../../scripts/sync-tokens.mjs';

import { CARD_THEMES, INK, SCSS_TOKENS, SHELL } from './tokens';

describe('design tokens', () => {
  it('styles/tokens/_ink.scss is written from them (npm run tokens:sync)', () => {
    const scss = fs.readFileSync(path.resolve(__dirname, '../../styles/tokens/_ink.scss'), 'utf8');
    expect(scss).toBe(render(SCSS_TOKENS));
  });

  it('every colour is a six-digit hex', () => {
    for (const value of [...Object.values(INK), ...Object.values(SHELL), ...Object.values(SCSS_TOKENS)]) {
      expect(value).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('the card writes in the shell’s text and the paper’s own ink', () => {
    expect(CARD_THEMES.night.dim).toBe(SHELL.textMuted);
    expect(CARD_THEMES.paper.dim).toBe(INK.muted);
  });
});
