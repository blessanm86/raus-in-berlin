import type { APIRoute } from 'astro';
import { chunks } from '../../lib/saved-programme';

export function getStaticPaths() {
  return Array.from(chunks, ([chunk, json]) => ({ params: { chunk }, props: { json } }));
}

export const GET: APIRoute = ({ props }) =>
  new Response(props.json, { headers: { 'Content-Type': 'application/json' } });
