import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import EmptyState from './EmptyState';

describe('EmptyState', () => {
  it('shows the title as a heading over the body', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, { title: 'Nothing yet' }, createElement('p', null, 'Soon.')),
    );
    expect(html).toMatch(/<h3>Nothing yet<\/h3><p>Soon\.<\/p>/);
  });

  it('leaves the heading out without a title, and takes the card shape', () => {
    const html = renderToStaticMarkup(createElement(EmptyState, { card: true, className: 'x' }, 'placeholder'));
    expect(html).not.toMatch(/<h3>/);
    expect(html).toMatch(/class="[^"]*card[^"]* x"/);
  });
});
