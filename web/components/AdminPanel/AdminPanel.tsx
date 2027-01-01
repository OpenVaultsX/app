'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useConfig, useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { FeeRouter } from '@/lib/contracts';
import { writeContract } from '@/lib/contracts/write';
import { useTx } from '@/lib/hooks/useTx';
import { sameAddress } from '@/lib/utils/address';
import Card from '@/ui/Card/Card';

import AccountsCard from './AccountsCard';
import FactoryCard from './FactoryCard';
import FixedCard from './FixedCard';
import OwnerBadge from './OwnerBadge';
import PlatformShares from './PlatformShares';
import ReferralTermsCard from './ReferralTermsCard';
import TreasuryCard from './TreasuryCard';
import TunablesCard from './TunablesCard';
import type { Send } from './admin';
import styles from './AdminPanel.module.scss';

/**
 * Every platform setting in one place, read live from the contracts. Anyone can open it to review; only the owner's
 * wallet can change anything. An existing vault's terms are not configurable by design; the live platform
 * parameters every vault reads have their own card, and the contracts' constants are listed as fixed.
 */
const AdminPanel: React.FC = () => {
  const t = useTranslations('Admin');
  const config = useConfig();
  const tx = useTx();
  const { address: user } = useAccount();
  const factory = deployment?.factory;
  const feeRouter = deployment?.feeRouter;

  const routerOwner = useReadContract({ address: feeRouter, abi: FeeRouter.owner, functionName: 'owner' });
  const isRouterOwner = sameAddress(user, routerOwner.data);

  // One tx for the whole panel: a single pending state and error line across all sections.
  const send: Send = (address, abi, functionName, args, value) =>
    address
      ? tx.run(() => writeContract(config, { address, abi, functionName, args, value, chainId: chain.id } as never), {
          title: t.has(`tx.${functionName}`) ? t(`tx.${functionName}`) : t('tx.generic'),
          note: t('tx.note'),
        })
      : null;

  if (!factory) return <p className={styles.note}>{t('notDeployed')}</p>;

  return (
    <div className={styles.admin}>
      <p className={styles.intro}>{t('intro')}</p>
      {tx.error ? <p className={styles.error}>{tx.error}</p> : null}

      <FactoryCard
        factory={factory}
        send={send}
        pending={tx.pending}
      />
      <TunablesCard
        factory={factory}
        send={send}
        pending={tx.pending}
      />
      <AccountsCard
        send={send}
        pending={tx.pending}
      />
      <ReferralTermsCard
        send={send}
        pending={tx.pending}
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
        pending={tx.pending}
      />
      <FixedCard />
    </div>
  );
};

export default AdminPanel;
