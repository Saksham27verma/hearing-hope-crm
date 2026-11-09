'use client';

import React, { useState, useEffect, useRef } from 'react';
import { 
  Box, 
  Typography, 
  Button,
  Breadcrumbs,
  Link,
  CircularProgress,
  Alert
} from '@mui/material';
import { 
  ArrowBack as ArrowBackIcon,
  Edit as EditIcon,
  Home as HomeIcon,
  Group as GroupIcon
} from '@mui/icons-material';
import { useRouter } from 'next/navigation';
import {
  doc,
  getDoc,
  updateDoc,
  serverTimestamp,
  deleteField,
  collection,
  getDocs,
  runTransaction,
  query,
  where,
  limit,
  addDoc,
} from 'firebase/firestore';
import { db } from '@/firebase/config';
import { useAuth } from '@/context/AuthContext';
import SimplifiedEnquiryForm from '@/components/enquiries/SimplifiedEnquiryForm';
import { assignReceiptNumbersToVisits } from '@/lib/sales-invoicing/enquiryReceiptNumber';
import { notifyAdminsNewSale } from '@/lib/notifications/notifyNewSaleClient';
import { logActivity, computeChanges } from '@/lib/activityLogger';
import {
  collectSaleVisitIndicesVoidedByReturns,
  buildSalesReturnInventoryRestores,
} from '@/lib/enquiries/salesReturnVisitTargets';
import { buildExchangeInventoryRestores } from '@/lib/enquiries/exchangeInventoryRestore';
import { restoreInventoryForSalesReturnRows } from '@/lib/inventory/restoreInventoryForSalesReturn';
import {
  isInvoicableEnquirySaleVisit,
  previewSaleForEnquiryVisit,
  stripVisitInvoiceLink,
  upsertSaleForEnquiryVisit,
} from '@/lib/sales-invoicing/enquiryVisitSaleUpsert';
import { cancelActiveSalesForEnquiryVisitReturn } from '@/lib/sales-invoicing/enquiryVisitSaleDedupe';
import { syncInvoiceRemarksToLinkedSales } from '@/lib/sales-invoicing/syncInvoiceRemarksToSales';
import {
  describeVisitForInvoicePlan,
  savedVisitShouldAlreadyBeInvoiced,
  type VisitInvoicePlanRow,
} from '@/lib/sales-invoicing/visitInvoicePlan';
import { peekNextInvoiceNumbers } from '@/services/invoiceNumbering';
import VisitInvoiceConfirmDialog from '@/components/enquiries/VisitInvoiceConfirmDialog';

interface EditEnquiryPageProps {
  params: Promise<{ id: string }>;
}

export default function EditEnquiryPage({ params }: EditEnquiryPageProps) {
  const router = useRouter();
  const { user, userProfile } = useAuth();
  const [enquiry, setEnquiry] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedParams, setResolvedParams] = useState<{ id: string } | null>(null);
  const [invoiceConfirm, setInvoiceConfirm] = useState<{
    rows: VisitInvoicePlanRow[];
    nextNumbers: string[];
  } | null>(null);
  const invoiceConfirmResolver = useRef<((approved: Set<number> | null) => void) | null>(null);

  /** Resolves with the visit indices allowed a new invoice #, or null when the user goes back. */
  const askInvoiceConfirmation = (rows: VisitInvoicePlanRow[], nextNumbers: string[]) =>
    new Promise<Set<number> | null>((resolve) => {
      invoiceConfirmResolver.current = resolve;
      setInvoiceConfirm({ rows, nextNumbers });
    });

  const closeInvoiceConfirmation = (approved: Set<number> | null) => {
    invoiceConfirmResolver.current?.(approved);
    invoiceConfirmResolver.current = null;
    setInvoiceConfirm(null);
  };

  const normalizeEnquiryPhone = (value: unknown) =>
    String(value || '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 10);

  const assertUniquePhoneForEdit = async (rawPhone: unknown, enquiryId: string) => {
    const phone = normalizeEnquiryPhone(rawPhone);
    if (phone.length !== 10) {
      throw new Error('Contact phone must be exactly 10 letters or digits');
    }
    const dupSnap = await getDocs(
      query(collection(db, 'enquiries'), where('phone', '==', phone), limit(5)),
    );
    const hasOther = dupSnap.docs.some((d) => d.id !== enquiryId);
    if (hasOther) {
      throw new Error('Another enquiry with this phone number already exists');
    }
    return phone;
  };

  useEffect(() => {
    const resolveParams = async () => {
      const resolved = await params;
      setResolvedParams(resolved);
    };
    resolveParams();
  }, [params]);

  useEffect(() => {
    if (!resolvedParams) return;
    
    const fetchEnquiry = async () => {
      try {
        setLoading(true);
        const enquiryDoc = await getDoc(doc(db, 'enquiries', resolvedParams.id));
        
        if (enquiryDoc.exists()) {
          setEnquiry({
            id: enquiryDoc.id,
            ...enquiryDoc.data()
          });
        } else {
          setError('Enquiry not found');
        }
      } catch (err) {
        console.error('Error fetching enquiry:', err);
        setError('Failed to load enquiry details');
      } finally {
        setLoading(false);
      }
    };
    
    fetchEnquiry();
  }, [resolvedParams]);

  /**
   * The saved (pre-edit) copy of a visit. Matched by visit id — visits can be deleted or added in the
   * form, so the same array position may now hold a different visit (e.g. a repeat customer's new visit).
   */
  const getSavedVisitSnapshot = (
    source: { visits?: unknown[]; visitSchedules?: unknown[] },
    visitId: unknown,
    index: number,
  ) => {
    const flatList = (Array.isArray(source.visits) ? source.visits : []) as Record<string, unknown>[];
    const schedList = (Array.isArray(source.visitSchedules) ? source.visitSchedules : []) as Record<
      string,
      unknown
    >[];
    const id = String(visitId ?? '').trim();
    const locate = (list: Record<string, unknown>[]) => {
      if (!id) return index;
      return list.findIndex((v) => String(v?.id ?? '').trim() === id);
    };
    const flatIdx = locate(flatList);
    const schedIdx = locate(schedList);
    const flat = flatIdx >= 0 ? flatList[flatIdx] ?? null : null;
    const sched = schedIdx >= 0 ? schedList[schedIdx] ?? null : null;
    // Not in the saved enquiry: a visit added in this edit.
    if (!flat && !sched) return null;
    const had = (sched?.hearingAidDetails as Record<string, unknown> | undefined) || {};
    return {
      ...(sched || {}),
      ...(flat || {}),
      ...had,
      hearingAidDetails: had,
      invoiceNumber: flat?.invoiceNumber ?? had.invoiceNumber,
      linkedSaleId: flat?.linkedSaleId ?? had.linkedSaleId,
    };
  };

  // Products on sale visits that were not on the same visit before this edit. Matched by visit id so
  // deleting/adding visits does not make existing sale lines look "new" and reduce stock twice; falls
  // back to the same position when the id is new (e.g. a duplicate id that was renamed on load).
  const findNewSales = (oldVisits: any[], newVisits: any[]) => {
    const newSales: any[] = [];

    newVisits.forEach((newVisit, visitIndex) => {
      if (newVisit.hearingAidSale && newVisit.products && newVisit.products.length > 0) {
        const id = String(newVisit.id ?? '').trim();
        const byId = id ? oldVisits.find((v: any) => String(v?.id ?? '').trim() === id) : undefined;
        const oldVisit = byId ?? oldVisits[visitIndex];
        const oldProducts = oldVisit?.products || [];

        newVisit.products.forEach((newProduct: any) => {
          // Check if this product existed in the old version
          const existedBefore = oldProducts.some((oldProduct: any) =>
            oldProduct.serialNumber === newProduct.serialNumber &&
            oldProduct.productId === newProduct.productId
          );

          if (!existedBefore) {
            newSales.push(newProduct);
          }
        });
      }
    });

    return newSales;
  };

  // Helper function to reduce inventory for new sales only
  const reduceInventoryForNewSales = async (newSalesProducts: any[]) => {
    const inventoryUpdates: any[] = [];
    
    newSalesProducts.forEach((product: any) => {
      if (product.serialNumber) {
        // For serial-tracked items, find and remove the specific serial number
        inventoryUpdates.push({
          type: 'serial',
          productId: product.productId,
          serialNumber: product.serialNumber,
          quantity: 1
        });
      } else if (product.quantity > 0) {
        // For quantity-tracked items, reduce the quantity
        inventoryUpdates.push({
          type: 'quantity',
          productId: product.productId,
          quantity: product.quantity
        });
      }
    });
    
    // Process inventory updates
    for (const update of inventoryUpdates) {
      try {
        if (update.type === 'serial') {
          // Remove serial number from materialInward collection
          await runTransaction(db, async (transaction) => {
            const materialInQuery = collection(db, 'materialInward');
            const materialsSnapshot = await getDocs(materialInQuery);
            
            for (const materialDoc of materialsSnapshot.docs) {
              const materialData = materialDoc.data();
              let updated = false;
              
              materialData.products = materialData.products.map((prod: any) => {
                if (prod.productId === update.productId && prod.serialNumbers?.includes(update.serialNumber)) {
                  prod.serialNumbers = prod.serialNumbers.filter((sn: string) => sn !== update.serialNumber);
                  updated = true;
                }
                return prod;
              });
              
              if (updated) {
                transaction.update(doc(db, 'materialInward', materialDoc.id), {
                  products: materialData.products,
                  updatedAt: serverTimestamp()
                });
                break;
              }
            }
          });
        } else if (update.type === 'quantity') {
          // Reduce quantity in materialInward collection
          await runTransaction(db, async (transaction) => {
            const materialInQuery = collection(db, 'materialInward');
            const materialsSnapshot = await getDocs(materialInQuery);
            
            let remainingToReduce = update.quantity;
            
            for (const materialDoc of materialsSnapshot.docs) {
              if (remainingToReduce <= 0) break;
              
              const materialData = materialDoc.data();
              let updated = false;
              
              materialData.products = materialData.products.map((prod: any) => {
                if (prod.productId === update.productId && prod.quantity > 0 && remainingToReduce > 0) {
                  const reduction = Math.min(prod.quantity, remainingToReduce);
                  prod.quantity -= reduction;
                  remainingToReduce -= reduction;
                  updated = true;
                }
                return prod;
              });
              
              if (updated) {
                transaction.update(doc(db, 'materialInward', materialDoc.id), {
                  products: materialData.products,
                  updatedAt: serverTimestamp()
                });
              }
            }
          });
        }
      } catch (error) {
        console.error('Error updating inventory for new sale:', update, error);
      }
    }
  };

  const handleSubmit = async (data: any) => {
    if (saving) return;
    try {
      setSaving(true);
      
      if (!resolvedParams?.id) return;
      const actor = {
        uid: user?.uid || null,
        name: userProfile?.displayName || user?.displayName || userProfile?.email || user?.email || 'Unknown user',
        email: userProfile?.email || user?.email || null,
        role: userProfile?.role || null,
      };
      const phone = await assertUniquePhoneForEdit(data?.phone, resolvedParams.id);

      // Find new sales that need inventory reduction
      const oldVisits = enquiry?.visits || [];
      const newSalesProducts = findNewSales(oldVisits, data.visits || []);
      
      const visits = Array.isArray(data.visits)
        ? data.visits.map((visit: Record<string, unknown>) => ({
            ...visit,
            createdByUid: visit.createdByUid ?? actor.uid,
            createdByName: visit.createdByName ?? actor.name,
            createdByEmail: visit.createdByEmail ?? actor.email,
            createdByRole: visit.createdByRole ?? actor.role,
            updatedByUid: actor.uid,
            updatedByName: actor.name,
            updatedByEmail: actor.email,
            updatedByRole: actor.role,
          }))
        : [];
      const visitSchedules = Array.isArray(data.visitSchedules)
        ? data.visitSchedules.map((visit: Record<string, unknown>) => ({
            ...visit,
            createdByUid: visit.createdByUid ?? actor.uid,
            createdByName: visit.createdByName ?? actor.name,
            createdByEmail: visit.createdByEmail ?? actor.email,
            createdByRole: visit.createdByRole ?? actor.role,
            updatedByUid: actor.uid,
            updatedByName: actor.name,
            updatedByEmail: actor.email,
            updatedByRole: actor.role,
          }))
        : [];
      // Keep fields the form does not edit (staff-app receipt category, appointment, verification).
      const savedPaymentRecordsById = new Map<string, Record<string, unknown>>(
        (Array.isArray(enquiry?.paymentRecords) ? (enquiry.paymentRecords as Record<string, unknown>[]) : [])
          .filter((p) => p?.id != null)
          .map((p) => [String(p.id), p]),
      );
      const paymentRecords = Array.isArray(data.paymentRecords)
        ? data.paymentRecords.map((payment: Record<string, unknown>) => ({
            ...(payment?.id != null ? savedPaymentRecordsById.get(String(payment.id)) : undefined),
            ...payment,
            createdByUid: payment.createdByUid ?? actor.uid,
            createdByName: payment.createdByName ?? actor.name,
            createdByEmail: payment.createdByEmail ?? actor.email,
            createdByRole: payment.createdByRole ?? actor.role,
            updatedByUid: actor.uid,
            updatedByName: actor.name,
            updatedByEmail: actor.email,
            updatedByRole: actor.role,
          }))
        : [];
      const payments = Array.isArray(data.payments)
        ? data.payments.map((payment: Record<string, unknown>) => ({
            ...payment,
            createdByUid: payment.createdByUid ?? actor.uid,
            createdByName: payment.createdByName ?? actor.name,
            createdByEmail: payment.createdByEmail ?? actor.email,
            createdByRole: payment.createdByRole ?? actor.role,
            updatedByUid: actor.uid,
            updatedByName: actor.name,
            updatedByEmail: actor.email,
            updatedByRole: actor.role,
          }))
        : [];

      // Sales returns void the original sale visit's invoice — skip upsert so we do not
      // recreate an active invoice for a returned sale when saving or adding a later sale.
      const voidVisitIndices = new Set(collectSaleVisitIndicesVoidedByReturns(visits));

      // Dry run first (no writes, no numbers used): which sale visits keep their invoice and which
      // would get a new number. Any new number is shown to the user and needs their OK — a visit
      // that was already saved as a sale is never re-numbered silently.
      const approvedNewInvoices = new Set<number>();
      {
        const planRows: VisitInvoicePlanRow[] = [];
        const previewVisits = [...visits];
        for (let visitIndex = 0; visitIndex < previewVisits.length; visitIndex++) {
          const visit = previewVisits[visitIndex] || {};
          if (!isInvoicableEnquirySaleVisit(visit)) continue;
          if (voidVisitIndices.has(visitIndex)) continue;
          const savedVisit = getSavedVisitSnapshot(enquiry || {}, visit.id, visitIndex);
          const preview = await previewSaleForEnquiryVisit({
            db,
            enquiryId: resolvedParams.id,
            visitIndex,
            visit,
            enquiry: { ...data, visits: previewVisits },
            priorVisitInvoice: savedVisit?.invoiceNumber,
          });
          if (preview.outcome === 'skip') {
            if (preview.foreignInvoiceDropped) previewVisits[visitIndex] = stripVisitInvoiceLink(visit);
            continue;
          }
          if (preview.outcome === 'keep') {
            previewVisits[visitIndex] = {
              ...visit,
              invoiceNumber: preview.invoiceNumber,
              linkedSaleId: preview.saleId,
            };
          } else if (preview.foreignInvoiceDropped) {
            previewVisits[visitIndex] = stripVisitInvoiceLink(visit);
          }
          planRows.push({
            visitIndex,
            ...describeVisitForInvoicePlan(visit, visitIndex),
            outcome: preview.outcome,
            keepInvoiceNumber: preview.outcome === 'keep' ? preview.invoiceNumber : undefined,
            alreadySavedSale: preview.outcome === 'new' && savedVisitShouldAlreadyBeInvoiced(savedVisit),
          });
        }

        const newCount = planRows.filter((r) => r.outcome === 'new').length;
        if (newCount > 0) {
          let nextNumbers: string[] = [];
          try {
            nextNumbers = await peekNextInvoiceNumbers(db, newCount);
          } catch (e) {
            console.error('peekNextInvoiceNumbers:', e);
          }
          const approved = await askInvoiceConfirmation(planRows, nextNumbers);
          if (!approved) return; // Back to the form — nothing has been written.
          approved.forEach((i) => approvedNewInvoices.add(i));
        }
      }

      // Allocate strict BR-NNNNNN / TR-NNNNNN numbers for any new bookings or home trials
      // that don't already carry one (skips in-office trials). Mutates the local `visits` /
      // `visitSchedules` arrays so the downstream sale-mirror loop and final updateDoc both
      // persist the freshly assigned numbers.
      {
        const receiptResult = await assignReceiptNumbersToVisits(db, visits, visitSchedules);
        if (receiptResult.changed) {
          visits.length = 0;
          visits.push(...receiptResult.visits);
          visitSchedules.length = 0;
          visitSchedules.push(...receiptResult.visitSchedules);
        }
      }

      // One `sales` invoice per sale visit — update in place on re-save (no duplicate invoice numbers).
      for (let visitIndex = 0; visitIndex < visits.length; visitIndex++) {
        const visit = visits[visitIndex] || {};
        if (!isInvoicableEnquirySaleVisit(visit) || !resolvedParams?.id) continue;
        if (voidVisitIndices.has(visitIndex)) continue;

        const savedVisit = getSavedVisitSnapshot(enquiry || {}, visit.id, visitIndex);
        const upsert = await upsertSaleForEnquiryVisit({
          db,
          enquiryId: resolvedParams.id,
          visitIndex,
          visit,
          // Live array (with invoices assigned earlier in this loop) so no visit can take another's invoice.
          enquiry: { ...data, visits },
          actor,
          priorVisitInvoice: savedVisit?.invoiceNumber,
          // Only visits the user approved in the dialog may take a new number from the sequence.
          allowNewInvoiceNumber: approvedNewInvoices.has(visitIndex),
          onNewSale: (saleId) => void notifyAdminsNewSale(saleId),
        });
        // Declined in the dialog: leave this visit exactly as it was.
        if (upsert.newInvoiceDeclined) continue;
        if (upsert.foreignInvoiceDropped) {
          visits[visitIndex] = stripVisitInvoiceLink(visit);
          if (visitSchedules[visitIndex]) {
            visitSchedules[visitIndex] = stripVisitInvoiceLink(
              visitSchedules[visitIndex] as Record<string, unknown>,
            );
          }
        }
        if (upsert.skipped) continue;
        visits[visitIndex] = {
          ...visit,
          invoiceNumber: upsert.invoiceNumber,
          linkedSaleId: upsert.saleId,
        };
        if (visitSchedules[visitIndex]) {
          const sched = visitSchedules[visitIndex] as Record<string, unknown>;
          const had = (sched.hearingAidDetails as Record<string, unknown> | undefined) || {};
          visitSchedules[visitIndex] = {
            ...sched,
            invoiceNumber: upsert.invoiceNumber,
            linkedSaleId: upsert.saleId,
            hearingAidDetails: {
              ...had,
              invoiceNumber: upsert.invoiceNumber,
              linkedSaleId: upsert.saleId,
            },
          };
        }
      }

      // Add updated timestamp
      const enquiryData = {
        ...data,
        phone,
        visits,
        visitSchedules,
        paymentRecords,
        payments,
        updatedByUid: actor.uid,
        updatedByName: actor.name,
        updatedByEmail: actor.email,
        updatedByRole: actor.role,
        updatedAt: serverTimestamp()
      };

      // Update in Firestore
      await updateDoc(doc(db, 'enquiries', resolvedParams.id), enquiryData);
      await syncInvoiceRemarksToLinkedSales(db, resolvedParams.id, data.invoiceRemarks);

      const centerFallback = String(
        data.visitingCenter || data.center || ''
      ).trim();
      for (const saleVisitIdx of voidVisitIndices) {
        const saleVisit = (visits[saleVisitIdx] || {}) as Record<string, unknown>;
        await cancelActiveSalesForEnquiryVisitReturn({
          db,
          enquiryId: resolvedParams.id,
          visitIndex: saleVisitIdx,
          visit: saleVisit,
          enquiry: data,
          actorUid: actor.uid,
        });
      }

      const restoreRows = [
        ...buildSalesReturnInventoryRestores(visits, centerFallback),
        ...buildExchangeInventoryRestores(visits, centerFallback),
      ];
      if (restoreRows.length > 0) {
        const invResult = await restoreInventoryForSalesReturnRows(db, restoreRows);
        if (invResult.errors.length > 0) {
          console.error('Sales return / exchange inventory restore:', invResult.errors);
        }
      }

      const ENQUIRY_SCALAR_FIELDS = [
        'name', 'customerName', 'customerGstNumber', 'invoiceRemarks', 'phone', 'email', 'address', 'status',
        'reference', 'enquiryType', 'assignedTo', 'telecaller', 'subject',
        'message', 'notes', 'visitingCenter', 'visitorType', 'companyName',
        'contactPerson', 'purposeOfVisit', 'priority', 'source',
        'journeyStatusOverride',
      ];
      const beforeSnap: Record<string, unknown> = {};
      const afterSnap: Record<string, unknown> = {};
      for (const f of ENQUIRY_SCALAR_FIELDS) {
        if (enquiry?.[f] !== undefined || data?.[f] !== undefined) {
          beforeSnap[f] = enquiry?.[f] ?? null;
          afterSnap[f] = data?.[f] ?? null;
        }
      }
      const fieldChanges = computeChanges(beforeSnap, afterSnap);
      const changedNames = fieldChanges ? Object.keys(fieldChanges).join(', ') : '';
      void logActivity(db, userProfile, userProfile?.centerId, {
        action: 'UPDATE',
        module: 'Enquiries',
        entityId: resolvedParams.id,
        entityName: data.name || data.phone || 'Enquiry',
        description: changedNames
          ? `Updated enquiry for ${data.name || data.phone || 'patient'} — changed: ${changedNames}`
          : `Updated enquiry for ${data.name || data.phone || 'patient'}`,
        changes: fieldChanges,
        metadata: { phone: data.phone },
      }, user);
      
      // Reduce inventory for new sales only
      if (newSalesProducts.length > 0) {
        await reduceInventoryForNewSales(newSalesProducts);
      }
      
      // Redirect to the enquiry details page
      router.push(`/interaction/enquiries/${resolvedParams.id}`);
      
    } catch (error) {
      console.error('Error updating enquiry:', error);
      const detail = error instanceof Error && error.message ? `\n\n${error.message}` : '';
      alert(`Failed to update enquiry. Please try again.${detail}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (resolvedParams) {
      router.push(`/interaction/enquiries/${resolvedParams.id}`);
    } else {
      router.push('/interaction/enquiries');
    }
  };

  if (loading) {
    return (
      <Box sx={{ minHeight: '100vh', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
        <CircularProgress />
      </Box>
    );
  }

  if (error || !enquiry) {
    return (
      <Box sx={{ minHeight: '100vh', p: 3 }}>
        <Alert severity="error" sx={{ mb: 3 }}>
          {error || 'Enquiry not found'}
        </Alert>
        <Button 
          variant="outlined" 
          startIcon={<ArrowBackIcon />}
          onClick={() => router.push('/interaction/enquiries')}
        >
          Back to Enquiries
        </Button>
      </Box>
    );
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      {/* Header with Breadcrumbs */}
      <Box sx={{ bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider', px: 3, py: 2.5 }}>
        <Breadcrumbs aria-label="breadcrumb" sx={{ mb: 2 }}>
          <Link 
            color="inherit" 
            href="/dashboard"
            sx={{ display: 'flex', alignItems: 'center', textDecoration: 'none' }}
          >
            <HomeIcon sx={{ mr: 0.5 }} fontSize="inherit" />
            Dashboard
          </Link>
          <Link 
            color="inherit" 
            href="/interaction"
            sx={{ display: 'flex', alignItems: 'center', textDecoration: 'none' }}
          >
            <GroupIcon sx={{ mr: 0.5 }} fontSize="inherit" />
            Interaction
          </Link>
          <Link 
            color="inherit" 
            href="/interaction/enquiries"
            sx={{ display: 'flex', alignItems: 'center', textDecoration: 'none' }}
          >
            Enquiries
          </Link>
          {resolvedParams && (
            <Link 
              color="inherit" 
              href={`/interaction/enquiries/${resolvedParams.id}`}
              sx={{ display: 'flex', alignItems: 'center', textDecoration: 'none' }}
            >
              {enquiry.name || 'Enquiry Details'}
            </Link>
          )}
          <Typography color="text.primary" sx={{ display: 'flex', alignItems: 'center' }}>
            <EditIcon sx={{ mr: 0.5 }} fontSize="inherit" />
            Edit
          </Typography>
        </Breadcrumbs>

        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box>
            <Typography variant="h4" component="h1" gutterBottom>
              Edit Enquiry
            </Typography>
            <Typography variant="body1" color="text.secondary">
              Update patient information, visits, and payment records for {enquiry.name}
            </Typography>
          </Box>
          
          <Button
            variant="outlined"
            color="primary"
            startIcon={<ArrowBackIcon />}
            onClick={handleCancel}
          >
            Back to Details
          </Button>
        </Box>
      </Box>

      {/* Form Container */}
      <Box sx={{ flex: 1 }}>
        <SimplifiedEnquiryForm
          open={true}
          onClose={handleCancel}
          onSubmit={handleSubmit}
          enquiry={enquiry}
          isEditMode={true}
          isSubmitting={saving}
          fullPage={true}
          embeddedInPage={true}
        />
      </Box>
      <VisitInvoiceConfirmDialog
        open={Boolean(invoiceConfirm)}
        rows={invoiceConfirm?.rows ?? []}
        nextNumbers={invoiceConfirm?.nextNumbers ?? []}
        onCancel={() => closeInvoiceConfirmation(null)}
        onConfirm={(approved) => closeInvoiceConfirmation(approved)}
      />
    </Box>
  );
} 