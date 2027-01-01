// What vault B's API keys do in the rehearsal (docs/MAINNET_RUN.md), and the big-block switch of the deployer. Its
// packages come from web/node_modules (run.py setup installs them).  KEY=0x<private key> node keys.mjs <command>
//
//   bigblocks on|off               signed by W1: its transactions go to big (30M gas) or small blocks
//   leverage 159 1                 cross leverage of a perp
//   order 159 buy 64.202 1.33      IOC order; add "ro" for reduce-only
//   mode unified                   account mode, back with "disabled"
//   send spot xyz 12               USDC between the account's own balances: "main" (main perp dex), spot, xyz
//   lend 10                        supplies USDC to HyperCore lending
//   steal 0x<W2> 1                 tries agentSendAsset to W2, withdraw3 and usdSend: all must fail and the vault must
//                                  not change. Only the first is signed for the vault; the other two are user-signed,
//                                  HyperCore reads them as the key's own account
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Node looks for packages next to this file only, so they are resolved from web/ by hand.
const web = createRequire(new URL('../../web/package.json', import.meta.url));
const load = (name) => import(pathToFileURL(web.resolve(name)).href);
const { ApiRequestError, ExchangeClient, HttpTransport } = await load('@nktkas/hyperliquid');
const { privateKeyToAccount } = await load('viem/accounts');

const USDC = 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054';
const dexName = (name) => (name === 'main' ? '' : name);

export async function run(exchange, vault, [command, ...args]) {
  switch (command) {
    case 'bigblocks':
      return exchange.evmUserModify({ usingBigBlocks: args[0] === 'on' });
    case 'leverage':
      return exchange.updateLeverage({ asset: Number(args[0]), isCross: true, leverage: Number(args[1]) });
    case 'order':
      return exchange.order({
        orders: [
          {
            a: Number(args[0]),
            b: args[1] === 'buy',
            p: args[2],
            s: args[3],
            r: args[4] === 'ro',
            t: { limit: { tif: 'Ioc' } },
          },
        ],
        grouping: 'na',
      });
    case 'mode':
      return exchange.agentSetAbstraction({ abstraction: { disabled: 'i', unified: 'u' }[args[0]] });
    case 'send':
      return exchange.agentSendAsset({
        destination: vault,
        sourceDex: dexName(args[0]),
        destinationDex: dexName(args[1]),
        token: USDC,
        amount: args[2],
      });
    case 'lend':
      return exchange.borrowLend({ operation: 'supply', token: 0, amount: args[0] });
    case 'steal': {
      const [destination, amount] = args;
      const toOther = { destination, sourceDex: '', destinationDex: '', token: USDC, amount };
      const tries = [
        () => exchange.agentSendAsset(toOther),
        () => exchange.withdraw3({ destination, amount }),
        () => exchange.usdSend({ destination, amount }),
      ];
      const answers = [];
      for (const attempt of tries)
        answers.push(
          await attempt().then(
            () => 'ACCEPTED',
            (e) => `refused: ${e.message}`,
          ),
        );
      if (answers.includes('ACCEPTED')) throw new Error(answers.join('; '));
      return answers;
    }
    default:
      throw new Error(`unknown command ${command}`);
  }
}

// Exit 0: HyperCore took it; 1: HyperCore answered with a refusal; 2: no answer (network, rate limit, a bug), which
// says nothing about the key. The endpoint comes from the rehearsal's settings, never a default.
if (process.argv[1]?.endsWith('keys.mjs')) {
  const { EXCHANGE, CHAIN_ID, KEY, VAULT } = process.env;
  if (!EXCHANGE || !CHAIN_ID) {
    console.error('EXCHANGE and CHAIN_ID must be set');
    process.exit(2);
  }
  const transport = new HttpTransport({ apiUrl: EXCHANGE, isTestnet: CHAIN_ID !== '999' });
  const exchange = new ExchangeClient({ transport, wallet: privateKeyToAccount(KEY) });
  run(exchange, VAULT, process.argv.slice(2)).then(
    (answer) => console.log(JSON.stringify(answer)),
    (e) => {
      const refused = e instanceof ApiRequestError;
      console.error(`${refused ? 'refused' : 'no answer'}: ${e.message}`);
      process.exit(refused ? 1 : 2);
    },
  );
}
