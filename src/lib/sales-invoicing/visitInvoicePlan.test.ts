import assert from 'node:assert/strict';
import test from 'node:test';
import { planEnquirySaleInvoiceNumber } from './enquiryInvoiceNumber';
import {
  predictInvoiceNumbersForVisits,
  savedVisitShouldAlreadyBeInvoiced,
  type VisitInvoicePlanRow,
} from './visitInvoicePlan';

test('plan reuses the visit / sale number and only allocates when there is none', () => {
  assert.deepEqual(
    planEnquirySaleInvoiceNumber({ existingVisitInvoice: 'HDIPL/26-27/410' }),
    { kind: 'reuse', invoiceNumber: 'HDIPL/26-27/410' },
  );
  assert.deepEqual(
    planEnquirySaleInvoiceNumber({
      existingSalesInvoice: 'HDIPL/26-27/410',
      existingVisitInvoice: 'HDIPL/26-27/999',
      currentSaleId: 's1',
    }),
    { kind: 'reuse', invoiceNumber: 'HDIPL/26-27/410' },
  );
  assert.deepEqual(planEnquirySaleInvoiceNumber({ currentSaleId: 's1' }), {
    kind: 'existing-sale',
    saleId: 's1',
  });
  assert.deepEqual(planEnquirySaleInvoiceNumber({}), { kind: 'allocate' });
  assert.deepEqual(planEnquirySaleInvoiceNumber({ priorVisitInvoice: '' }), { kind: 'allocate' });
});

test('a visit saved earlier as a dated sale should already have an invoice', () => {
  assert.equal(savedVisitShouldAlreadyBeInvoiced(null), false);
  assert.equal(
    savedVisitShouldAlreadyBeInvoiced({ hearingAidSale: true, visitDate: '2026-06-05' }),
    true,
  );
  assert.equal(
    savedVisitShouldAlreadyBeInvoiced({ medicalServices: ['hearing_aid_sale'], visitDate: '2026-06-05' }),
    true,
  );
  assert.equal(savedVisitShouldAlreadyBeInvoiced({ invoiceNumber: 'HDIPL/26-27/410' }), true);
  assert.equal(savedVisitShouldAlreadyBeInvoiced({ linkedSaleId: 'abc' }), true);
  // Saved without a date could not have been invoiced; a booking / test visit is not a sale.
  assert.equal(savedVisitShouldAlreadyBeInvoiced({ hearingAidSale: true, visitDate: '' }), false);
  assert.equal(
    savedVisitShouldAlreadyBeInvoiced({ hearingAidBooked: true, visitDate: '2026-06-05' }),
    false,
  );
});

test('predicted numbers follow visit order and skip unticked visits', () => {
  const rows: VisitInvoicePlanRow[] = [
    { visitIndex: 2, visitLabel: 'Visit 3', summary: '', outcome: 'new', alreadySavedSale: false },
    { visitIndex: 0, visitLabel: 'Visit 1', summary: '', outcome: 'keep', keepInvoiceNumber: 'X/410', alreadySavedSale: false },
    { visitIndex: 1, visitLabel: 'Visit 2', summary: '', outcome: 'new', alreadySavedSale: true },
  ];
  const next = ['HDIPL/26-27/532', 'HDIPL/26-27/533'];

  // Old visit left unticked: the new visit gets the very next number.
  const onlyNew = predictInvoiceNumbersForVisits(rows, new Set([2]), next);
  assert.equal(onlyNew.get(2), 'HDIPL/26-27/532');
  assert.equal(onlyNew.has(1), false);
  assert.equal(onlyNew.has(0), false);

  // Both ticked: numbers go out in visit order, as the save loop allocates them.
  const both = predictInvoiceNumbersForVisits(rows, new Set([1, 2]), next);
  assert.equal(both.get(1), 'HDIPL/26-27/532');
  assert.equal(both.get(2), 'HDIPL/26-27/533');
});
