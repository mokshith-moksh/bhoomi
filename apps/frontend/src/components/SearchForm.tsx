import { createSearchSchema, DEFAULT_FILTERS, type CreateSearchInput } from '@bhoomojini/shared';
import { useEffect, useState, type FormEvent } from 'react';

type Values = Record<keyof CreateSearchInput, string>;
type Errors = Partial<Record<keyof CreateSearchInput, string>>;

const DEFAULTS: Values = {
  applicationNumber: '',
  districtCode: DEFAULT_FILTERS.districtCode,
  talukCode: DEFAULT_FILTERS.talukCode,
  fromDate: DEFAULT_FILTERS.fromDate,
  toDate: DEFAULT_FILTERS.toDate,
};

interface Props {
  busy: boolean;
  /** Values of the search being shown, so a restored search fills the form. */
  current?: CreateSearchInput | null;
  serverErrors?: Record<string, string>;
  onSubmit: (input: CreateSearchInput) => void;
}

const inputClass = (invalid: boolean) =>
  `mt-1 block w-full rounded-lg border bg-white px-3 py-2.5 text-base shadow-sm outline-none transition
   focus:ring-2 focus:ring-brand-600/30 disabled:bg-slate-100 disabled:text-slate-500
   ${invalid ? 'border-red-500 focus:border-red-500' : 'border-slate-300 focus:border-brand-600'}`;

export function SearchForm({ busy, current, serverErrors, onSubmit }: Props) {
  const [values, setValues] = useState<Values>(DEFAULTS);
  const [errors, setErrors] = useState<Errors>({});

  useEffect(() => {
    if (current) setValues({ ...current });
  }, [current]);

  useEffect(() => {
    if (serverErrors && Object.keys(serverErrors).length > 0) setErrors(serverErrors as Errors);
  }, [serverErrors]);

  const set = (field: keyof Values) => (event: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [field]: event.target.value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = createSearchSchema.safeParse(values);
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof Values | undefined;
        if (field && !next[field]) next[field] = issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    onSubmit(parsed.data);
  };

  const usingDefaults =
    values.districtCode === DEFAULTS.districtCode &&
    values.talukCode === DEFAULTS.talukCode &&
    values.fromDate === DEFAULTS.fromDate &&
    values.toDate === DEFAULTS.toDate;

  const field = (name: keyof Values, label: string, props: React.InputHTMLAttributes<HTMLInputElement>, hint?: string) => (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <input
        id={name}
        name={name}
        value={values[name]}
        onChange={set(name)}
        disabled={busy}
        aria-invalid={Boolean(errors[name])}
        aria-describedby={errors[name] ? `${name}-error` : hint ? `${name}-hint` : undefined}
        className={inputClass(Boolean(errors[name]))}
        {...props}
      />
      {errors[name] ? (
        <p id={`${name}-error`} role="alert" className="mt-1 text-sm text-red-700">
          {errors[name]}
        </p>
      ) : hint ? (
        <p id={`${name}-hint`} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {field(
        'applicationNumber',
        'Application number',
        {
          type: 'text',
          inputMode: 'numeric',
          autoComplete: 'off',
          spellCheck: false,
          maxLength: 30,
          placeholder: 'e.g. 23060226995752',
          autoFocus: true,
          className: `${inputClass(Boolean(errors.applicationNumber))} font-mono tracking-wide`,
        },
        'Enter the number exactly as printed, including any leading zeros.',
      )}

      <fieldset className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
        <legend className="px-1 text-sm font-semibold text-slate-700">Where and when to search</legend>
        <div className="grid grid-cols-2 gap-4">
          {field('districtCode', 'District code', { type: 'text', inputMode: 'numeric', maxLength: 3 },
            values.districtCode === DEFAULTS.districtCode ? DEFAULT_FILTERS.districtName : undefined)}
          {field('talukCode', 'Taluk code', { type: 'text', inputMode: 'numeric', maxLength: 3 },
            values.districtCode === DEFAULTS.districtCode && values.talukCode === DEFAULTS.talukCode
              ? DEFAULT_FILTERS.talukName
              : undefined)}
          {field('fromDate', 'From date', { type: 'date', max: values.toDate || undefined })}
          {field('toDate', 'To date', { type: 'date', min: values.fromDate || undefined })}
        </div>
        {!usingDefaults && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setValues((v) => ({ ...DEFAULTS, applicationNumber: v.applicationNumber }));
              setErrors({});
            }}
            className="mt-3 text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800 disabled:opacity-50"
          >
            Reset to Hassan / Arkalgud defaults
          </button>
        )}
      </fieldset>

      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-lg bg-brand-700 px-4 py-3 text-base font-semibold text-white shadow-sm transition
                   hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700
                   disabled:cursor-not-allowed disabled:bg-slate-400"
      >
        {busy ? 'Searching…' : 'Search'}
      </button>
    </form>
  );
}
