import { snapshotIsStale } from './freshness.ts';
export function updateEmptyState(
  root: HTMLElement,
  count: number,
  upcoming: boolean,
  invalid: boolean,
) {
  const empty = root.querySelector<HTMLElement>('[data-empty]')!;
  empty.hidden = invalid || count > 0;
  root.querySelector<HTMLElement>('[data-filter-empty]')!.hidden = !upcoming;
  root.querySelector<HTMLElement>('[data-genuine-empty]')!.hidden = upcoming;
}

export function updatePublication(root: HTMLElement) {
  const warning = root.querySelector<HTMLElement>('[data-stale-warning]');
  if (warning && root.dataset.generatedAt)
    warning.hidden = !snapshotIsStale(root.dataset.generatedAt, Date.now());
  const future = root.querySelector<HTMLElement>('[data-future-warning]');
  if (future && root.dataset.generatedAt)
    future.hidden = Date.parse(root.dataset.generatedAt) <= Date.now();
}
