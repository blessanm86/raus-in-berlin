import { FilterChip } from './FilterChip';

export const programmeGenres = [
  'Electronic',
  'Indie',
  'Jazz',
  'Comedy',
  'Experimental',
  'Disco',
  'Soul',
];
const periods = [
  ['all', 'All dates'],
  ['today', 'Today'],
  ['weekend', 'Weekend'],
  ['week', 'Next 7 days'],
  ['month', 'Next 30 days'],
];

export function EventFilters({
  enhanced = false,
  options,
}: {
  enhanced?: boolean;
  options?: { value: string; label: string }[];
}) {
  const choices = options
    ? [{ value: 'all', label: 'All types & genres' }, ...options]
    : ['All genres', ...programmeGenres].map((label, index) => ({
        value: index === 0 ? 'all' : label,
        label,
      }));
  return (
    <form className="wg-filters" data-filters hidden={!enhanced}>
      <fieldset>
        <legend>When</legend>
        <div className="wg-control-row">
          <div className="wg-periods">
            {periods.map(([value, label]) => (
              <FilterChip
                key={value}
                name="period"
                value={value!}
                label={label!}
                defaultChecked={value === 'all'}
              />
            ))}
          </div>
          <div className="wg-date-control">
            <button type="button" className="wg-choose-date" data-choose-date>
              Choose date
            </button>
            <label className="wg-date" data-date-control hidden>
              Specific date
              <input type="date" name="date" aria-label="Specific date" />
            </label>
          </div>
        </div>
      </fieldset>
      <fieldset className="wg-genres">
        <legend>What</legend>
        <div className="wg-control-row">
          {choices.map(({ value, label }) => (
            <FilterChip
              key={value}
              name="genre"
              value={value}
              label={label}
              defaultChecked={value === 'all'}
            />
          ))}
        </div>
      </fieldset>
    </form>
  );
}
