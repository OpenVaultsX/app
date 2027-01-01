# Addresses

HyperEVM mainnet (chain 999), deployed on 1 January 2027 from `main` (block 55469606). Each address opens its source, verified on Sourcify.

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0x5bfB93D7A365C3C69817bDD17BE488df439F1Dc5`](https://repo.sourcify.dev/999/0x5bfB93D7A365C3C69817bDD17BE488df439F1Dc5) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0x9d0d5C938bFbE874a0e66fEa5b6BA1ae3f98AE0f`](https://repo.sourcify.dev/999/0x9d0d5C938bFbE874a0e66fEa5b6BA1ae3f98AE0f) | the code every vault runs                        |
| OpenVaultQueue                | [`0x6500437c9AECe800fFcB7c3Bd18EeB354AcB0455`](https://repo.sourcify.dev/999/0x6500437c9AECe800fFcB7c3Bd18EeB354AcB0455) | deposits and withdrawals                         |
| OpenVaultHolders              | [`0x10EbEFcd37aEa046f272487B1350178d064762AE`](https://repo.sourcify.dev/999/0x10EbEFcd37aEa046f272487B1350178d064762AE) | holders, fees, referral shares                   |
| OpenVaultOps                  | [`0x48d8A44B2eE3323d4a1e4885cCfE1B06F81f94e8`](https://repo.sourcify.dev/999/0x48d8A44B2eE3323d4a1e4885cCfE1B06F81f94e8) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0xe8F5Da405A268d985139e2Ab564Fb20Bb927DfC2`](https://repo.sourcify.dev/999/0xe8F5Da405A268d985139e2Ab564Fb20Bb927DfC2) | stop, distribution, recovery                     |
| FeeRouter                     | [`0x538e520f4f4c73309c2940c097f98335736dc607`](https://repo.sourcify.dev/999/0x538e520f4f4c73309c2940c097f98335736dc607) | platform treasury                                |
| ReferralRouter                | [`0xee17b3C005d02c1D0257BE80794BCed68f93e163`](https://repo.sourcify.dev/999/0xee17b3C005d02c1D0257BE80794BCed68f93e163) | referral codes and bindings                      |
| VaultProfileRegistry          | [`0xc52A9273ADb81051019d9416647D665bf284c0b1`](https://repo.sourcify.dev/999/0xc52A9273ADb81051019d9416647D665bf284c0b1) | leaders' public profiles                         |
| VaultAccountFactory           | [`0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284`](https://repo.sourcify.dev/999/0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B`](https://repo.sourcify.dev/999/0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B) | a depositor's own HyperCore account              |
| CoreOrders (library)          | [`0x9DaD2C3a46573FF78E7143c770D09FeaF82765db`](https://repo.sourcify.dev/999/0x9DaD2C3a46573FF78E7143c770D09FeaF82765db) | closes                                           |
| CoreValuation (library)       | [`0x02B2F36e6C12DA627A9c591b3ad6e1d5dc300001`](https://repo.sourcify.dev/999/0x02B2F36e6C12DA627A9c591b3ad6e1d5dc300001) | NAV                                              |
| CoreRecovery (library)        | [`0xe128c64620f8d90a1977DE55743501f97BBD0376`](https://repo.sourcify.dev/999/0xe128c64620f8d90a1977DE55743501f97BBD0376) | recovery                                         |
| VaultMath (library)           | [`0x40371522D1DC3c97efb40573419d28A88cDfEcfB`](https://repo.sourcify.dev/999/0x40371522D1DC3c97efb40573419d28A88cDfEcfB) | the vault's formulas                             |

Every vault is a clone of the OpenVault implementation, created by VaultFactory; `VaultFactory.isVault(address)` says whether an address is one of them. A vault's Hyperliquid account has the same address as its contract. Vaults of the three earlier factories stay listed on the site and keep their own code.
