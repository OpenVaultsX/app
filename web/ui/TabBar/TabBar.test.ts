import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import TabBar from './TabBar';

const options = [
  { value: 'a', label: 'One' },
  { value: 'b', label: 'Two' },
] as const;

describe('TabBar', () => {
  it('is a labelled tablist of tab buttons, the chosen one selected', () => {
    const html = renderToStaticMarkup(
      createElement(TabBar<'a' | 'b'>, { value: 'b', options, onChange: () => {}, label: 'Sections' }),
    );
    expect(html).toMatch(/role="tablist"[^>]*aria-label="Sections"/);
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toMatch(/aria-selected="false"[^>]*>One</);
    expect(html).toMatch(/aria-selected="true"[^>]*>Two</);
    expect(html.match(/type="button"/g)).toHaveLength(2);
  });

  it('takes the dense and fill shapes and the caller’s class', () => {
    const html = renderToStaticMarkup(
      createElement(TabBar<'a' | 'b'>, {
        value: 'a',
        options,
        onChange: () => {},
        size: 'dense',
        fill: true,
        className: 'x',
      }),
    );
    expect(html).toMatch(/class="[^"]*dense[^"]*fill[^"]* x"/);
  });
});
