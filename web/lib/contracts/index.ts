import { erc20Abi } from 'viem';

export {
  feeRouterAbi,
  openVaultAbi,
  localCoreAbi,
  referralRouterAbi,
  vaultFactoryAbi,
  vaultAccountAbi,
  vaultAccountFactoryAbi,
  vaultProfileRegistryAbi,
  vaultProfilesAbi,
} from './generated/abis';
// One ABI entry per name (OpenVault.deposit, VaultFactory.VaultCreated…): what a typed call should take.
export * from './generated/fragments';
export { deployments, type Deployment } from './generated/deployments';
export { erc20Abi };
