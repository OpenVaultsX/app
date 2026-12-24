# Addresses

HyperEVM mainnet (chain 999), deployed on 24 December 2026. Each address opens its source, verified on Sourcify.

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0x0f222435F4e4AC23BeA0e8DCd24d6D41de59f732`](https://repo.sourcify.dev/999/0x0f222435F4e4AC23BeA0e8DCd24d6D41de59f732) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0x03d912524590d718FC08503af5DF2a1921045b2E`](https://repo.sourcify.dev/999/0x03d912524590d718FC08503af5DF2a1921045b2E) | the code every vault runs                        |
| OpenVaultQueue                | [`0xcbd9062600a20DA98FbeC08214A3fbb801E7C284`](https://repo.sourcify.dev/999/0xcbd9062600a20DA98FbeC08214A3fbb801E7C284) | deposits and withdrawals                         |
| OpenVaultOps                  | [`0x29c8B301741359414E982384668b374fA22E3BC5`](https://repo.sourcify.dev/999/0x29c8B301741359414E982384668b374fA22E3BC5) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0x42540a98e82B12d54a2C6eA26057443eE5fa6Fa5`](https://repo.sourcify.dev/999/0x42540a98e82B12d54a2C6eA26057443eE5fa6Fa5) | stop, distribution, recovery                     |
| FeeRouter                     | [`0x5c71270d858de1596fEE6aa4d3A1f824902c0139`](https://repo.sourcify.dev/999/0x5c71270d858de1596fEE6aa4d3A1f824902c0139) | platform treasury                                |
| VaultAccountFactory           | [`0xcbe6018bd0d8087a3DD9084834dE9CA3a736F91b`](https://repo.sourcify.dev/999/0xcbe6018bd0d8087a3DD9084834dE9CA3a736F91b) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0x721daB0708Bb4618ea19886a053e882523d5CadB`](https://repo.sourcify.dev/999/0x721daB0708Bb4618ea19886a053e882523d5CadB) | a depositor's own HyperCore account              |
| VaultProfiles                 | [`0xcDe30BcF5B73AF929A0A34a5f897aeC477852CfF`](https://repo.sourcify.dev/999/0xcDe30BcF5B73AF929A0A34a5f897aeC477852CfF) | leaders' public profiles                         |
| CoreOrders (library)          | [`0x5E2C074a819D83EBB493D7349db99eCe070FAeAa`](https://repo.sourcify.dev/999/0x5E2C074a819D83EBB493D7349db99eCe070FAeAa) | closes                                           |
| CoreValuation (library)       | [`0x83337D9989Bd6Ffa055b2B16BE5Cc424f2f41e53`](https://repo.sourcify.dev/999/0x83337D9989Bd6Ffa055b2B16BE5Cc424f2f41e53) | NAV                                              |
| CoreRecovery (library)        | [`0x041A1557A4eBCBE040c896aF56D97B413E9ED903`](https://repo.sourcify.dev/999/0x041A1557A4eBCBE040c896aF56D97B413E9ED903) | recovery                                         |

Every vault is a clone of the OpenVault implementation, created by VaultFactory; `VaultFactory.isVault(address)` says whether an address is one of them. A vault's Hyperliquid account has the same address as its contract.
