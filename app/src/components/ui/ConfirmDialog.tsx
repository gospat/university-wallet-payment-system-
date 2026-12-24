import React from 'react';
import { AlertTriangle } from 'lucide-react';
import Modal from '../Modal';
import { Button } from './Button';

export interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  /** What will happen. */
  description?: React.ReactNode;
  /** The specific object affected (e.g. student name / invoice no.). */
  objectLabel?: React.ReactNode;
  /** Whether the action can be undone. */
  reversible?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
}

/**
 * Standardised confirmation dialog. Replaces generic "Are you sure?" prompts
 * with explicit what / which object / reversibility copy. The previous object
 * (ConfirmDeleteModal) is retained for compatibility but new screens use this.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  objectLabel,
  reversible = false,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = true,
  loading = false,
}) => (
  <Modal
    isOpen={isOpen}
    onClose={onClose}
    size="sm"
    title={title}
    footer={
      <>
        <Button variant="secondary" onClick={onClose} disabled={loading}>
          {cancelLabel}
        </Button>
        <Button
          variant={destructive ? 'destructive' : 'primary'}
          onClick={onConfirm}
          loading={loading}
        >
          {confirmLabel}
        </Button>
      </>
    }
  >
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        {destructive && (
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger-soft">
            <AlertTriangle className="h-5 w-5 text-danger" aria-hidden="true" />
          </span>
        )}
        <div className="space-y-1.5 text-body">
          {description && <p className="text-ink-700">{description}</p>}
          {objectLabel && (
            <p className="rounded-control bg-surface-muted px-3 py-2 font-medium text-ink-900">
              {objectLabel}
            </p>
          )}
          <p className="text-body-sm text-ink-500">
            {reversible
              ? 'This action can be reversed later.'
              : 'This action cannot be undone.'}
          </p>
        </div>
      </div>
    </div>
  </Modal>
);

export default ConfirmDialog;
