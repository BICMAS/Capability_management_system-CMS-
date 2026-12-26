const regions = new Intl.DisplayNames(['en'], { type: 'region' });

/** The country's English name, for an ISO 3166 alpha-2 code like "NG" (null if it isn't one). */
export function countryName(code) {
  if (!/^[A-Z]{2}$/.test(code ?? '')) return null;
  const name = regions.of(code);
  return name && name !== code ? name : null;
}
