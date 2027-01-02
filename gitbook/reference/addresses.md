# Addresses

HyperEVM mainnet (chain 999), deployed on 2 January 2027 from `main` (block 55539857). Each address opens its source, verified on Sourcify.

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0xcCf7Cd82b8A47ed9ECB70Ad44B282B1985D8d502`](https://repo.sourcify.dev/999/0xcCf7Cd82b8A47ed9ECB70Ad44B282B1985D8d502) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0xD3FbE60AabC43A874b5d3Fc8fE1b63C395c27AFC`](https://repo.sourcify.dev/999/0xD3FbE60AabC43A874b5d3Fc8fE1b63C395c27AFC) | the code every vault runs                        |
| OpenVaultQueue                | [`0xcaC3a1802bE8d469a26164322b24BA26418EA748`](https://repo.sourcify.dev/999/0xcaC3a1802bE8d469a26164322b24BA26418EA748) | deposits and withdrawals                         |
| OpenVaultHolders              | [`0x22a1b2c2B3758A9a4068C894e85cFD4e98134d36`](https://repo.sourcify.dev/999/0x22a1b2c2B3758A9a4068C894e85cFD4e98134d36) | holders, fees, referral shares                   |
| OpenVaultOps                  | [`0x437B190F3a900695b64F3D2B90e6F5158b0B5cFc`](https://repo.sourcify.dev/999/0x437B190F3a900695b64F3D2B90e6F5158b0B5cFc) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0x474a945C307E9B27Fcf5B67fC7AF072c842b15A0`](https://repo.sourcify.dev/999/0x474a945C307E9B27Fcf5B67fC7AF072c842b15A0) | stop, distribution, recovery                     |
| FeeRouter                     | [`0x538e520f4f4c73309c2940c097f98335736dc607`](https://repo.sourcify.dev/999/0x538e520f4f4c73309c2940c097f98335736dc607) | platform treasury                                |
| ReferralRouter                | [`0xee17b3C005d02c1D0257BE80794BCed68f93e163`](https://repo.sourcify.dev/999/0xee17b3C005d02c1D0257BE80794BCed68f93e163) | referral codes and bindings                      |
| VaultProfileRegistry          | [`0xc52A9273ADb81051019d9416647D665bf284c0b1`](https://repo.sourcify.dev/999/0xc52A9273ADb81051019d9416647D665bf284c0b1) | leaders' public profiles                         |
| VaultAccountFactory           | [`0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284`](https://repo.sourcify.dev/999/0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B`](https://repo.sourcify.dev/999/0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B) | a depositor's own HyperCore account              |
| CoreOrders (library)          | [`0x953D631B1B237c471dcBc974aE51A8AA342793e9`](https://repo.sourcify.dev/999/0x953D631B1B237c471dcBc974aE51A8AA342793e9) | closes                                           |
| CoreValuation (library)       | [`0xA75E1B2f4dff98a6ec81353B86BE9eC266f10e3A`](https://repo.sourcify.dev/999/0xA75E1B2f4dff98a6ec81353B86BE9eC266f10e3A) | NAV                                              |
| CoreRecovery (library)        | [`0x25efD2C0a799F4cEdfc4c38778f7D4876A99E1bd`](https://repo.sourcify.dev/999/0x25efD2C0a799F4cEdfc4c38778f7D4876A99E1bd) | recovery                                         |
| VaultMath (library)           | [`0xa650Bf4998176609a815689dcf31d0B6d1Ab903E`](https://repo.sourcify.dev/999/0xa650Bf4998176609a815689dcf31d0B6d1Ab903E) | the vault's formulas                             |

Every vault is a clone of the OpenVault implementation, created by VaultFactory; `VaultFactory.isVault(address)` says whether an address is one of them. A vault's Hyperliquid account has the same address as its contract. Vaults of the three earlier factories stay listed on the site and keep their own code.
