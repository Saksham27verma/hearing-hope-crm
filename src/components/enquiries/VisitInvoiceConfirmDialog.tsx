'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Typography,
} from '@mui/material';
import {
  predictInvoiceNumbersForVisits,
  type VisitInvoicePlanRow,
} from '@/lib/sales-invoicing/visitInvoicePlan';

type Props = {
  open: boolean;
  rows: VisitInvoicePlanRow[];
  /** Read-only preview of the next numbers in the sequence (may be empty if it could not be read). */
  nextNumbers: string[];
  onCancel: () => void;
  onConfirm: (approvedVisitIndices: Set<number>) => void;
};

/**
 * Shown before an enquiry save that would issue new invoice numbers: lists every sale visit and the
 * invoice it will have, so nothing is numbered without the user seeing it first.
 */
export default function VisitInvoiceConfirmDialog({ open, rows, nextNumbers, onCancel, onConfirm }: Props) {
  const defaultApproved = useMemo(
    () =>
      new Set(
        rows.filter((r) => r.outcome === 'new' && !r.alreadySavedSale).map((r) => r.visitIndex),
      ),
    [rows],
  );
  const [approved, setApproved] = useState<Set<number>>(defaultApproved);
  useEffect(() => {
    if (open) setApproved(new Set(defaultApproved));
  }, [open, defaultApproved]);

  const predicted = predictInvoiceNumbersForVisits(rows, approved, nextNumbers);
  const issueCount = rows.filter((r) => r.outcome === 'new' && approved.has(r.visitIndex)).length;

  const toggle = (visitIndex: number, checked: boolean) => {
    setApproved((prev) => {
      const next = new Set(prev);
      if (checked) next.add(visitIndex);
      else next.delete(visitIndex);
      return next;
    });
  };

  return (
    <Dialog open={open} onClose={onCancel} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ fontWeight: 700 }}>Check invoices before saving</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          This save will issue new tax invoice numbers. Nothing is created or numbered until you confirm.
        </Typography>
        <Stack spacing={1.5}>
          {rows.map((row) => {
            const heading = (
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                  {row.visitLabel}
                </Typography>
                {row.summary ? (
                  <Typography variant="caption" color="text.secondary">
                    {row.summary}
                  </Typography>
                ) : null}
              </Box>
            );

            if (row.outcome === 'keep') {
              return (
                <Box
                  key={row.visitIndex}
                  sx={{ p: 1.5, border: 1, borderColor: 'divider', borderRadius: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}
                >
                  {heading}
                  <Chip
                    size="small"
                    variant="outlined"
                    label={row.keepInvoiceNumber ? `Keeps ${row.keepInvoiceNumber}` : 'Keeps its invoice'}
                  />
                </Box>
              );
            }

            const isApproved = approved.has(row.visitIndex);
            const number = predicted.get(row.visitIndex);

            if (row.alreadySavedSale) {
              return (
                <Alert key={row.visitIndex} severity="warning" sx={{ borderRadius: 2, '& .MuiAlert-message': { width: '100%' } }}>
                  {heading}
                  <Typography variant="body2" sx={{ mt: 1 }}>
                    This visit was already saved as a sale, but the CRM can&apos;t find an invoice that belongs to it.
                  </Typography>
                  <FormControlLabel
                    sx={{ mt: 0.5 }}
                    control={
                      <Checkbox
                        size="small"
                        checked={isApproved}
                        onChange={(e) => toggle(row.visitIndex, e.target.checked)}
                      />
                    }
                    label={
                      isApproved && number
                        ? `Issue a new invoice for this visit (${number})`
                        : 'Issue a new invoice for this visit'
                    }
                  />
                  <Typography variant="caption" component="div" color="text.secondary">
                    Leave this unticked if the visit was already billed (for example, its invoice was made in
                    Sales &amp; Invoicing). Nothing will be created or numbered for it.
                  </Typography>
                </Alert>
              );
            }

            return (
              <Box
                key={row.visitIndex}
                sx={{ p: 1.5, border: 1, borderColor: isApproved ? 'primary.main' : 'divider', borderRadius: 2 }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                  {heading}
                  {isApproved ? (
                    <Chip size="small" color="primary" label={number ? `New ${number}` : 'New invoice'} />
                  ) : (
                    <Chip size="small" variant="outlined" label="No invoice yet" />
                  )}
                </Box>
                <FormControlLabel
                  sx={{ mt: 0.5 }}
                  control={
                    <Checkbox
                      size="small"
                      checked={isApproved}
                      onChange={(e) => toggle(row.visitIndex, e.target.checked)}
                    />
                  }
                  label="Issue the invoice for this visit now"
                />
              </Box>
            );
          })}
        </Stack>
        <Typography variant="caption" component="div" color="text.secondary" sx={{ mt: 2 }}>
          {nextNumbers.length > 0
            ? 'Numbers are taken from the sequence only when you save. If someone else saves an invoice at the same moment, the next free number is used instead.'
            : 'Could not read the invoice sequence to preview numbers; the next free number will be used when you save.'}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button onClick={onCancel}>Back to form</Button>
        <Button variant="contained" onClick={() => onConfirm(new Set(approved))}>
          {issueCount > 0 ? `Save and issue ${issueCount} invoice${issueCount === 1 ? '' : 's'}` : 'Save without new invoices'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
