'use client';

import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import VaultRow from '@/components/VaultRow/VaultRow';
import VaultTile from '@/components/VaultTile/VaultTile';
import { Link } from '@/i18n/routing';
import { SMALL_TVL_USD } from '@/lib/config/constants';
import { useHyperliquidVaultFacts } from '@/lib/hooks/useHyperliquidVaultFacts';
import { useListedVaults } from '@/lib/hooks/useListedVaults';
import { useNow } from '@/lib/hooks/useNow';
import {
  DETAIL_SORTS,
  filterVaults,
  sortVaults,
  type SortKey,
  type VaultSource,
  type VaultTag,
} from '@/lib/vaults/listing';
import { parseWeights, withScores, DEFAULT_WEIGHTS, type ScoreWeights } from '@/lib/vaults/score';
import Button, { buttonClass } from '@/ui/Button/Button';
import Slider from '@/ui/Slider/Slider';
import Tabs from '@/ui/Tabs/Tabs';

import styles from './VaultList.module.scss';

const SORTS: SortKey[] = [
  'tvl',
  'month',
  'week',
  'apr',
  'riskAdjusted',
  'pnlDay',
  'pnlMonth',
  'pnlAll',
  'pnlPerValue',
  'drawdown',
  'consistency',
  'followers',
  'leaderShare',
  'age',
];
const WEIGHTS: (keyof ScoreWeights)[] = ['month', 'drawdown', 'consistency', 'tvl'];
const WEIGHTS_KEY = 'hypervaults:sort-weights';
/** How many Hyperliquid vaults from the top of the list get their details (followers, leader share, fee) loaded. */
const DETAILS_TOP = 50;

const PAGE = 50;
const TAGS: VaultTag[] = ['agent', 'strict', 'protocol', 'leader'];
const COLUMNS: { key: SortKey | null; label: string }[] = [
  { key: null, label: 'vault' },
  { key: null, label: 'labels' },
  { key: 'tvl', label: 'tvl' },
  { key: 'month', label: 'month' },
  { key: 'apr', label: 'apr' },
  { key: 'age', label: 'age' },
  { key: null, label: 'lastMonth' },
];

type SourceFilter = 'all' | VaultSource | 'mine';
type View = 'cards' | 'table';
const VIEW_KEY = 'hypervaults:vault-view';

/** Our vaults and Hyperliquid's in one ranked list, with labels to filter by and sortable columns. */
const VaultList: React.FC = () => {
  const t = useTranslations('VaultList');
  const now = useNow(60_000);
  const { ours, histories, hyperliquid, mine, ourListed, all } = useListedVaults();

  const [source, setSource] = useState<SourceFilter>('all');
  const [tags, setTags] = useState<VaultTag[]>([]);
  const [query, setQuery] = useState('');
  const [hideSmall, setHideSmall] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: 'tvl', ascending: false });
  // Our vaults stay on top until the visitor picks a sort order themselves.
  const [pinOurs, setPinOurs] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const [view, setViewState] = useState<View>('cards');
  const [weights, setWeightsState] = useState<ScoreWeights>(DEFAULT_WEIGHTS);
  const [customOpen, setCustomOpen] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(VIEW_KEY);
      if (saved === 'cards' || saved === 'table') setViewState(saved);
      setWeightsState(parseWeights(localStorage.getItem(WEIGHTS_KEY)));
    } catch {
      // Storage blocked: the defaults it is.
    }
  }, []);
  const setWeight = (key: keyof ScoreWeights, value: number) => {
    const next = { ...weights, [key]: value };
    setWeightsState(next);
    try {
      localStorage.setItem(WEIGHTS_KEY, JSON.stringify(next));
    } catch {
      // Not saved; fine for this visit.
    }
  };
  const setView = (next: View) => {
    setViewState(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Not saved; fine for this visit.
    }
  };

  // One reveal, once everything the order and the card colours depend on is in (our vaults, their histories and
  // Hyperliquid's list), so nothing jumps or re-sorts in front of the visitor. A slow source never holds it back
  // for more than a few seconds.
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setTimedOut(true), 4_000);
    return () => clearTimeout(id);
  }, []);
  const ready =
    timedOut || (!ours.isLoading && !hyperliquid.isLoading && histories.every((history) => !history.isLoading));

  const filtered = useMemo(() => {
    const passing = filterVaults(source === 'mine' ? all.filter((vault) => vault.mine) : all, {
      sources: source === 'all' || source === 'mine' ? ['openvaults', 'hyperliquid'] : [source],
      tags,
      query,
      minTvl: hideSmall && source !== 'mine' ? SMALL_TVL_USD : 0,
    });
    // The custom score ranks each vault among those passing the filters.
    return sort.key === 'custom' ? withScores(passing, weights) : passing;
  }, [all, source, tags, query, hideSmall, sort.key, weights]);

  // Details come for the top of the list as it is sorted; sorting by the details themselves ranks the largest vaults.
  const detailSort = !pinOurs && DETAIL_SORTS.includes(sort.key);
  const detailTargets = useMemo(
    () =>
      ready
        ? (detailSort ? sortVaults(filtered, 'tvl') : sortVaults(filtered, sort.key, sort.ascending))
            .filter((vault) => vault.source === 'hyperliquid')
            .slice(0, DETAILS_TOP)
            .map((vault) => vault.address)
        : [],
    [ready, filtered, detailSort, sort],
  );
  const details = useHyperliquidVaultFacts(detailTargets);
  const withDetails = useMemo(() => {
    const byAddress = new Map(detailTargets.map((address, i) => [address, details.facts[i]]));
    return filtered.map((vault) => {
      const facts = vault.source === 'hyperliquid' ? byAddress.get(vault.address) : undefined;
      return facts ? { ...vault, ...facts } : vault;
    });
  }, [filtered, detailTargets, details.facts]);
  // Until the details are in, a details sort keeps the order by value, so the list re-sorts once, not card by card.
  const detailsPending = detailSort && !details.settled;

  const visible = useMemo(
    () =>
      (detailsPending ? sortVaults(withDetails, 'tvl') : sortVaults(withDetails, sort.key, sort.ascending)).sort(
        (a, b) => (pinOurs ? Number(b.source === 'openvaults') - Number(a.source === 'openvaults') : 0),
      ),
    [withDetails, detailsPending, sort, pinOurs],
  );

  // The pills react at once; the heavier list re-render follows in the background.
  const deferredVisible = useDeferredValue(visible);
  const deferredPending = deferredVisible !== visible;

  // A vault has exactly one of these labels (our vaults: API key or rules on-chain; Hyperliquid's: protocol or a
  // leader's), so picking two would always match nothing: one at a time, a second click clears it.
  const toggleTag = (tag: VaultTag) => {
    setTags((current) => (current.includes(tag) ? [] : [tag]));
    // A label of the other source's vaults would empty the list: widen the source instead.
    const oursOnly = tag === 'agent' || tag === 'strict';
    if ((oursOnly && source === 'hyperliquid') || (!oursOnly && source === 'openvaults')) setSource('all');
    setShown(PAGE);
  };
  const sortBy = (key: SortKey) => {
    setPinOurs(false);
    setSort((current) => ({ key, ascending: current.key === key && !pinOurs ? !current.ascending : false }));
  };

  const counts = {
    all: all.length,
    openvaults: ourListed.length,
    hyperliquid: hyperliquid.data?.length ?? 0,
    mine: mine?.size ?? 0,
  };

  return (
    <div className={styles.layout}>
      <aside className={styles.filters}>
        <div className={styles.filterRow}>
          <span className={styles.filterLabel}>{t('sourceLabel')}</span>
          <div
            className={styles.sources}
            role="radiogroup"
            aria-label={t('sourceLabel')}
          >
            {(['all', 'openvaults', 'hyperliquid', ...(mine?.size ? (['mine'] as const) : [])] as const).map(
              (value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={source === value}
                  className={clsx(styles.sourceItem, source === value && styles.sourceOn)}
                  onClick={() => {
                    setSource(value);
                    setShown(PAGE);
                  }}
                >
                  <span>{t(`source.${value}`)}</span>
                  <span className={styles.count}>{counts[value]}</span>
                </button>
              ),
            )}
          </div>
        </div>

        <div className={styles.filterRow}>
          <span className={styles.filterLabel}>{t('tagsLabel')}</span>
          <div
            className={styles.chips}
            role="group"
            aria-label={t('tagsLabel')}
          >
            {TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                aria-pressed={tags.includes(tag)}
                className={clsx(styles.chip, tags.includes(tag) && styles.chipOn)}
                onClick={() => toggleTag(tag)}
              >
                {t(`tag.${tag}`)}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={hideSmall}
              className={clsx(styles.chip, hideSmall && styles.chipOn)}
              title={t('hideSmallHint')}
              onClick={() => setHideSmall((value) => !value)}
            >
              {t('hideSmall')}
            </button>
          </div>
        </div>

        <div className={styles.filterRow}>
          <span className={styles.filterLabel}>{t('sortLabel')}</span>
          <div
            className={styles.chips}
            role="group"
            aria-label={t('sortLabel')}
          >
            {SORTS.map((key) => {
              const active = !pinOurs && sort.key === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  className={clsx(styles.chip, active && styles.chipOn)}
                  title={t(`sortHint.${key}`)}
                  onClick={() => {
                    setPinOurs(false);
                    setSort((current) => ({
                      key,
                      ascending: current.key === key && active ? !current.ascending : false,
                    }));
                  }}
                >
                  {t(`sortBy.${key}`)}
                  {active ? <span aria-hidden="true">{sort.ascending ? ' ↑' : ' ↓'}</span> : null}
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={!pinOurs && sort.key === 'custom'}
              aria-expanded={!pinOurs && sort.key === 'custom' && customOpen}
              aria-controls="vault-sort-weights"
              className={clsx(styles.chip, !pinOurs && sort.key === 'custom' && styles.chipOn)}
              title={t('sortHint.custom')}
              onClick={() => {
                if (!pinOurs && sort.key === 'custom') {
                  setCustomOpen((open) => !open);
                  return;
                }
                setPinOurs(false);
                setSort({ key: 'custom', ascending: false });
                setCustomOpen(true);
              }}
            >
              {t('sortBy.custom')}
              <span aria-hidden="true">{!pinOurs && sort.key === 'custom' && customOpen ? ' ▴' : ' ▾'}</span>
            </button>
            {!pinOurs || tags.length || query || source !== 'all' || !hideSmall ? (
              <button
                type="button"
                className={styles.reset}
                onClick={() => {
                  setPinOurs(true);
                  setSort({ key: 'tvl', ascending: false });
                  setTags([]);
                  setQuery('');
                  setSource('all');
                  setHideSmall(true);
                  setShown(PAGE);
                }}
              >
                {t('reset')}
              </button>
            ) : null}
          </div>
        </div>

        {detailSort ? (
          <p className={styles.sortNote}>
            {detailsPending ? t('detailsLoading') : t('detailsNote', { count: DETAILS_TOP })}
          </p>
        ) : null}

        {!pinOurs && sort.key === 'custom' && customOpen ? (
          <div
            id="vault-sort-weights"
            className={styles.weights}
          >
            <div className={styles.weightSliders}>
              {WEIGHTS.map((key) => (
                <Slider
                  key={key}
                  label={t(`weight.${key}`)}
                  value={weights[key]}
                  onChange={(value) => setWeight(key, value)}
                  min={0}
                  max={100}
                  step={5}
                  unit=""
                />
              ))}
            </div>
            <p className={styles.weightsHow}>{t('weightsHow')}</p>
          </div>
        ) : null}
      </aside>
      <div className={styles.wrap}>
        <div className={styles.searchRow}>
          <label className={styles.search}>
            <span
              className={styles.searchIcon}
              aria-hidden="true"
            >
              ⌕
            </span>
            <input
              type="search"
              placeholder={t('search')}
              aria-label={t('search')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(PAGE);
              }}
            />
            {query ? (
              <button
                type="button"
                className={styles.clear}
                aria-label={t('clearSearch')}
                onClick={() => setQuery('')}
              >
                ×
              </button>
            ) : null}
          </label>
          <Tabs
            label={t('viewLabel')}
            value={view}
            onChange={setView}
            options={[
              { value: 'cards', label: t('viewCards') },
              { value: 'table', label: t('viewTable') },
            ]}
          />
        </div>

        {!ready ? (
          <div
            className={styles.cards}
            aria-busy="true"
            aria-label={t('loading')}
          >
            {Array.from({ length: 8 }, (_, i) => (
              <div
                key={i}
                className={styles.skeleton}
              />
            ))}
          </div>
        ) : view === 'cards' ? (
          visible.length > 0 ? (
            // No key on the grid: a new sort or filter moves the same cards instead of rebuilding all of them (and their
            // animated art), which made switching jerky. Only cards that newly enter the list play the reveal.
            <div className={clsx(styles.cards, deferredPending && styles.updating)}>
              {deferredVisible.slice(0, shown).map((vault) => (
                <div
                  key={`${vault.source}-${vault.address}`}
                  className={styles.reveal}
                >
                  <VaultTile
                    vault={vault}
                    sortKey={pinOurs ? 'month' : sort.key}
                    now={now}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.empty}>
              <p>{ours.isLoading || hyperliquid.isLoading ? t('loading') : t('nothingMatches')}</p>
            </div>
          )
        ) : (
          <div className={styles.list}>
            <div
              className={styles.head}
              role="row"
            >
              {COLUMNS.map((column) =>
                column.key ? (
                  <button
                    key={column.label}
                    type="button"
                    className={clsx(styles.sort, !pinOurs && sort.key === column.key && styles.sorted)}
                    aria-sort={
                      !pinOurs && sort.key === column.key ? (sort.ascending ? 'ascending' : 'descending') : 'none'
                    }
                    onClick={() => sortBy(column.key as SortKey)}
                  >
                    {t(column.label)}
                    <span aria-hidden="true">
                      {!pinOurs && sort.key === column.key ? (sort.ascending ? '↑' : '↓') : ''}
                    </span>
                  </button>
                ) : (
                  <span
                    key={column.label}
                    className={column.label === 'lastMonth' ? styles.right : undefined}
                  >
                    {t(column.label)}
                  </span>
                ),
              )}
            </div>
            {deferredVisible.slice(0, shown).map((vault) => (
              <VaultRow
                key={`${vault.source}-${vault.address}`}
                vault={vault}
                now={now}
              />
            ))}
            {visible.length === 0 ? (
              <div className={styles.empty}>
                <p>{ours.isLoading || hyperliquid.isLoading ? t('loading') : t('nothingMatches')}</p>
                {!ours.isLoading && ourListed.length === 0 && source !== 'hyperliquid' ? (
                  <Link
                    href="/create"
                    className={buttonClass()}
                  >
                    {t('createFirst')}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        {visible.length > shown ? (
          <Button
            theme="secondary"
            onClick={() => setShown((value) => value + PAGE)}
          >
            {t('showMore', { count: Math.min(PAGE, visible.length - shown) })}
          </Button>
        ) : null}
        {hyperliquid.error ? <p className={styles.note}>{t('hyperliquidError')}</p> : null}
        {!ours.isDeployed ? <p className={styles.note}>{t('notDeployed')}</p> : null}
      </div>
    </div>
  );
};

export default VaultList;
