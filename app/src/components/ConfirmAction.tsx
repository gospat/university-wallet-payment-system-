import React, { useState } from 'react';
import Modal from './Modal';
import { i18n } from '../i18n/en';

interface ConfirmActionProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (payload: { reason?: string }) => Promise<void> | void;
  title: string;
  description: string;
  resourceLabel: string;
  amount?: string | number;
  reference?: string;
  reasonRequired?: boolean;
  confirmLabel?: string;
  confirmVariant?: 'danger' | 'warning' | 'primary';
  cancelLabel?: string;
  loading?: boolean;
}

const formatNGN = (value: string | number): string => {
  if (typeof value === 'number') {
    return `₦${value.toLocaleString()}`;
  }
  return value;
};

const VARIANT_STYLES: Record<NonNullable<ConfirmActionProps['confirmVariant']>, string> = {
  danger: 'bg-danger hover:opacity-90 text-white',
  warning: 'bg-warning hover:opacity-90 text-white',
  primary: 'bg-brand-500 hover:bg-brand-600 text-white',
};

const ConfirmAction: React.FC<ConfirmActionProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  resourceLabel,
  amount,
  reference,
  reasonRequired = false,
  confirmLabel,
  confirmVariant = 'danger',
  cancelLabel,
  loading = false,
}) => {
  const [reason, setReason] = useState('');

  const reasonValid = !reasonRequired || reason.trim().length > 0;
  const confirmDisabled = loading || !reasonValid;

  const handleClose = () => {
    if (loading) return;
    setReason('');
    onClose();
  };

  const handleConfirm = async () => {
    if (confirmDisabled) return;
    await onConfirm({ reason: reasonRequired ? reason.trim() : undefined });
    setReason('');
  };

  const variantStyle = VARIANT_STYLES[confirmVariant];

  const footer = (
    <div className="flex items-center justify-between w-full gap-3">
      <button
        type="button"
        onClick={handleClose}
        disabled={loading}
        className="rounded-control px-4 py-2 text-body-sm font-medium text-ink-600 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-900 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {cancelLabel ?? i18n.confirmAction.cancelLabel}
      </button>
      <button
        type="button"
        onClick={handleConfirm}
        disabled={confirmDisabled}
        className={`inline-flex items-center gap-2 rounded-control px-5 py-2 text-body-sm font-semibold shadow-sm transition-colors duration-[var(--dur-micro)] disabled:opacity-50 disabled:cursor-not-allowed ${variantStyle}`}
      >
        {loading && (
          <svg
            className="animate-spin h-4 w-4"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
            />
          </svg>
        )}
        {loading ? i18n.confirmAction.confirming : confirmLabel ?? i18n.confirmAction.confirmDefault}
      </button>
    </div>
  );

  const attributeRows: Array<{ label: string; value: React.ReactNode }> = [];
  attributeRows.push({ label: 'Resource', value: resourceLabel });
  if (amount !== undefined && amount !== null && amount !== '') {
    attributeRows.push({ label: 'Amount', value: formatNGN(amount) });
  }
  if (reference) {
    attributeRows.push({ label: 'Reference', value: reference });
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={title}
      footer={footer}
    >
      <div className="space-y-5">
        <p className="text-body-sm leading-relaxed text-ink-600">{description}</p>

        <div className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-control border border-line-100 bg-surface-muted p-4">
          {attributeRows.map((row) => (
            <div key={row.label} className="col-span-2 min-w-0 sm:col-span-1">
              <div className="mb-0.5 text-helper text-ink-500">{row.label}</div>
              <div className="truncate text-body-sm font-medium text-ink-900">{row.value}</div>
            </div>
          ))}
        </div>

        {reasonRequired && (
          <div>
            <label htmlFor="confirm-action-reason" className="mb-1.5 block text-label text-ink-700">
              {i18n.confirmAction.reasonLabel}
              <span className="ml-0.5 text-danger">*</span>
            </label>
            <textarea
              id="confirm-action-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={i18n.confirmAction.reasonPlaceholder}
              disabled={loading}
              className="w-full resize-y rounded-control border border-line-200 px-3 py-2 text-body-sm text-ink-900 placeholder-ink-400 transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/25 disabled:bg-surface-muted disabled:text-ink-500"
            />
            {!reasonValid && reasonRequired && reason.length === 0 && (
              <p className="mt-1.5 text-helper text-danger">{i18n.confirmAction.reasonRequired}</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

export default ConfirmAction;
