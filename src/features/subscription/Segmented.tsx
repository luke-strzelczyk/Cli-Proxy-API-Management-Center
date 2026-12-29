import styles from './Segmented.module.scss';

export interface SegmentedProps<T extends string | boolean> {
  /** Name the group with one of these. */
  labelledBy?: string;
  ariaLabel?: string;
  value: T;
  options: { value: T; label: string }[];
  disabled: boolean;
  onChange: (value: T) => void;
}

/** One choice out of a few, all visible. */
export function Segmented<T extends string | boolean>({
  labelledBy,
  ariaLabel,
  value,
  options,
  disabled,
  onChange,
}: SegmentedProps<T>) {
  return (
    <div
      className={styles.segmented}
      role="group"
      aria-labelledby={labelledBy}
      aria-label={ariaLabel}
    >
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          className={styles.segment}
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
