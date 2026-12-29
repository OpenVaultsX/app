import { describe, expect, it } from 'vitest';

import messages from '@/i18n/messages.json';

import { ORDER_COLUMNS, POSITION_COLUMNS } from './columns';

describe('the account tables’ columns', () => {
  it('the terminal shows positions as Hyperliquid does, one line each, no share and no sort', () => {
    expect(POSITION_COLUMNS.terminal.map((key) => messages.en.Positions[key])).toEqual([
      'Coin',
      'Size',
      'Position value',
      'Entry price',
      'Mark price',
      'PnL (ROE %)',
      'Liq. price',
      'Margin',
      'Funding',
    ]);
    expect(POSITION_COLUMNS.terminal).not.toContain('share');
  });

  it('the terminal’s open orders keep their detail columns', () => {
    expect(ORDER_COLUMNS.terminal.map((key) => messages.en.Orders[key])).toEqual([
      'Time',
      'Type',
      'Coin',
      'Direction',
      'Size',
      'Original size',
      'Order value',
      'Price',
      'Reduce only',
      'Trigger conditions',
    ]);
  });

  it('the vault pages keep the full set with the share of notional', () => {
    expect(POSITION_COLUMNS.page).toContain('share');
    expect(ORDER_COLUMNS.page).toHaveLength(5);
  });
});
