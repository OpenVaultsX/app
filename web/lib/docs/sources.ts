import fs from 'node:fs';
import path from 'node:path';

/** Where a contract, function, struct field or test is declared in ../contracts. */
export type SourceRef = { file: string; line: number; sig: string };

/**
 * Every such name, bare or qualified ("VaultAccount.withdraw"), as scripts/contracts/sources.mjs indexed the Solidity
 * sources. Read on the server: the index is large and never goes to the browser.
 */
export const SOURCES: Record<string, SourceRef> = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'lib/contracts/generated/sources.json'), 'utf8'),
);
