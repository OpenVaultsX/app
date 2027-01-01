// The static site's 404 page (GitHub Pages serves it for any path it has no file for) runs this first. An address page
// goes to the page prebuilt for every address, with the address as ?a= (components/RouteAddress); a path without the
// locale gets it. The base path comes from the script tag (scripts/build-pages.mjs).
(() => {
  const base = document.currentScript?.dataset.base ?? '';
  const path = location.pathname.slice(base.length);
  const address = /^\/(?:en\/)?(vault|hyperliquid)\/(0x[0-9a-fA-F]{40})(?:\/(trade|welcome|studio|created))?\/?$/.exec(
    path,
  );
  if (address) {
    const [, page, vault, tab] = address;
    const query = location.search.replace(/^\?/, '&');
    location.replace(`${base}/en/${page}/_/${tab ? `${tab}/` : ''}?a=${vault}${query}${location.hash}`);
  } else if (path !== '/' && !/^\/en(\/|$)/.test(path)) {
    location.replace(`${base}/en${path}${location.search}${location.hash}`);
  }
})();
