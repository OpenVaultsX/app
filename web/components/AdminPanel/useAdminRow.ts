'use client';

import { useState } from 'react';

type Edit = { save: (input: string) => Promise<unknown> | null };

/** The typed value of one setting and its save: invalid input is flagged, a sent call clears the field. */
export function useAdminRow(edit: Edit | undefined) {
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);

  return {
    value,
    invalid,
    change: (next: string) => {
      setValue(next);
      setInvalid(false);
    },
    save: async () => {
      if (!edit) return;
      const call = edit.save(value.trim());
      if (call === null) return setInvalid(true);
      // tx.run resolves to the receipt, or null if the call failed or was declined: keep the input then.
      if (await call) setValue('');
    },
  };
}
