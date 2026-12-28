import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import Tag from './Tag';

describe('Tag', () => {
  it('is a span with the chip class, its tone and the caller’s class', () => {
    const html = renderToStaticMarkup(createElement(Tag, { tone: 'warn', className: 'x', title: 'why' }, 'API'));
    expect(html).toMatch(/^<span class="[^"]*tag[^"]*"/);
    expect(html).toMatch(/warn/);
    expect(html).toMatch(/ x"/);
    expect(html).toMatch(/title="why"/);
    expect(html).toMatch(/>API<\/span>$/);
  });

  it('is neutral by default', () => {
    expect(renderToStaticMarkup(createElement(Tag, null, 'Public'))).toMatch(/neutral/);
  });
});
