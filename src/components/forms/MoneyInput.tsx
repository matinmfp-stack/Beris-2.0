import { TypedNumberInput, type TypedInputProps } from './TypedNumberInput.tsx';

interface MoneyInputProps extends TypedInputProps {
  /** The stored amount in rial; null when nothing is typed. Empty is not zero. */
  valueRial: number | null;
  onChange: (rial: number | null) => void;
}

/** The one way money is typed: in toman, kept in rial. The label always carries the unit. */
export function MoneyInput({ valueRial, onChange, label, ariaLabel, ...rest }: MoneyInputProps) {
  return (
    <TypedNumberInput
      {...rest}
      label={label === undefined ? undefined : <>{label} (تومان)</>}
      ariaLabel={ariaLabel && `${ariaLabel} (تومان)`}
      decimals={1}
      value={valueRial === null ? null : valueRial / 10}
      onChange={(toman) => onChange(toman === null ? null : Math.round(toman * 10))}
    />
  );
}
