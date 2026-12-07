import { snapshotIsStale } from './freshness.ts';
const dayStamp = (date: string) => Date.parse(`${date}T12:00:00Z`);
const daysBetween = (date: string, reference: string) =>
  Math.round((dayStamp(date) - dayStamp(reference)) / 86_400_000);

export function matchesPeriod(day: string, period: string, reference: string): boolean {
  const offset = daysBetween(day, reference);
  const weekday = new Date(dayStamp(reference)).getUTCDay();
  const friday = weekday === 0 ? -2 : weekday === 6 ? -1 : (5 - weekday + 7) % 7;
  if (period === 'today') return offset === 0;
  if (period === 'weekend') return offset >= friday && offset <= friday + 2;
  if (period === 'week') return offset >= 0 && offset < 7;
  if (period === 'month') return offset >= 0 && offset < 30;
  return true;
}

export function mountProgramme(root: HTMLElement) {
  const form = root.querySelector<HTMLFormElement>('[data-filters]');
  if (!form) return () => {};
  const savedReference = root.dataset.referenceDate!;
  const dateInput = form.elements.namedItem('date') as HTMLInputElement;
  const chooseDate = root.querySelector<HTMLButtonElement>('[data-choose-date]')!;
  const dateControl = root.querySelector<HTMLElement>('[data-date-control]')!;
  const events = [...root.querySelectorAll<HTMLElement>('[data-event-day]')];
  const groups = [...root.querySelectorAll<HTMLElement>('[data-day-group]')];
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const update = () => {
    const now = new Date();
    const reference =
      root.dataset.liveClock === 'true'
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Berlin',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(now)
        : savedReference;
    const warning = root.querySelector<HTMLElement>('[data-stale-warning]');
    if (root.dataset.liveClock === 'true' && warning && root.dataset.generatedAt)
      warning.hidden = !snapshotIsStale(root.dataset.generatedAt, now.getTime());
    const data = new FormData(form);
    const period = String(data.get('period') || 'all');
    const genre = String(data.get('genre') || 'all');
    dateControl.hidden = !dateInput.value;
    chooseDate.hidden = Boolean(dateInput.value);
    let count = 0;
    let availableCount = 0;
    for (const event of events) {
      const day = event.dataset.eventDay!;
      const dateMatch = dateInput.value
        ? day === dateInput.value
        : matchesPeriod(day, period, reference);
      const tags: string[] = event.dataset.tags
        ? JSON.parse(event.dataset.tags)
        : [event.dataset.genre!];
      const expired =
        root.dataset.liveClock === 'true' &&
        ((event.dataset.expiresAt && Date.parse(event.dataset.expiresAt) < now.getTime()) ||
          (event.dataset.expiresOn && event.dataset.expiresOn < reference));
      if (!expired) availableCount++;
      event.hidden = Boolean(expired) || !(dateMatch && (genre === 'all' || tags.includes(genre)));
      if (!event.hidden) count++;
    }
    for (const group of groups)
      group.hidden = !group.querySelector('[data-event-day]:not([hidden])');
    root.querySelector('[data-result-count]')!.textContent =
      `${count} ${count === 1 ? 'event' : 'events'}`;
    (root.querySelector('[data-empty]') as HTMLElement).hidden = count !== 0;
    if (root.dataset.liveClock === 'true') {
      (root.querySelector('[data-filter-empty]') as HTMLElement).hidden = availableCount === 0;
      (root.querySelector('[data-genuine-empty]') as HTMLElement).hidden = availableCount !== 0;
    }
    (root.querySelector('[data-reset]') as HTMLElement).hidden =
      period === 'all' && genre === 'all' && !dateInput.value;
  };
  form.addEventListener('submit', (event) => event.preventDefault(), options);
  chooseDate.addEventListener(
    'click',
    () => {
      dateInput.value =
        root.dataset.liveClock === 'true'
          ? new Intl.DateTimeFormat('en-CA', {
              timeZone: 'Europe/Berlin',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(new Date())
          : savedReference;
      for (const radio of form.querySelectorAll<HTMLInputElement>('[name="period"]'))
        radio.checked = false;
      update();
      dateInput.focus();
    },
    options,
  );
  form.addEventListener(
    'change',
    (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name === 'period') dateInput.value = '';
      if (input.name === 'date' && dateInput.value)
        for (const radio of form.querySelectorAll<HTMLInputElement>('[name="period"]'))
          radio.checked = false;
      update();
    },
    options,
  );
  for (const button of root.querySelectorAll('[data-reset]'))
    button.addEventListener(
      'click',
      () => {
        form.reset();
        update();
      },
      options,
    );
  form.hidden = false;
  update();
  return () => controller.abort();
}
