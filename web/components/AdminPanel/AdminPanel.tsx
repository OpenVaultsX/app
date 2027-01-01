'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Card from '@/ui/Card/Card';

import AccountsCard from './AccountsCard';
import FactoryCard from './FactoryCard';
import FixedCard from './FixedCard';
import OwnerBadge from './OwnerBadge';
import PlatformShares from './PlatformShares';
import ReferralTermsCard from './ReferralTermsCard';
import TreasuryCard from './TreasuryCard';
import TunablesCard from './TunablesCard';
import styles from './AdminPanel.module.scss';
import { useAdminPanel } from './useAdminPanel';

/**
 * Every platform setting in one place, read live from the contracts. Anyone can open it to review; only the owner's
 * wallet can change anything. An existing vault's terms are not configurable by design; the live platform
 * parameters every vault reads have their own card, and the contracts' constants are listed as fixed.
 */
const AdminPanel: React.FC = () => {
  const t = useTranslations('Admin');
  const vm = useAdminPanel();
  const { factory, send, pending, isRouterOwner } = vm;

  if (!factory) return <p className={styles.note}>{t('notDeployed')}</p>;

  return (
    <div className={styles.admin}>
      <p className={styles.intro}>{t('intro')}</p>
      {vm.error ? <p className={styles.error}>{vm.error}</p> : null}

      <FactoryCard
        factory={factory}
        send={send}
        pending={pending}
      />
      <TunablesCard
        factory={factory}
        send={send}
        pending={pending}
      />
      <AccountsCard
        send={send}
        pending={pending}
      />
      <ReferralTermsCard
        send={send}
        pending={pending}
      />
      <Card
        title={t('sharesTitle')}
        actions={<OwnerBadge isOwner={isRouterOwner} />}
      >
        <PlatformShares isOwner={isRouterOwner} />
      </Card>
      <TreasuryCard
        isOwner={isRouterOwner}
        send={send}
        pending={pending}
      />
      <FixedCard />
    </div>
  );
};

export default AdminPanel;
