# Addresses

HyperEVM mainnet (chain 999), deployed on 31 December 2026 from `main` (block 55384611). Each address opens its source, verified on Sourcify.

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0x42504c975C205Ce1846a9f86F684e1C6A7dbAdaD`](https://repo.sourcify.dev/999/0x42504c975C205Ce1846a9f86F684e1C6A7dbAdaD) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0x45eDE8b33b635Bf12862AcCBF0fcb1d08AF54554`](https://repo.sourcify.dev/999/0x45eDE8b33b635Bf12862AcCBF0fcb1d08AF54554) | the code every vault runs                        |
| OpenVaultQueue                | [`0x977C98B04De6daB98ae005ebe2790E0603aBe777`](https://repo.sourcify.dev/999/0x977C98B04De6daB98ae005ebe2790E0603aBe777) | deposits and withdrawals                         |
| OpenVaultHolders              | [`0x024b4B21dDC4BDC987F934F2f6499b8855ba56bf`](https://repo.sourcify.dev/999/0x024b4B21dDC4BDC987F934F2f6499b8855ba56bf) | holders, fees, referral shares                   |
| OpenVaultOps                  | [`0x4FdD97A31c6b8a3c78ff59a5C18D98BdB9dFa92F`](https://repo.sourcify.dev/999/0x4FdD97A31c6b8a3c78ff59a5C18D98BdB9dFa92F) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0x38d1631B30cB202b8432866D7d376b587c4dbEB7`](https://repo.sourcify.dev/999/0x38d1631B30cB202b8432866D7d376b587c4dbEB7) | stop, distribution, recovery                     |
| FeeRouter                     | [`0x538e520f4f4c73309c2940c097f98335736dc607`](https://repo.sourcify.dev/999/0x538e520f4f4c73309c2940c097f98335736dc607) | platform treasury                                |
| ReferralRouter                | [`0xee17b3C005d02c1D0257BE80794BCed68f93e163`](https://repo.sourcify.dev/999/0xee17b3C005d02c1D0257BE80794BCed68f93e163) | referral codes and bindings                      |
| VaultProfileRegistry          | [`0xc52A9273ADb81051019d9416647D665bf284c0b1`](https://repo.sourcify.dev/999/0xc52A9273ADb81051019d9416647D665bf284c0b1) | leaders' public profiles                         |
| VaultAccountFactory           | [`0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284`](https://repo.sourcify.dev/999/0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B`](https://repo.sourcify.dev/999/0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B) | a depositor's own HyperCore account              |
| CoreOrders (library)          | [`0x6f9D30b0d518f3044cd299b5b9dE8C8905d5F528`](https://repo.sourcify.dev/999/0x6f9D30b0d518f3044cd299b5b9dE8C8905d5F528) | closes                                           |
| CoreValuation (library)       | [`0xFB83B0C31b7d14aB86cDDcAd18852b2Ed26BEB61`](https://repo.sourcify.dev/999/0xFB83B0C31b7d14aB86cDDcAd18852b2Ed26BEB61) | NAV                                              |
| CoreRecovery (library)        | [`0xB6A8D0C8e908A52E965a8b511100F01960C3056d`](https://repo.sourcify.dev/999/0xB6A8D0C8e908A52E965a8b511100F01960C3056d) | recovery                                         |
| VaultMath (library)           | [`0x8081Ae1aC3907A4d75aee726839184006a14b543`](https://repo.sourcify.dev/999/0x8081Ae1aC3907A4d75aee726839184006a14b543) | the vault's formulas                             |

Every vault is a clone of the OpenVault implementation, created by VaultFactory; `VaultFactory.isVault(address)` says whether an address is one of them. A vault's Hyperliquid account has the same address as its contract. Vaults of the two earlier factories (24 and 26 December 2026) stay listed on the site and keep their own code.
