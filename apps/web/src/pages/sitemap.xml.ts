import type { APIRoute } from 'astro';
import { sitemapXml, productionIndexing } from '../lib/site-policy';
export const GET: APIRoute = () =>
  new Response(sitemapXml(productionIndexing(import.meta.env.WEB_DEPLOY_TARGET)), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
