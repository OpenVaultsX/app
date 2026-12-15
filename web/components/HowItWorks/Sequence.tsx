import React from 'react';
import clsx from 'clsx';
import { getTranslations } from 'next-intl/server';

import SourceLink from '@/ui/SourceLink/SourceLink';

import Reveal from './Reveal';
import styles from './HowItWorks.module.scss';

export type Actor = 'you' | 'leader' | 'anyone' | 'vault' | 'core';

/** One step: an arrow between two lifelines, a note on one (`to` omitted), or a refused call (`refused`). */
export type Step = { from: Actor; to?: Actor; code?: boolean; refused?: boolean };

type Props = {
  flow: string;
  actors: Actor[];
  steps: Step[];
};

/** A sequence diagram whose steps play in order when it scrolls into view. */
const Sequence: React.FC<Props> = async ({ flow, actors, steps }) => {
  const t = await getTranslations('HowItWorks');
  const col = (actor: Actor) => actors.indexOf(actor) + 1;

  return (
    <section
      className={styles.flow}
      id={flow}
    >
      <div className={styles.flowText}>
        <h3>{t(`flow.${flow}.title`)}</h3>
        <p>{t(`flow.${flow}.lead`)}</p>
      </div>
      <Reveal className={styles.sequence}>
        <div
          className={styles.lanes}
          style={{ '--cols': actors.length } as React.CSSProperties}
        >
          {actors.map((actor, i) => (
            <div
              key={actor}
              className={clsx(styles.participant, actor === 'core' && styles.participantCore)}
              style={{ gridColumn: i + 1, gridRow: 1 }}
            >
              {t(`actor.${actor}`)}
            </div>
          ))}
          {actors.map((actor, i) => (
            <span
              key={actor}
              className={styles.lifeline}
              style={{ left: `${((i + 0.5) / actors.length) * 100}%` }}
              aria-hidden="true"
            />
          ))}
          {steps.map((step, i) => {
            const label = t(`flow.${flow}.s${i + 1}`);
            const style = { '--i': i, gridRow: i + 2 } as React.CSSProperties;
            if (!step.to) {
              return (
                <div
                  key={i}
                  className={styles.note}
                  style={{ ...style, gridColumn: col(step.from) }}
                >
                  {label}
                </div>
              );
            }
            const a = col(step.from);
            const b = col(step.to);
            const span = Math.abs(b - a) + 1;
            return (
              <div
                key={i}
                className={clsx(styles.message, b < a && styles.leftward, step.refused && styles.refused)}
                style={
                  { ...style, gridColumn: `${Math.min(a, b)} / span ${span}`, '--span': span } as React.CSSProperties
                }
              >
                <span className={clsx(styles.messageLabel, step.code && styles.code)}>
                  {step.code ? <SourceLink symbol={`OpenVault.${label.split('(')[0]}`}>{label}</SourceLink> : label}
                </span>
                <span
                  className={styles.arrow}
                  aria-hidden="true"
                />
                <i
                  className={styles.spark}
                  aria-hidden="true"
                />
              </div>
            );
          })}
        </div>
      </Reveal>
    </section>
  );
};

export default Sequence;
