'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import BrandMark from '@/components/BrandMark/BrandMark';
import { Link } from '@/i18n/routing';
import { ICON_GROUPS } from '@/lib/config/brandIcons';
import { ART_MENU, FONTS, FONT_VARIABLES, HEROES, SURFACES, THEMES, PRINTS, CORNERS, useTheme } from '@/lib/theme';

import styles from './ThemeSwitcher.module.scss';

/**
 * The header's settings gear: palettes as live previews (each card takes its own palette through data-theme), panel,
 * vault-header, card and art styles, and a link to the platform's settings page.
 */
const ThemeSwitcher: React.FC = () => {
  const t = useTranslations('Theme');
  const tHeader = useTranslations('Header');
  const {
    theme,
    setTheme,
    surface,
    setSurface,
    hero,
    setHero,
    art,
    setArt,
    print,
    setPrint,
    corners,
    setCorners,
    font,
    setFont,
    icon,
    setIcon,
  } = useTheme();
  const [open, setOpen] = useState(false);
  const [iconsOpen, setIconsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className={styles.root}
    >
      <button
        type="button"
        className={styles.trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tHeader('settings')}
        title={tHeader('settings')}
        onClick={() => setOpen((value) => !value)}
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
        </svg>
      </button>
      {open ? (
        <div
          className={styles.panel}
          role="dialog"
          aria-label={tHeader('settings')}
        >
          <p className={styles.heading}>{t('label')}</p>
          <div
            className={styles.themes}
            role="radiogroup"
            aria-label={t('label')}
          >
            {THEMES.map((name) => (
              <button
                key={name}
                type="button"
                role="radio"
                aria-checked={name === theme}
                data-theme={name}
                className={clsx(styles.card, name === theme && styles.selected)}
                title={t(`note.${name}`)}
                onClick={() => setTheme(name)}
              >
                <span
                  className={styles.preview}
                  aria-hidden="true"
                >
                  <i className={styles.bar} />
                  <i className={styles.pill} />
                  <i className={styles.up} />
                  <i className={styles.down} />
                </span>
                <span className={styles.cardName}>{t(`name.${name}`)}</span>
              </button>
            ))}
          </div>

          <p className={styles.heading}>{t('font')}</p>
          <div
            className={styles.fonts}
            role="radiogroup"
            aria-label={t('font')}
          >
            {FONTS.map((name) => (
              <button
                key={name}
                type="button"
                role="radio"
                aria-checked={name === font}
                className={clsx(styles.fontCard, name === font && styles.fontOn)}
                style={{ fontFamily: `var(${FONT_VARIABLES[name]}), system-ui, sans-serif` }}
                onClick={() => setFont(name)}
              >
                <span className={styles.fontSample}>Aa 0123</span>
                <span className={styles.fontName}>{t(`fonts.${name}`)}</span>
              </button>
            ))}
          </div>

          <p className={styles.heading}>{t('logo')}</p>
          <button
            type="button"
            className={styles.logoCurrent}
            aria-expanded={iconsOpen}
            aria-label={t('logoChange')}
            title={t('logoChange')}
            onClick={() => setIconsOpen((value) => !value)}
          >
            <BrandMark
              id={icon}
              className={styles.logoMark}
            />
            <span>{t('logoChange')}</span>
          </button>
          {iconsOpen
            ? ICON_GROUPS.map((group) => (
                <div
                  key={group.key}
                  className={styles.iconGroup}
                >
                  <span className={styles.optionNote}>{t(`logoGroups.${group.key}`)}</span>
                  <div
                    className={styles.icons}
                    role="radiogroup"
                    aria-label={t(`logoGroups.${group.key}`)}
                  >
                    {group.ids.map((id) => (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={icon === id}
                        aria-label={id}
                        title={id}
                        className={clsx(styles.iconButton, icon === id && styles.iconOn)}
                        onClick={() => {
                          setIcon(id);
                          setIconsOpen(false);
                        }}
                      >
                        <BrandMark
                          id={id}
                          className={styles.iconMark}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              ))
            : null}

          <div className={styles.rows}>
            <div className={styles.styleRow}>
              <span className={styles.optionName}>{t('surface')}</span>
              <div
                className={styles.segment}
                role="radiogroup"
                aria-label={t('surface')}
              >
                {SURFACES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={surface === value}
                    className={clsx(styles.segmentItem, surface === value && styles.segmentOn)}
                    onClick={() => setSurface(value)}
                  >
                    {t(`surfaces.${value}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.styleRow}>
              <span className={styles.optionName}>{t('corners')}</span>
              <div
                className={styles.segment}
                role="radiogroup"
                aria-label={t('corners')}
              >
                {CORNERS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={corners === value}
                    className={clsx(styles.segmentItem, corners === value && styles.segmentOn)}
                    onClick={() => setCorners(value)}
                  >
                    {t(`cornerStyles.${value}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.styleRow}>
              <span className={styles.optionName}>{t('hero')}</span>
              <div
                className={styles.segment}
                role="radiogroup"
                aria-label={t('hero')}
              >
                {HEROES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={hero === value}
                    className={clsx(styles.segmentItem, hero === value && styles.segmentOn)}
                    onClick={() => setHero(value)}
                  >
                    {t(`heroes.${value}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.styleRow}>
              <span className={styles.optionName}>{t('art')}</span>
              <div
                className={styles.segment}
                role="radiogroup"
                aria-label={t('art')}
              >
                {ART_MENU.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={art === value}
                    className={clsx(styles.segmentItem, art === value && styles.segmentOn)}
                    onClick={() => setArt(value)}
                  >
                    {t(`artStyles.${value}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.styleRow}>
              <span className={styles.optionName}>{t('print')}</span>
              <div
                className={styles.segment}
                role="radiogroup"
                aria-label={t('print')}
              >
                {PRINTS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={print === value}
                    className={clsx(styles.segmentItem, print === value && styles.segmentOn)}
                    onClick={() => setPrint(value)}
                  >
                    {t(`prints.${value}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <Link
            href="/admin"
            className={styles.platform}
            onClick={() => setOpen(false)}
          >
            <span>
              <span className={styles.optionName}>{tHeader('platformSettings')}</span>
              <span className={styles.optionNote}>{tHeader('platformSettingsNote')}</span>
            </span>
            <span aria-hidden="true">›</span>
          </Link>
        </div>
      ) : null}
    </div>
  );
};

export default ThemeSwitcher;
