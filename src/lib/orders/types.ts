/**
 * Manufacturer orders: hearing aids / accessories Hearing Hope orders from
 * manufacturers (Signia, Phonak, …) on behalf of patients or for stock.
 *
 * Firestore:
 * - `manufacturerOrders/{id}` — one order request (one manufacturer, many line items)
 * - `crmSettings/orderOptions` — super-admin managed extra dropdown options
 */

export const ORDERS_COLLECTION = 'manufacturerOrders';
export const ORDER_OPTIONS_DOC = { collection: 'crmSettings', id: 'orderOptions' } as const;

export const ORDERING_COMPANY_NAME = 'Hope Digital Innovations Pvt. Ltd.';

export const DEFAULT_MANUFACTURERS = ['Signia', 'Phonak', 'Bernafon', 'Widex', 'ReSound'];

export const ORDER_ITEM_TYPES = ['Hearing Aid', 'Accessory', 'Charger', 'Battery', 'Other'] as const;
export type OrderItemType = (typeof ORDER_ITEM_TYPES)[number];

export const EAR_SIDES = ['Binaural (Pair)', 'Left', 'Right', 'Not applicable'] as const;
export type EarSide = (typeof EAR_SIDES)[number];

export const DEFAULT_STYLES = ['RIC', 'BTE', 'Power BTE', 'ITE', 'ITC', 'CIC', 'IIC'];
export const DEFAULT_COLOURS = [
  'Beige',
  'Black',
  'Silver',
  'Graphite',
  'Champagne',
  'Dark Champagne',
  'Pearl White',
  'Sand Beige',
  'Deep Brown',
  'Fine Gold',
];
export const DEFAULT_RECEIVERS = [
  'S (Standard)',
  'M (Medium)',
  'P (Power)',
  'HP (High Power)',
  'UP (Ultra Power)',
];
export const DEFAULT_RECEIVER_LENGTHS = ['0', '1', '2', '3', '4', '5'];
export const DEFAULT_DOMES = [
  'Open dome',
  'Closed dome',
  'Power / Double dome',
  'Tulip dome',
  'Click sleeve',
  'Custom mould',
];

/** Lists the super admin can extend from the Orders page. */
export interface OrderOptions {
  manufacturers: string[];
  colours: string[];
  receivers: string[];
  styles: string[];
  domes: string[];
}

export type OrderOptionKey = keyof OrderOptions;

export const ORDER_OPTION_LABELS: Record<OrderOptionKey, string> = {
  manufacturers: 'Manufacturers',
  colours: 'Colours',
  receivers: 'Receivers',
  styles: 'Styles',
  domes: 'Domes / Ear tips',
};

export const DEFAULT_ORDER_OPTIONS: OrderOptions = {
  manufacturers: DEFAULT_MANUFACTURERS,
  colours: DEFAULT_COLOURS,
  receivers: DEFAULT_RECEIVERS,
  styles: DEFAULT_STYLES,
  domes: DEFAULT_DOMES,
};

/** Merge built-in defaults with the custom entries stored in Firestore (case-insensitive de-dupe). */
export function mergeOrderOptions(custom: Partial<OrderOptions> | null | undefined): OrderOptions {
  const out = {} as OrderOptions;
  (Object.keys(DEFAULT_ORDER_OPTIONS) as OrderOptionKey[]).forEach((key) => {
    const seen = new Set<string>();
    const list: string[] = [];
    [...DEFAULT_ORDER_OPTIONS[key], ...(Array.isArray(custom?.[key]) ? custom![key]! : [])].forEach((v) => {
      const s = String(v ?? '').trim();
      if (!s || seen.has(s.toLowerCase())) return;
      seen.add(s.toLowerCase());
      list.push(s);
    });
    out[key] = list;
  });
  return out;
}

export interface OrderItem {
  itemType: OrderItemType;
  /** Model / product name, e.g. "Pure Charge&Go 7AX". */
  model: string;
  style?: string;
  ear: EarSide;
  colour?: string;
  receiver?: string;
  receiverLength?: string;
  dome?: string;
  quantity: number;
  notes?: string;
}

export type OrderStatus = 'pending' | 'approved' | 'rejected' | 'ordered' | 'received' | 'cancelled';

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: 'Pending approval',
  approved: 'Approved',
  rejected: 'Rejected',
  ordered: 'Sent to company',
  received: 'Received',
  cancelled: 'Cancelled',
};

export interface ManufacturerOrder {
  id: string;
  orderNumber: string;
  manufacturer: string;
  /** Who the order is for. Empty patient name = stock order. */
  patientName?: string;
  patientPhone?: string;
  enquiryId?: string;
  centerId?: string;
  centerName?: string;
  priority: 'normal' | 'urgent';
  items: OrderItem[];
  notes?: string;
  status: OrderStatus;
  createdBy: string;
  createdByName: string;
  createdAt: number;
  updatedAt: number;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: number;
  rejectionReason?: string;
  orderedAt?: number;
  receivedAt?: number;
}

export function emptyOrderItem(): OrderItem {
  return {
    itemType: 'Hearing Aid',
    model: '',
    style: '',
    ear: 'Binaural (Pair)',
    colour: '',
    receiver: '',
    receiverLength: '',
    dome: '',
    quantity: 1,
    notes: '',
  };
}

/** Side / style / receiver / dome only apply to hearing aids; blank them for every other item type. */
export function normalizeOrderItem(item: OrderItem): OrderItem {
  if (item.itemType === 'Hearing Aid') return item;
  return { ...item, ear: 'Not applicable', style: '', receiver: '', receiverLength: '', dome: '' };
}

export function generateOrderNumber(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `HH-ORD-${y}${m}${d}-${rand}`;
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function quantityLabel(item: OrderItem): string {
  const q = Math.max(1, Number(item.quantity) || 1);
  if (item.itemType === 'Hearing Aid' && item.ear === 'Binaural (Pair)') {
    return `${q} pair${q > 1 ? 's' : ''}`;
  }
  return `${q} unit${q > 1 ? 's' : ''}`;
}

/** Plain-text email body to paste into a mail to the manufacturer. */
export function buildOrderEmailText(order: ManufacturerOrder, senderName?: string): string {
  const lines: string[] = [];
  lines.push(`Subject: Purchase Order ${order.orderNumber} – ${ORDERING_COMPANY_NAME}`);
  lines.push('');
  lines.push(`Dear ${order.manufacturer} Team,`);
  lines.push('');
  lines.push(`Greetings from ${ORDERING_COMPANY_NAME}`);
  lines.push('');
  lines.push(
    `This is an order from ${ORDERING_COMPANY_NAME} Please release the following order immediately and ensure every item is dispatched exactly as per the specifications below.`,
  );
  lines.push('');
  lines.push(`Order Reference : ${order.orderNumber}`);
  lines.push(`Order Date      : ${formatDate(order.approvedAt || order.createdAt)}`);
  if (order.patientName?.trim()) lines.push(`Patient Name    : ${order.patientName.trim()}`);
  if (order.centerName?.trim()) lines.push(`Centre          : ${order.centerName.trim()}`);
  if (order.priority === 'urgent') lines.push('Priority        : URGENT');
  lines.push('');
  lines.push('Order Details:');

  order.items.map(normalizeOrderItem).forEach((item, idx) => {
    const title = [order.manufacturer, item.model?.trim()].filter(Boolean).join(' ');
    lines.push('');
    lines.push(`${idx + 1}. ${item.itemType}: ${title || item.itemType}`);
    const detail = (label: string, value?: string) => {
      if (value && value.trim()) lines.push(`   - ${label}: ${value.trim()}`);
    };
    detail('Style', item.style);
    if (item.ear !== 'Not applicable') detail('Side', item.ear);
    detail('Colour', item.colour);
    if (item.receiver?.trim() || item.receiverLength?.trim()) {
      const parts = [item.receiver?.trim(), item.receiverLength?.trim() ? `Length ${item.receiverLength.trim()}` : '']
        .filter(Boolean)
        .join(', ');
      detail('Receiver', parts);
    }
    detail('Dome / Ear tip', item.dome);
    lines.push(`   - Quantity: ${quantityLabel(item)}`);
    detail('Remarks', item.notes);
  });

  if (order.notes?.trim()) {
    lines.push('');
    lines.push(`Additional Instructions: ${order.notes.trim()}`);
  }

  lines.push('');
  lines.push(
    'Kindly confirm receipt of this order and share the invoice along with the dispatch details and expected delivery date at the earliest.',
  );
  lines.push('');
  lines.push('Thanks & Regards,');
  if (senderName?.trim()) lines.push(senderName.trim());
  lines.push(ORDERING_COMPANY_NAME);
  lines.push('(Hearing Hope)');
  return lines.join('\n');
}
