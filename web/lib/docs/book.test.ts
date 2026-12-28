import { describe, expect, it } from 'vitest';

import { HINT_MARK, hintsToBlockquotes } from './book';

describe('hintsToBlockquotes', () => {
  it('turns a GitBook hint into a blockquote marked with its style, no HTML', () => {
    const md = 'Before\n\n{% hint style="warning" %}\nMind the **gap**.\n\nSecond paragraph.\n{% endhint %}\n\nAfter';
    const out = hintsToBlockquotes(md);
    expect(out).toBe('Before\n\n> [!warning]\n> Mind the **gap**.\n>\n> Second paragraph.\n\nAfter');
    expect(out).not.toContain('<');
    expect(out.split('\n')[2].replace(/^> /, '')).toMatch(HINT_MARK);
  });

  it('leaves Markdown without hints as it is, and raw HTML is for the renderer to show as text', () => {
    expect(hintsToBlockquotes('# Title\n\n<b>bold?</b>')).toBe('# Title\n\n<b>bold?</b>');
  });

  it('converts every hint of a page', () => {
    const md = '{% hint style="info" %}\nA\n{% endhint %}\n\n{% hint style="danger" %}\nB\n{% endhint %}';
    expect(hintsToBlockquotes(md)).toBe('> [!info]\n> A\n\n> [!danger]\n> B');
  });
});
