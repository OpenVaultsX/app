/** A phone's or a tablet's browser. iPadOS calls itself a Mac; its touch screen gives it away. */
export const isMobileBrowser = ({ userAgent, maxTouchPoints }: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>) =>
  /Android|iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);

/**
 * The link that opens a page in the browser inside the MetaMask app, where the wallet announces itself (EIP-6963) as an
 * extension does on a computer. Without the app it leads to MetaMask's own page with the download. The form is from
 * MetaMask's docs ("Use deeplinks"): the page's address without its scheme, path and query kept.
 */
export const metaMaskAppLink = (pageUrl: string) =>
  `https://link.metamask.io/dapp/${pageUrl.replace(/^https?:\/\//, '')}`;
