import { TypedNumberInput, type TypedInputProps } from './TypedNumberInput.tsx';

interface QuantityInputProps extends TypedInputProps {
  /** null when nothing is typed. Empty is not zero. */
  value: number | null;
  onChange: (value: number | null) => void;
  /** The unit of the goods, or what is counted (روز), written after the label. */
  unit?: string;
  min?: number;
}

/** A whole number of goods, packs or days. Stock is kept in whole units, so «۲٫۵» is refused and never cut to 2. */
export function QuantityInput({ label, ariaLabel, unit, ...rest }: QuantityInputProps) {
  const suffix = unit ? ` (${unit})` : '';
  return (
    <TypedNumberInput
      {...rest}
      label={label === undefined ? undefined : <>{label}{suffix}</>}
      ariaLabel={ariaLabel && ariaLabel + suffix}
    />
  );
}
