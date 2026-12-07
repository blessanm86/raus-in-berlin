import {
  berlinWeekStart,
  findWeeklyCollection,
  githubActions,
} from '../scripts/collection/weekly-collection.mjs';

export default async function weeklyCollection(request, response) {
  // The private schedule/v1beta trigger controls access. Reject other delivery
  // shapes and old catch-up slots rather than dispatching for a different week.
  const slot = Date.parse(request.headers['ce-vssscheduledat']);
  if (
    request.method !== 'POST' ||
    request.headers['ce-type'] !== 'com.vercel.schedule.v1beta' ||
    request.headers['ce-source'] !== '/schedule/default/weekly-collection' ||
    !Number.isFinite(slot)
  ) {
    response.statusCode = 400;
    return response.end();
  }
  const since = berlinWeekStart(Date.now());
  const token = process.env.GITHUB_COLLECTION_DISPATCH_TOKEN?.trim();
  if (!token)
    console.info('weekly-collection-skipped: GITHUB_COLLECTION_DISPATCH_TOKEN is missing');
  else if (berlinWeekStart(slot) !== since) console.info('weekly-collection-skipped: stale slot');
  else {
    try {
      const existing = await findWeeklyCollection({ token, since });
      if (existing) console.info(`weekly-collection-skipped: existing run ${existing}`);
      else {
        await githubActions(token, 'workflows/collector.yml/dispatches', {
          ref: 'main',
          inputs: { mode: 'collect-and-publish', vercel_weekly: 'true' },
        });
        console.info('weekly-collection-dispatched');
      }
    } catch (error) {
      console.error(error.message);
      response.statusCode = 502;
      return response.end();
    }
  }
  response.statusCode = 204;
  response.end();
}
