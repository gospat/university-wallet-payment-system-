import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, XCircle, UserCircle2 } from 'lucide-react';
import { Badge, Field, Input, Spinner } from '../../components/ui';
import feeApi, { type MatricStudentResp } from '../../services/adminFees';

export type MatricResolveState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'resolved'; student: MatricStudentResp }
  | { status: 'error'; message: string };

interface MatricStudentInputProps {
  value: string;
  onChange: (val: string) => void;
  onResolved?: (student: MatricStudentResp | null, errMsg: string | null) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  autoResolveOnMount?: boolean;
  helpText?: string;
}

const fmtLevel = (l: number | null) => (l ? `${l} Level` : '—');
const fullName = (s: MatricStudentResp) =>
  [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ').trim() || s.email;

const MatricStudentInput: React.FC<MatricStudentInputProps> = ({
  value,
  onChange,
  onResolved,
  label = 'Matric Number',
  placeholder = 'e.g. 2023/SCI/1001',
  disabled = false,
  autoResolveOnMount = false,
  helpText,
}) => {
  const inputId = useId();
  const [state, setState] = useState<MatricResolveState>({ status: 'idle' });
  const firedOnMountRef = useRef(false);
  const latestMatricRef = useRef<string>('');

  const resolve = useCallback(
    async (raw: string) => {
      const matric = raw.trim();
      latestMatricRef.current = matric;
      if (!matric) {
        setState({ status: 'idle' });
        onResolved?.(null, null);
        return;
      }
      setState({ status: 'loading' });
      try {
        const r = await feeApi.getStudentByMatric(matric);
        if (latestMatricRef.current !== matric) return;
        setState({ status: 'resolved', student: r.student });
        onResolved?.(r.student, null);
      } catch (err: any) {
        if (latestMatricRef.current !== matric) return;
        const msg =
          err?.message?.toString?.() ||
          'No active student found with this matric number.';
        setState({ status: 'error', message: msg });
        onResolved?.(null, msg);
      }
    },
    [onResolved],
  );

  useEffect(() => {
    if (autoResolveOnMount && !firedOnMountRef.current && value.trim()) {
      firedOnMountRef.current = true;
      resolve(value);
    }
  }, [autoResolveOnMount, value, resolve]);

  const isIdle = state.status === 'idle';
  const isLoading = state.status === 'loading';
  const isResolved = state.status === 'resolved';
  const isError = state.status === 'error';

  return (
    <div className="space-y-2">
      <Field
        label={label || undefined}
        htmlFor={inputId}
        helper={isIdle ? helpText : undefined}
        error={isError ? state.message : undefined}
      >
        <div className="relative">
          <Input
            id={inputId}
            type="text"
            value={value}
            disabled={disabled}
            invalid={isError}
            onChange={(e) => {
              const v = e.target.value;
              onChange(v);
              if (v.trim() && latestMatricRef.current === v.trim()) {
                /* keep resolved state */
              } else {
                setState({ status: 'idle' });
              }
            }}
            onBlur={() => {
              if (value.trim()) resolve(value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (value.trim()) resolve(value);
              }
            }}
            placeholder={placeholder}
            className="pr-10"
            autoComplete="off"
            spellCheck={false}
          />
          <div className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
            {isLoading && <Spinner className="h-4 w-4" />}
            {isResolved && <CheckCircle2 className="h-5 w-5 text-success" aria-hidden />}
            {isError && <XCircle className="h-5 w-5 text-danger" aria-hidden />}
          </div>
        </div>
      </Field>

      {isResolved && (
        <div className="rounded-control border border-success-line bg-success-soft px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <UserCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate text-body font-semibold text-ink-900">
                {fullName(state.student)}
              </div>
              <div className="mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-caption text-ink-600">
                {state.student.matricNumber && (
                  <span className="font-mono">{state.student.matricNumber}</span>
                )}
                {state.student.academicLevel != null && (
                  <span>{fmtLevel(state.student.academicLevel)}</span>
                )}
                {state.student.programme && <span>{state.student.programme}</span>}
                {state.student.department && (
                  <span className="opacity-80">Dept: {state.student.department}</span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="truncate text-helper text-ink-500">{state.student.email}</span>
                {state.student.status && state.student.status !== 'ACTIVE' && (
                  <Badge tone="warning">{state.student.status}</Badge>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MatricStudentInput;
