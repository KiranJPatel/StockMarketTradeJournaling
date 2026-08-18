import { InputHTMLAttributes, forwardRef } from "react";
import clsx from "clsx";

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
}

export const Field = forwardRef<HTMLInputElement, FieldProps>(
  ({ label, error, className, id, ...props }, ref) => {
    const fieldId = id ?? label.toLowerCase().replace(/\s+/g, "-");
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fieldId} className="text-xs font-medium uppercase tracking-wider text-ink-soft">
          {label}
        </label>
        <input
          ref={ref}
          id={fieldId}
          className={clsx(
            "rounded-[4px] border border-rule bg-paper-raised px-3 py-2 text-sm text-ink",
            "placeholder:text-ink-soft/60",
            error && "border-loss",
            className,
          )}
          aria-invalid={!!error}
          aria-describedby={error ? `${fieldId}-error` : undefined}
          {...props}
        />
        {error && (
          <span id={`${fieldId}-error`} className="text-xs text-loss">
            {error}
          </span>
        )}
      </div>
    );
  },
);
Field.displayName = "Field";
