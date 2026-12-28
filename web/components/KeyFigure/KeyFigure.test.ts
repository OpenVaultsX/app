import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import KeyFigure, { KeyStrip } from './KeyFigure';

describe('KeyFigure', () => {
  it('is a dt/dd pair with the sub line and the hint as a tooltip', () => {
    const html = renderToStaticMarkup(
      createElement(KeyFigure, { label: 'TVL', value: '$1.2M', sub: '3 vaults', tone: 'up', hint: 'Why' }),
    );
    expect(html).toMatch(
      /^<div title="Why"><dt class="[^"]*hlp[^"]*">TVL<\/dt><dd class="up">\$1\.2M<\/dd><dd class="[^"]*ks[^"]*">3 vaults<\/dd><\/div>$/,
    );
  });

  it('leaves the sub line out without one, and the dt plain without a hint', () => {
    expect(renderToStaticMarkup(createElement(KeyFigure, { label: 'Fee', value: '10%' }))).toBe(
      '<div><dt>Fee</dt><dd>10%</dd></div>',
    );
  });

  it('lays the strip out in the columns asked for', () => {
    const html = renderToStaticMarkup(createElement(KeyStrip, { columns: 3, className: 'x' }, 'figures'));
    expect(html).toMatch(/^<dl class="[^"]*strip[^"]* x" style="--cols:3">figures<\/dl>$/);
  });
});
