// Adapted from John Polacek's MIT date-range-picker-for-shadcn composition.
// See UPSTREAM-LICENSE.md and docs in design/calendar-prototype/README.md.
import { useEffect, useState, type Ref } from 'react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverTitle,
  PopoverDescription,
  PopoverClose,
} from '../ui/popover';
import { DayPicker, TZDate, type DateRange as PickerRange } from '@daypicker/react';
import {
  berlinToday,
  compactRange,
  rangeBounds,
  rangeError,
  readableDay,
  shortcutRange,
  validDay,
  type DateRange,
  type DateShortcut,
} from '../../lib/date-range';
import '../ui/overlays.css';
import './calendar-date-filter.css';

export interface DateFilterValue {
  range: DateRange;
  label?: string;
}
const presets: [DateShortcut, string][] = [
  ['today', 'Today'],
  ['tomorrow', 'Tomorrow'],
  ['weekend', 'This weekend'],
  ['week', 'Next 7 days'],
  ['month', 'Next 30 days'],
];
const weekdayLabel = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  weekday: 'long',
});
const pickerDate = (day: string) => {
  const [year, month, date] = day.split('-').map(Number);
  return new TZDate(year!, month! - 1, date!, 12, 0, 0, 'Europe/Berlin');
};
function Cross() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}
/** Storybook proposal: controlled applied value, independent popup drafts. */
export function CalendarDateFilter({
  value,
  onChange,
  today,
  maximum,
  portalContainer,
  appliedTagTrigger,
}: {
  value: DateFilterValue | undefined;
  onChange: (value: DateFilterValue | undefined) => void;
  today?: string;
  maximum?: string;
  portalContainer?: HTMLElement | null | undefined;
  appliedTagTrigger?: Ref<HTMLButtonElement>;
}) {
  const current = today ?? berlinToday();
  const bounds = rangeBounds(current, maximum ?? '9999-12-31');
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [short, setShort] = useState(false);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState<DateRange>({ from: '', to: '' });
  const [draftLabel, setDraftLabel] = useState<string>();
  const [error, setError] = useState('');
  const [month, setMonth] = useState<Date>(() => pickerDate(value?.range.from ?? current));
  useEffect(() => {
    const wideScreen = matchMedia('(min-width: 850px)');
    const shortScreen = matchMedia('(max-height: 30rem)');
    const update = () => {
      setWide(wideScreen.matches);
      setShort(shortScreen.matches);
    };
    update();
    wideScreen.addEventListener('change', update);
    shortScreen.addEventListener('change', update);
    return () => {
      wideScreen.removeEventListener('change', update);
      shortScreen.removeEventListener('change', update);
    };
  }, []);
  const changeOpen = (next: boolean) => {
    if (next) {
      setDraft(value?.range ?? { from: '', to: '' });
      setDraftLabel(value?.label);
      setError('');
      setMonth(pickerDate(value?.range.from ?? current));
    }
    setOpen(next);
  };
  const commit = () => {
    const problem = rangeError(draft, current, maximum ?? '9999-12-31');
    if (problem) {
      setError(problem);
      return;
    }
    onChange({ range: draft, ...(draftLabel ? { label: draftLabel } : {}) });
    setOpen(false);
  };
  const selected: PickerRange | undefined = validDay(draft.from)
    ? { from: pickerDate(draft.from), ...(validDay(draft.to) ? { to: pickerDate(draft.to) } : {}) }
    : undefined;
  const Root = Popover;
  const Trigger = PopoverTrigger;
  const Title = PopoverTitle;
  const Description = PopoverDescription;
  const Close = PopoverClose;
  const panel = (
    <>
      <header className="cd-heading">
        <Title className="cd-title">Choose dates</Title>
        <Close className="cd-close" aria-label="Cancel date changes">
          <Cross />
        </Close>
      </header>
      <Description className="cd-selection" aria-live="polite">
        {!validDay(draft.from)
          ? 'Pick a day or date range'
          : validDay(draft.to)
            ? compactRange(draft, current)
            : readableDay(draft.from)}
      </Description>
      <div className="cd-picker-body">
        <div className="cd-calendar-area">
          <DayPicker
            mode="range"
            required
            captionLayout={maximum ? 'dropdown' : 'label'}
            timeZone="Europe/Berlin"
            today={pickerDate(current)}
            month={month}
            onMonthChange={setMonth}
            numberOfMonths={wide ? 2 : 1}
            weekStartsOn={1}
            fixedWeeks
            showOutsideDays={false}
            startMonth={pickerDate(bounds.min)}
            endMonth={pickerDate(bounds.max)}
            disabled={[{ before: pickerDate(bounds.min) }, { after: pickerDate(bounds.max) }]}
            selected={selected}
            onSelect={(range) => {
              setDraft({
                from: range?.from ? berlinToday(range.from) : '',
                to: range?.to ? berlinToday(range.to) : '',
              });
              setDraftLabel(undefined);
              setError('');
            }}
            navLayout="around"
            labels={{
              labelNext: () => 'Next month',
              labelPrevious: () => 'Previous month',
              labelDayButton: (day, modifiers) =>
                `${readableDay(berlinToday(day))}, ${weekdayLabel.format(day)}${modifiers.today ? ', today' : ''}${modifiers.range_start && modifiers.range_end ? ', selected day' : modifiers.range_start ? ', range start' : modifiers.range_end ? ', range end' : modifiers.selected ? ', selected' : ''}`,
            }}
          />
        </div>
        <section className="cd-presets" aria-label="Date presets">
          {presets.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="cd-shortcut"
              aria-pressed={draftLabel === label}
              onClick={() => {
                const range = shortcutRange(key, current);
                setDraft(range);
                setDraftLabel(label);
                setMonth(pickerDate(range.from));
                setError('');
              }}
            >
              {label}
            </button>
          ))}
        </section>
      </div>
      {error && (
        <p role="alert" className="cd-error">
          {error}
        </p>
      )}
      <footer className="cd-actions">
        <Close className="cd-cancel">Cancel</Close>
        <button
          type="button"
          className="cd-apply"
          disabled={!validDay(draft.from) || !validDay(draft.to)}
          onClick={commit}
        >
          Apply dates
        </button>
      </footer>
    </>
  );
  return (
    <div className={value && !appliedTagTrigger ? 'cd-pill' : 'cd-entry'}>
      <Root open={open} onOpenChange={changeOpen}>
        <Trigger
          className={appliedTagTrigger ? 'fp-trigger cd-trigger' : 'cd-trigger'}
          ref={appliedTagTrigger}
        >
          {appliedTagTrigger ? (
            <>
              <span className="fp-trigger-label">Choose dates</span>
              <span className="fp-count">{value ? 1 : ''}</span>
            </>
          ) : value ? (
            (value.label ?? compactRange(value.range, current))
          ) : (
            'Choose dates'
          )}
        </Trigger>
        <PopoverContent
          container={portalContainer ?? host}
          className="cd-popup"
          positionerProps={{
            collisionAvoidance: { side: short ? 'shift' : 'flip', align: 'shift' },
          }}
        >
          {panel}
        </PopoverContent>
      </Root>
      {value && !appliedTagTrigger && (
        <button
          type="button"
          className="cd-clear"
          aria-label="Clear date filter"
          onClick={(event) => {
            onChange(undefined);
            event.currentTarget.parentElement
              ?.querySelector<HTMLButtonElement>('.cd-trigger')
              ?.focus();
          }}
        >
          <Cross />
        </button>
      )}
      <div ref={setHost} />
    </div>
  );
}
