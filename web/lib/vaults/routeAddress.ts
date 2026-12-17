/**
 * Address segment of the pages prebuilt once for the static site (GitHub Pages): its 404 page sends
 * /vault/<address> to /vault/_/?a=<address>, and the page puts the address back in the path (RouteAddress).
 */
export const ADDRESS_PLACEHOLDER = '_';
