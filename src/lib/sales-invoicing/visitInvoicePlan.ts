import { resolveSaleDateForUpsert, isExplicitEnquirySaleVisit } from '@/lib/sales-invoicing/enquiryVisitSaleUpsert';
import {
  visitInvoiceNumberFromVisit,
  visitLinkedSaleIdFromVisit,
} from '@/lib/sales-invoicing/enquiryVisitSaleMirror';

/** One sale visit's invoice outcome for the "Check invoices before saving" dialog. */
export type VisitInvoicePlanRow = {
  visitIndex: number;
  visitLabel: string;
  summary: string;
  outcome: 'keep' | 'new';
  keepInvoiceNumber?: string;
  /**
   * The visit was already saved as a dated sale (or with an invoice link) before this edit, so it
   * should already have an invoice. A new number for it is never issued without an explicit tick.
   */
  alreadySavedSale: boolean;
};

/** True when the saved (pre-edit) copy of a visit should already have been invoiced. */
export function savedVisitShouldAlreadyBeInvoiced(saved: Record<string, unknown> | null | undefined): boolean {
  if (!saved) return false;
  if (visitInvoiceNumberFromVisit(saved) || visitLinkedSaleIdFromVisit(saved)) return true;
  return isExplicitEnquirySaleVisit(saved) && resolveSaleDateForUpsert(saved, undefined) !== null;
}

/** Predicted number for each approved new invoice, handed out in visit order (the save loop's order). */
export function predictInvoiceNumbersForVisits(
  rows: VisitInvoicePlanRow[],
  approved: Set<number>,
  nextNumbers: string[],
): Map<number, string> {
  const out = new Map<number, string>();
  let i = 0;
  for (const row of [...rows].sort((a, b) => a.visitIndex - b.visitIndex)) {
    if (row.outcome !== 'new' || !approved.has(row.visitIndex)) continue;
    const n = nextNumbers[i++];
    if (n) out.set(row.visitIndex, n);
  }
  return out;
}

export function describeVisitForInvoicePlan(
  visit: Record<string, unknown>,
  visitIndex: number,
): { visitLabel: string; summary: string } {
  const raw = String(visit.purchaseDate || visit.visitDate || '').trim();
  let dateLabel = '';
  if (raw) {
    const d = new Date(raw);
    dateLabel = Number.isNaN(d.getTime())
      ? raw
      : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  const products = Array.isArray(visit.products) ? (visit.products as Record<string, unknown>[]) : [];
  const names = products
    .map((p) => String(p?.name || p?.productName || '').trim())
    .filter(Boolean);
  const total = Number(visit.salesAfterTax) || 0;
  const summaryParts = [
    names.length ? names.join(', ') : 'Hearing aid sale',
    total > 0 ? `₹${total.toLocaleString('en-IN')}` : '',
  ].filter(Boolean);
  return {
    visitLabel: dateLabel ? `Visit ${visitIndex + 1} · ${dateLabel}` : `Visit ${visitIndex + 1}`,
    summary: summaryParts.join(' · '),
  };
}
