/** Only an explicit production build can opt the real homepage into indexing. */
export const SITE_ORIGIN = 'https://rausinberlin.de';
export function productionIndexing(target: string | undefined): boolean {
  if (target !== undefined && target !== '' && target !== 'preview' && target !== 'production') {
    throw new Error(`Unknown WEB_DEPLOY_TARGET: ${target}`);
  }
  return target === 'production';
}
export function robotsText(indexable: boolean): string {
  // Crawlers must be able to read HTML/header noindex; robots.txt is not canonicalisation.
  return `User-agent: *\nAllow: /\n${indexable ? `\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n` : ''}`;
}
export function sitemapXml(indexable: boolean): string {
  // Filters share static HTML and canonicalise to root. No invented event leaf URLs/lastmod.
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${indexable ? `<url><loc>${SITE_ORIGIN}/</loc></url>` : ''}</urlset>\n`;
}
