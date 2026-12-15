'use client';

import React, { useRef, type ReactNode } from 'react';
import clsx from 'clsx';

import styles from './Confirm.module.scss';

type Props = {
  title: string;
  /** What happens if the user goes ahead, one consequence per line. */
  points: string[];
  confirmLabel: string;
  cancelLabel: string;
  tone?: 'default' | 'danger';
  onConfirm: () => void;
  /** Renders the button that opens the confirmation. */
  trigger: (open: () => void) => ReactNode;
};

/** A consequential action asks first: what it does, in plain points, then confirm or cancel. */
const Confirm: React.FC<Props> = ({
  title,
  points,
  confirmLabel,
  cancelLabel,
  tone = 'default',
  onConfirm,
  trigger,
}) => {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      {trigger(() => dialog.current?.showModal())}
      <dialog
        ref={dialog}
        className={styles.dialog}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.panel}>
          <h3>{title}</h3>
          <ul>
            {points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          <div className={styles.buttons}>
            <button
              type="button"
              className={styles.cancel}
              onClick={() => dialog.current?.close()}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              className={clsx(styles.confirm, tone === 'danger' && styles.danger)}
              onClick={() => {
                dialog.current?.close();
                onConfirm();
              }}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export default Confirm;
