const berlin = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZoneName: 'longOffset',
});

export const weeklyWeekday = 3;
export const weeklyCron = `0 9 * * ${weeklyWeekday}`;

export function berlinWeekStart(now) {
  const parts = (date) =>
    Object.fromEntries(berlin.formatToParts(date).map(({ type, value }) => [type, value]));
  const { year, month, day } = parts(now);
  const start = new Date(Date.UTC(year, Number(month) - 1, day));
  const daysSinceStart = (start.getUTCDay() - weeklyWeekday + 7) % 7;
  start.setUTCDate(start.getUTCDate() - daysSinceStart);
  // Both Berlin DST transitions occur after local midnight. Probe on the
  // preceding UTC evening, which is on the midnight side of either change.
  const offset = parts(start.getTime() - 3_600_000).timeZoneName.slice(3);
  return new Date(`${start.toISOString().slice(0, 10)}T00:00:00${offset}`).toISOString();
}

export const vercelWeeklyTitle = 'Weekly collection (Vercel)';
export const manualFullTitle = 'Full collection (manual)';
const fullRuns = {
  schedule: ['Weekly collection (GitHub)'],
  workflow_dispatch: [vercelWeeklyTitle, manualFullTitle],
};
const waiting = ['queued', 'waiting', 'requested', 'pending'];

export function historicalWeeklyTrigger(run) {
  if (run.head_branch !== 'main') return null;
  if (run.event === 'workflow_dispatch' && run.display_title === vercelWeeklyTitle) return 'vercel';
  if (run.event === 'schedule' && run.display_title === fullRuns.schedule[0])
    return 'github-fallback';
  return null;
}

export async function githubActions(token, path, body) {
  const action = body ? 'dispatch' : 'lookup';
  let response;
  try {
    response = await fetch(
      `https://api.github.com/repos/blessanm86/raus-in-berlin/actions/${path}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (response.ok && !body) return await response.json();
  } catch {
    // Never log API response bodies, fetch errors, or request headers.
    throw Error(`weekly-collection-${action}-unavailable`);
  }
  if (!response.ok) throw Error(`weekly-collection-${action}-http-${response.status}`);
}

export async function findWeeklyCollection({ token, since, currentRunId, now = Date.now() }) {
  const query = new URLSearchParams({ branch: 'main', created: `>=${since}`, per_page: '100' });
  const { workflow_runs: runs, total_count: total } = await githubActions(
    token,
    `workflows/collector.yml/runs?${query}`,
  );
  if (!Array.isArray(runs) || runs.length > 100 || total !== runs.length)
    throw Error('weekly-collection-run-list-incomplete');
  for (const run of runs) {
    if (
      !Object.hasOwn(fullRuns, run.event) ||
      !fullRuns[run.event].includes(run.display_title) ||
      run.head_branch !== 'main' ||
      run.id === currentRunId ||
      !(Date.parse(run.created_at) >= Date.parse(since))
    )
      continue;
    if (!Number.isSafeInteger(run.id) || run.id < 1) throw Error('weekly-collection-invalid-run');
    // Vercel avoids dispatching over a pending full run. Under the serial
    // collector lock, only a pending first attempt cannot have started yet.
    if (waiting.includes(run.status)) {
      if (!currentRunId) return run.id;
      if (!(run.run_attempt > 1)) continue;
    } else if (run.status !== 'completed' && run.status !== 'in_progress')
      throw Error('weekly-collection-invalid-status');
    if (run.status === 'in_progress' && !currentRunId) return run.id;
    const { jobs, total_count: jobCount } = await githubActions(
      token,
      `runs/${run.id}/attempts/1/jobs?per_page=100`,
    );
    if (!Array.isArray(jobs) || jobs.length > 100 || jobCount !== jobs.length)
      throw Error('weekly-collection-job-list-incomplete');
    if (
      jobs.some(
        (job) =>
          job.name === 'collect' &&
          job.run_id === run.id &&
          (job.status === 'in_progress' ||
            (job.status === 'completed' && job.conclusion !== 'skipped')) &&
          Date.parse(job.started_at) >= Date.parse(since) &&
          Date.parse(job.started_at) <= now,
      )
    )
      return run.id;
  }
}
