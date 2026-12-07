export interface FilterChipProps {
  name: 'period' | 'genre';
  value: string;
  label: string;
  defaultChecked?: boolean;
  disabled?: boolean;
}

/** Native radios retain keyboard navigation and form semantics. */
export function FilterChip({
  name,
  value,
  label,
  defaultChecked = false,
  disabled = false,
}: FilterChipProps) {
  return (
    <label className={`wg-choice${name === 'genre' ? ' wg-genre' : ''}`}>
      <input
        type="radio"
        name={name}
        value={value}
        defaultChecked={defaultChecked}
        disabled={disabled}
      />
      <span>{label}</span>
    </label>
  );
}
