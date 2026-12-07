import type { APIRoute } from 'astro';
import { robotsText, productionIndexing } from '../lib/site-policy';
export const GET: APIRoute = () =>
  new Response(robotsText(productionIndexing(import.meta.env.WEB_DEPLOY_TARGET)), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
