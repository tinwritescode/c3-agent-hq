import {
  approveToolApprovalMutation,
  rejectToolApprovalMutation,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { apiFailure } from '@c3/web-data-access/errors';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { AlertIcon } from '@c3/web-ui/icon';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';

import { formatAgentHqError, type FormattedAgentHqError } from './agent-hq-error';
import type { ToolApprovalItem } from './use-agent-run-stream';

export interface ToolApprovalCardProps {
  readonly approval: ToolApprovalItem;
  readonly anchorId?: string | undefined;
  readonly onResolved?: ((updated: ToolApprovalItem) => void) | undefined;
}

function approvalStatusLabel(status: ToolApprovalItem['status']): string {
  switch (status) {
    case 'pending':
      return m.agents_approval_status_pending();
    case 'approved':
      return m.agents_approval_status_approved();
    case 'rejected':
      return m.agents_approval_status_rejected();
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function approvalStatusVariant(
  status: ToolApprovalItem['status'],
): 'warning' | 'success' | 'outline' {
  switch (status) {
    case 'pending':
      return 'warning';
    case 'approved':
      return 'success';
    case 'rejected':
      return 'outline';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function ToolApprovalCard({ approval, anchorId, onResolved }: ToolApprovalCardProps) {
  const client = useApiClient();
  const noteInputId = useId();
  const [note, setNote] = useState('');
  const [decisionError, setDecisionError] = useState<FormattedAgentHqError | undefined>(undefined);

  // Key UUID Idempotency-Keys by (approvalId, action, trimmedNote) so retries of the exact
  // same payload deduplicate cleanly while editing the note after a 4xx validation error
  // never locks the user out with a payload-mismatch error.
  const keysRef = useRef<Map<string, string>>(new Map());

  function buildKeySlot(action: 'approve' | 'reject', trimmedNote: string): string {
    return `${approval.id}:${action}:${trimmedNote}`;
  }

  function getIdempotencyKey(action: 'approve' | 'reject', trimmedNote: string): string {
    const slot = buildKeySlot(action, trimmedNote);
    const existing = keysRef.current.get(slot);
    if (existing !== undefined) {
      return existing;
    }
    const generated = crypto.randomUUID();
    keysRef.current.set(slot, generated);
    return generated;
  }

  function clearKeyOnClientError(
    action: 'approve' | 'reject',
    trimmedNote: string,
    err: unknown,
  ): void {
    const failure = apiFailure(err);
    if (failure !== undefined && (failure.kind === 'invalid' || failure.kind === 'rejected')) {
      keysRef.current.delete(buildKeySlot(action, trimmedNote));
    }
  }

  const approveMutation = useMutation({
    ...approveToolApprovalMutation({ client }),
    onSuccess: (updated) => {
      setDecisionError(undefined);
      onResolved?.(updated);
    },
    onError: (err, variables) => {
      clearKeyOnClientError('approve', variables.body?.note?.trim() ?? '', err);
      setDecisionError(formatAgentHqError(err));
    },
  });

  const rejectMutation = useMutation({
    ...rejectToolApprovalMutation({ client }),
    onSuccess: (updated) => {
      setDecisionError(undefined);
      onResolved?.(updated);
    },
    onError: (err, variables) => {
      clearKeyOnClientError('reject', variables.body?.note?.trim() ?? '', err);
      setDecisionError(formatAgentHqError(err));
    },
  });

  const isPending = approval.status === 'pending';
  const isSubmitting = approveMutation.isPending || rejectMutation.isPending;

  const formattedArgs = JSON.stringify(approval.arguments, null, 2);
  const hasResult = Object.keys(approval.result).length > 0;
  const formattedResult = hasResult ? JSON.stringify(approval.result, null, 2) : '';

  return (
    <section
      id={anchorId}
      tabIndex={anchorId !== undefined ? -1 : undefined}
      aria-label={m.agents_approval_heading()}
      className={`flex flex-col gap-3 rounded-xl border p-3.5 text-xs ${
        isPending
          ? 'border-warning/60 bg-warning/10'
          : approval.status === 'approved'
            ? 'border-success/50 bg-success/5'
            : 'border-border bg-muted/30'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={approvalStatusVariant(approval.status)} dot>
            {approvalStatusLabel(approval.status)}
          </Badge>
          {approval.agent_handle ? (
            <Badge variant="default" className="font-mono text-xs">
              @{approval.agent_handle}
            </Badge>
          ) : null}
          {approval.connector_name || approval.connector_slug ? (
            <Badge variant="outline">{approval.connector_name ?? approval.connector_slug}</Badge>
          ) : null}
        </div>
        <span className="font-mono font-semibold">{approval.tool_name}</span>
      </div>

      {decisionError ? (
        <Alert variant="destructive">
          <AlertIcon />
          <AlertTitle>{decisionError.message}</AlertTitle>
          {decisionError.requestId ? (
            <AlertDescription>
              {m.agents_error_request_id({ requestId: decisionError.requestId })}
            </AlertDescription>
          ) : null}
        </Alert>
      ) : null}

      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground font-medium">
          {m.agents_approval_arguments_label()}
        </span>
        <pre className="bg-background/80 border-border/70 max-h-40 overflow-auto rounded-lg border p-2.5 font-mono text-xs leading-relaxed">
          {formattedArgs}
        </pre>
      </div>

      {isPending ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1">
            <Label htmlFor={noteInputId}>{m.agents_approval_note_label()}</Label>
            <Input
              id={noteInputId}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={m.agents_approval_note_placeholder()}
              disabled={isSubmitting}
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => {
                setDecisionError(undefined);
                const trimmedNote = note.trim();
                rejectMutation.mutate({
                  client,
                  path: { approvalId: approval.id },
                  headers: { 'Idempotency-Key': getIdempotencyKey('reject', trimmedNote) },
                  body: trimmedNote !== '' ? { note: trimmedNote } : {},
                });
              }}
            >
              {rejectMutation.isPending
                ? m.agents_approval_rejecting_button()
                : m.agents_approval_reject_button()}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isSubmitting}
              onClick={() => {
                setDecisionError(undefined);
                const trimmedNote = note.trim();
                approveMutation.mutate({
                  client,
                  path: { approvalId: approval.id },
                  headers: { 'Idempotency-Key': getIdempotencyKey('approve', trimmedNote) },
                  body: trimmedNote !== '' ? { note: trimmedNote } : {},
                });
              }}
            >
              {approveMutation.isPending
                ? m.agents_approval_approving_button()
                : m.agents_approval_approve_button()}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {approval.decision_note !== '' ? (
            <p className="text-muted-foreground">
              {m.agents_approval_recorded_note({ note: approval.decision_note })}
            </p>
          ) : null}
          {hasResult ? (
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground font-medium">
                {m.agents_approval_result_label()}
              </span>
              <pre className="bg-background/80 border-border/70 max-h-36 overflow-auto rounded-lg border p-2 font-mono text-xs leading-relaxed">
                {formattedResult}
              </pre>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
