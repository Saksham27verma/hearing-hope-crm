'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  InputAdornment,
  MenuItem,
  Paper,
  Snackbar,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  CheckCircleOutline as ApproveIcon,
  ContentCopy as CopyIcon,
  DeleteOutline as DeleteIcon,
  EditOutlined as EditIcon,
  HighlightOff as RejectIcon,
  KeyboardArrowDown,
  KeyboardArrowUp,
  LocalShipping as ShippedIcon,
  Inventory2Outlined as ReceivedIcon,
  Search as SearchIcon,
  Tune as TuneIcon,
  Close as CloseIcon,
} from '@mui/icons-material';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '@/firebase/config';
import { useAuth } from '@/context/AuthContext';
import { isSuperAdminViewer } from '@/lib/tenant/centerScope';
import { logActivity } from '@/lib/activityLogger';
import {
  DEFAULT_ORDER_OPTIONS,
  DEFAULT_RECEIVER_LENGTHS,
  EAR_SIDES,
  ORDER_ITEM_TYPES,
  ORDER_OPTIONS_DOC,
  ORDER_OPTION_LABELS,
  ORDER_STATUS_LABELS,
  ORDERS_COLLECTION,
  buildOrderEmailText,
  emptyOrderItem,
  generateOrderNumber,
  mergeOrderOptions,
  normalizeOrderItem,
  type EarSide,
  type ManufacturerOrder,
  type OrderItem,
  type OrderItemType,
  type OrderOptionKey,
  type OrderOptions,
  type OrderStatus,
} from '@/lib/orders/types';

type CenterOption = { id: string; name: string };
type PatientOption = { id: string; name: string; phone: string; centerId?: string };
type ProductOption = { name: string; company: string; type: string };

type OrderForm = {
  manufacturer: string;
  patientName: string;
  patientPhone: string;
  enquiryId: string;
  centerId: string;
  priority: 'normal' | 'urgent';
  notes: string;
  items: OrderItem[];
};

const EMPTY_FORM: OrderForm = {
  manufacturer: '',
  patientName: '',
  patientPhone: '',
  enquiryId: '',
  centerId: '',
  priority: 'normal',
  notes: '',
  items: [emptyOrderItem()],
};

const STATUS_COLORS: Record<OrderStatus, 'default' | 'warning' | 'success' | 'error' | 'info' | 'secondary'> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'error',
  ordered: 'info',
  received: 'secondary',
  cancelled: 'default',
};

type TabKey = 'all' | OrderStatus;
const TABS: { key: TabKey; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'ordered', label: 'Sent' },
  { key: 'received', label: 'Received' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' },
];

function fmtDate(ms?: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeOrder(id: string, raw: Record<string, unknown>): ManufacturerOrder {
  const items = Array.isArray(raw.items) ? (raw.items as OrderItem[]) : [];
  return {
    id,
    orderNumber: String(raw.orderNumber || id),
    manufacturer: String(raw.manufacturer || ''),
    patientName: raw.patientName ? String(raw.patientName) : '',
    patientPhone: raw.patientPhone ? String(raw.patientPhone) : '',
    enquiryId: raw.enquiryId ? String(raw.enquiryId) : '',
    centerId: raw.centerId ? String(raw.centerId) : '',
    centerName: raw.centerName ? String(raw.centerName) : '',
    priority: raw.priority === 'urgent' ? 'urgent' : 'normal',
    items: items.map((it) => ({ ...emptyOrderItem(), ...it, quantity: Math.max(1, toNumber(it.quantity, 1)) })),
    notes: raw.notes ? String(raw.notes) : '',
    status: (String(raw.status || 'pending') as OrderStatus) || 'pending',
    createdBy: String(raw.createdBy || ''),
    createdByName: String(raw.createdByName || ''),
    createdAt: toNumber(raw.createdAt),
    updatedAt: toNumber(raw.updatedAt),
    approvedBy: raw.approvedBy ? String(raw.approvedBy) : undefined,
    approvedByName: raw.approvedByName ? String(raw.approvedByName) : undefined,
    approvedAt: raw.approvedAt ? toNumber(raw.approvedAt) : undefined,
    rejectionReason: raw.rejectionReason ? String(raw.rejectionReason) : undefined,
    orderedAt: raw.orderedAt ? toNumber(raw.orderedAt) : undefined,
    receivedAt: raw.receivedAt ? toNumber(raw.receivedAt) : undefined,
  };
}

/** Firestore rejects `undefined` values; drop them. */
function clean<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function itemSummary(raw: OrderItem): string {
  const item = normalizeOrderItem(raw);
  return [
    item.style,
    item.ear !== 'Not applicable' ? item.ear : '',
    item.colour,
    item.receiver ? `Rec: ${item.receiver}${item.receiverLength ? ` / L${item.receiverLength}` : ''}` : '',
    item.dome,
  ]
    .filter((s) => s && String(s).trim())
    .join(' · ');
}

export default function OrdersPage() {
  const { user, userProfile, loading: authLoading } = useAuth();
  const isAdmin = userProfile?.role === 'admin';
  const isSuperAdmin = isSuperAdminViewer(userProfile);
  const myName = userProfile?.displayName || userProfile?.email || user?.email || 'Unknown';

  const [orders, setOrders] = useState<ManufacturerOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<TabKey>('pending');
  const [search, setSearch] = useState('');
  const [manufacturerFilter, setManufacturerFilter] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [options, setOptions] = useState<OrderOptions>(DEFAULT_ORDER_OPTIONS);
  const [customOptions, setCustomOptions] = useState<Partial<OrderOptions>>({});
  const [centers, setCenters] = useState<CenterOption[]>([]);
  const [patients, setPatients] = useState<PatientOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<OrderForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [rejecting, setRejecting] = useState<ManufacturerOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [previewOrder, setPreviewOrder] = useState<ManufacturerOrder | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);

  // ── Data loading ─────────────────────────────────────────────────────────
  const loadOrders = useCallback(async () => {
    if (!userProfile?.uid) return;
    try {
      setLoading(true);
      setLoadError('');
      const ref = collection(db, ORDERS_COLLECTION);
      const snap = isAdmin ? await getDocs(ref) : await getDocs(query(ref, where('createdBy', '==', userProfile.uid)));
      const rows = snap.docs.map((d) => normalizeOrder(d.id, d.data() as Record<string, unknown>));
      rows.sort((a, b) => b.createdAt - a.createdAt);
      setOrders(rows);
    } catch (e) {
      console.error('Failed to load orders', e);
      setLoadError(e instanceof Error ? e.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, userProfile?.uid]);

  const loadOptions = useCallback(async () => {
    try {
      const snap = await getDoc(doc(db, ORDER_OPTIONS_DOC.collection, ORDER_OPTIONS_DOC.id));
      const data = (snap.exists() ? snap.data() : {}) as Partial<OrderOptions>;
      setCustomOptions(data);
      setOptions(mergeOrderOptions(data));
    } catch (e) {
      console.warn('Failed to load order options; using defaults', e);
      setOptions(DEFAULT_ORDER_OPTIONS);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !userProfile) return;
    void loadOrders();
    void loadOptions();
    (async () => {
      try {
        const [centersSnap, productsSnap] = await Promise.all([
          getDocs(collection(db, 'centers')),
          getDocs(collection(db, 'products')),
        ]);
        setCenters(
          centersSnap.docs
            .map((d) => ({ id: d.id, name: String((d.data() as { name?: string }).name || d.id) }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
        setProducts(
          productsSnap.docs.map((d) => {
            const p = d.data() as { name?: string; company?: string; type?: string };
            return { name: String(p.name || ''), company: String(p.company || ''), type: String(p.type || '') };
          }).filter((p) => p.name),
        );
      } catch (e) {
        console.warn('Failed to load centers/products for orders', e);
      }
    })();
  }, [authLoading, userProfile, loadOrders, loadOptions]);

  /** Patients are only needed in the form — load lazily the first time it opens. */
  const ensurePatientsLoaded = useCallback(async () => {
    if (patients.length > 0) return;
    try {
      const snap = await getDocs(collection(db, 'enquiries'));
      const rows: PatientOption[] = [];
      snap.docs.forEach((d) => {
        const e = d.data() as Record<string, unknown>;
        const name = String(e.name || e.patientName || e.fullName || '').trim();
        if (!name) return;
        rows.push({
          id: d.id,
          name,
          phone: String(e.phone || e.mobile || '').trim(),
          centerId: String(e.visitingCenter || e.centerId || e.center || '').trim() || undefined,
        });
      });
      rows.sort((a, b) => a.name.localeCompare(b.name));
      setPatients(rows);
    } catch (e) {
      console.warn('Failed to load patients for orders', e);
    }
  }, [patients.length]);

  // ── Derived ──────────────────────────────────────────────────────────────
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: orders.length };
    orders.forEach((o) => {
      c[o.status] = (c[o.status] || 0) + 1;
    });
    return c;
  }, [orders]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (tab !== 'all' && o.status !== tab) return false;
      if (manufacturerFilter && o.manufacturer !== manufacturerFilter) return false;
      if (!q) return true;
      const hay = [
        o.orderNumber,
        o.manufacturer,
        o.patientName,
        o.patientPhone,
        o.centerName,
        o.createdByName,
        o.notes,
        ...o.items.map((i) => `${i.model} ${i.colour} ${i.receiver}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [orders, tab, search, manufacturerFilter]);

  const modelSuggestions = useCallback(
    (itemType: OrderItemType): string[] => {
      const m = form.manufacturer.trim().toLowerCase();
      const names = products
        .filter((p) => (!m || p.company.toLowerCase() === m) && (!itemType || p.type === itemType || itemType === 'Other'))
        .map((p) => p.name);
      return [...new Set(names)].sort();
    },
    [products, form.manufacturer],
  );

  // ── Form handlers ────────────────────────────────────────────────────────
  const openCreate = () => {
    setEditingId(null);
    const defaultCenter = userProfile?.centerId || userProfile?.centerIds?.[0] || '';
    setForm({ ...EMPTY_FORM, centerId: defaultCenter, items: [emptyOrderItem()] });
    setFormError('');
    setFormOpen(true);
    void ensurePatientsLoaded();
  };

  const openEdit = (o: ManufacturerOrder) => {
    setEditingId(o.id);
    setForm({
      manufacturer: o.manufacturer,
      patientName: o.patientName || '',
      patientPhone: o.patientPhone || '',
      enquiryId: o.enquiryId || '',
      centerId: o.centerId || '',
      priority: o.priority,
      notes: o.notes || '',
      items: o.items.length ? o.items.map((i) => ({ ...i })) : [emptyOrderItem()],
    });
    setFormError('');
    setFormOpen(true);
    void ensurePatientsLoaded();
  };

  const updateItem = (idx: number, patch: Partial<OrderItem>) => {
    setForm((f) => ({ ...f, items: f.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)) }));
  };

  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, emptyOrderItem()] }));
  const duplicateItem = (idx: number) =>
    setForm((f) => ({ ...f, items: [...f.items.slice(0, idx + 1), { ...f.items[idx] }, ...f.items.slice(idx + 1)] }));
  const removeItem = (idx: number) =>
    setForm((f) => ({ ...f, items: f.items.length > 1 ? f.items.filter((_, i) => i !== idx) : f.items }));

  const handleSave = async () => {
    if (!userProfile) return;
    const manufacturer = form.manufacturer.trim();
    if (!manufacturer) return setFormError('Select the manufacturer company.');
    const items = form.items.map(normalizeOrderItem).map((i) => ({
      ...i,
      model: i.model.trim(),
      style: i.style?.trim() || '',
      colour: i.colour?.trim() || '',
      receiver: i.receiver?.trim() || '',
      receiverLength: i.receiverLength?.trim() || '',
      dome: i.dome?.trim() || '',
      notes: i.notes?.trim() || '',
      quantity: Math.max(1, Math.floor(toNumber(i.quantity, 1))),
    }));
    const missing = items.findIndex((i) => !i.model);
    if (missing >= 0) return setFormError(`Item ${missing + 1}: enter the model / product name.`);
    const missingColour = items.findIndex((i) => i.itemType === 'Hearing Aid' && !i.colour);
    if (missingColour >= 0) return setFormError(`Item ${missingColour + 1}: select the hearing aid colour.`);

    const centerName = centers.find((c) => c.id === form.centerId)?.name || '';
    const now = Date.now();
    const base = clean({
      manufacturer,
      patientName: form.patientName.trim(),
      patientPhone: form.patientPhone.trim(),
      enquiryId: form.enquiryId || '',
      centerId: form.centerId || '',
      centerName,
      priority: form.priority,
      notes: form.notes.trim(),
      items,
      updatedAt: now,
    });

    try {
      setSaving(true);
      setFormError('');
      if (editingId) {
        await updateDoc(doc(db, ORDERS_COLLECTION, editingId), base);
        void logActivity(db, userProfile, form.centerId, {
          action: 'UPDATE',
          module: 'Orders',
          entityId: editingId,
          entityName: `${manufacturer} order`,
          description: `Updated ${manufacturer} order`,
        });
        setToast({ type: 'success', text: 'Order updated.' });
      } else {
        // Orders raised by an admin don't need a second approval.
        const status: OrderStatus = isAdmin ? 'approved' : 'pending';
        const orderNumber = generateOrderNumber();
        const ref = await addDoc(
          collection(db, ORDERS_COLLECTION),
          clean({
            ...base,
            orderNumber,
            status,
            createdBy: userProfile.uid,
            createdByName: myName,
            createdAt: now,
            ...(isAdmin ? { approvedBy: userProfile.uid, approvedByName: myName, approvedAt: now } : {}),
          }),
        );
        void logActivity(db, userProfile, form.centerId, {
          action: 'CREATE',
          module: 'Orders',
          entityId: ref.id,
          entityName: orderNumber,
          description: `Created ${manufacturer} order ${orderNumber} (${items.length} item${items.length > 1 ? 's' : ''})`,
        });
        setToast({
          type: 'success',
          text: isAdmin ? `Order ${orderNumber} created and approved.` : `Order ${orderNumber} sent for admin approval.`,
        });
        setTab(status);
      }
      setFormOpen(false);
      await loadOrders();
    } catch (e) {
      console.error('Save order failed', e);
      setFormError(e instanceof Error ? e.message : 'Could not save the order.');
    } finally {
      setSaving(false);
    }
  };

  // ── Status actions ───────────────────────────────────────────────────────
  const setStatus = async (o: ManufacturerOrder, status: OrderStatus, extra: Record<string, unknown> = {}) => {
    if (!userProfile) return;
    try {
      const now = Date.now();
      await updateDoc(doc(db, ORDERS_COLLECTION, o.id), clean({ status, updatedAt: now, ...extra }));
      void logActivity(db, userProfile, o.centerId, {
        action: 'STATUS_CHANGE',
        module: 'Orders',
        entityId: o.id,
        entityName: o.orderNumber,
        description: `Order ${o.orderNumber} → ${ORDER_STATUS_LABELS[status]}`,
        changes: { status: { before: o.status, after: status } },
      });
      setToast({ type: 'success', text: `Order ${o.orderNumber}: ${ORDER_STATUS_LABELS[status]}.` });
      await loadOrders();
    } catch (e) {
      console.error('Status update failed', e);
      setToast({ type: 'error', text: e instanceof Error ? e.message : 'Could not update the order.' });
    }
  };

  const approve = (o: ManufacturerOrder) =>
    setStatus(o, 'approved', {
      approvedBy: userProfile?.uid,
      approvedByName: myName,
      approvedAt: Date.now(),
      rejectionReason: '',
    });

  const confirmReject = async () => {
    if (!rejecting) return;
    await setStatus(rejecting, 'rejected', { rejectionReason: rejectReason.trim() });
    setRejecting(null);
    setRejectReason('');
  };

  const handleCopy = async (o: ManufacturerOrder) => {
    const ok = await copyToClipboard(buildOrderEmailText(o, myName));
    setToast(
      ok
        ? { type: 'success', text: 'Order email copied — paste it into your mail to ' + o.manufacturer + '.' }
        : { type: 'error', text: 'Copy failed. Use “Preview” and copy the text manually.' },
    );
  };

  const canEdit = (o: ManufacturerOrder) =>
    isAdmin ? o.status === 'pending' || o.status === 'approved' : o.status === 'pending' && o.createdBy === userProfile?.uid;
  const canCancel = (o: ManufacturerOrder) =>
    isAdmin ? ['pending', 'approved'].includes(o.status) : o.status === 'pending' && o.createdBy === userProfile?.uid;

  if (authLoading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Box>
      {/* Header */}
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={2} mb={2}>
        <Box>
          <Typography variant="h5" fontWeight={700}>
            Orders
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {isAdmin
              ? 'Hearing aid & accessory orders to manufacturers. Approve requests and copy the order email for approved ones.'
              : 'Raise hearing aid & accessory orders to manufacturers. An admin approves each request.'}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          {isSuperAdmin && (
            <Button variant="outlined" startIcon={<TuneIcon />} onClick={() => setOptionsOpen(true)}>
              Manage options
            </Button>
          )}
          <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
            New order
          </Button>
        </Stack>
      </Stack>

      <Paper variant="outlined" sx={{ mb: 2 }}>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="scrollable" scrollButtons="auto">
          {TABS.map((t) => (
            <Tab key={t.key} value={t.key} label={`${t.label}${counts[t.key] ? ` (${counts[t.key]})` : ''}`} />
          ))}
        </Tabs>
        <Divider />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} p={2}>
          <TextField
            size="small"
            placeholder="Search order no., patient, model…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            sx={{ flex: 1 }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
          />
          <TextField
            select
            size="small"
            label="Manufacturer"
            value={manufacturerFilter}
            onChange={(e) => setManufacturerFilter(e.target.value)}
            sx={{ minWidth: 200 }}
          >
            <MenuItem value="">All manufacturers</MenuItem>
            {options.manufacturers.map((m) => (
              <MenuItem key={m} value={m}>
                {m}
              </MenuItem>
            ))}
          </TextField>
        </Stack>
      </Paper>

      {loadError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {loadError}
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell width={40} />
              <TableCell>Order</TableCell>
              <TableCell>Manufacturer</TableCell>
              <TableCell>Patient</TableCell>
              <TableCell>Items</TableCell>
              <TableCell>Raised by</TableCell>
              <TableCell>Status</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={8} align="center" sx={{ py: 6 }}>
                  <CircularProgress size={28} />
                </TableCell>
              </TableRow>
            ) : filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} align="center" sx={{ py: 6, color: 'text.secondary' }}>
                  No orders here yet.
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((o) => {
                const open = !!expanded[o.id];
                const totalQty = o.items.reduce((s, i) => s + (i.quantity || 1), 0);
                return (
                  <React.Fragment key={o.id}>
                    <TableRow hover sx={{ '& > td': { borderBottom: open ? 'none' : undefined } }}>
                      <TableCell>
                        <IconButton size="small" onClick={() => setExpanded((e) => ({ ...e, [o.id]: !open }))}>
                          {open ? <KeyboardArrowUp /> : <KeyboardArrowDown />}
                        </IconButton>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>
                          {o.orderNumber}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {fmtDate(o.createdAt)}
                        </Typography>
                        {o.priority === 'urgent' && <Chip label="Urgent" color="error" size="small" sx={{ ml: 1 }} />}
                      </TableCell>
                      <TableCell>{o.manufacturer}</TableCell>
                      <TableCell>
                        {o.patientName ? (
                          <>
                            <Typography variant="body2">{o.patientName}</Typography>
                            <Typography variant="caption" color="text.secondary">
                              {[o.patientPhone, o.centerName].filter(Boolean).join(' · ')}
                            </Typography>
                          </>
                        ) : (
                          <Typography variant="body2" color="text.secondary">
                            Stock order{o.centerName ? ` · ${o.centerName}` : ''}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2">
                          {o.items.map((i) => i.model).filter(Boolean).join(', ') || '—'}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {o.items.length} line{o.items.length > 1 ? 's' : ''} · qty {totalQty}
                        </Typography>
                      </TableCell>
                      <TableCell>{o.createdByName || '—'}</TableCell>
                      <TableCell>
                        <Chip size="small" label={ORDER_STATUS_LABELS[o.status] || o.status} color={STATUS_COLORS[o.status] || 'default'} />
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        {isAdmin && o.status === 'pending' && (
                          <>
                            <Tooltip title="Approve">
                              <IconButton color="success" size="small" onClick={() => approve(o)}>
                                <ApproveIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                            <Tooltip title="Reject">
                              <IconButton color="error" size="small" onClick={() => setRejecting(o)}>
                                <RejectIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          </>
                        )}
                        {isAdmin && ['approved', 'ordered', 'received'].includes(o.status) && (
                          <Button
                            size="small"
                            variant="contained"
                            startIcon={<CopyIcon fontSize="small" />}
                            onClick={() => handleCopy(o)}
                            sx={{ mr: 0.5 }}
                          >
                            Copy
                          </Button>
                        )}
                        {isAdmin && o.status === 'approved' && (
                          <Tooltip title="Mark as sent to company">
                            <IconButton color="info" size="small" onClick={() => setStatus(o, 'ordered', { orderedAt: Date.now() })}>
                              <ShippedIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        {isAdmin && o.status === 'ordered' && (
                          <Tooltip title="Mark as received">
                            <IconButton color="secondary" size="small" onClick={() => setStatus(o, 'received', { receivedAt: Date.now() })}>
                              <ReceivedIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        {canEdit(o) && (
                          <Tooltip title="Edit">
                            <IconButton size="small" onClick={() => openEdit(o)}>
                              <EditIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        {canCancel(o) && (
                          <Tooltip title="Cancel order">
                            <IconButton
                              size="small"
                              onClick={() => {
                                if (window.confirm(`Cancel order ${o.orderNumber}?`)) void setStatus(o, 'cancelled');
                              }}
                            >
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell colSpan={8} sx={{ py: 0 }}>
                        <Collapse in={open} unmountOnExit>
                          <Box sx={{ py: 2, pl: 6 }}>
                            <Table size="small">
                              <TableHead>
                                <TableRow>
                                  <TableCell>#</TableCell>
                                  <TableCell>Type</TableCell>
                                  <TableCell>Model</TableCell>
                                  <TableCell>Details</TableCell>
                                  <TableCell>Qty</TableCell>
                                  <TableCell>Remarks</TableCell>
                                </TableRow>
                              </TableHead>
                              <TableBody>
                                {o.items.map((i, idx) => (
                                  <TableRow key={idx}>
                                    <TableCell>{idx + 1}</TableCell>
                                    <TableCell>{i.itemType}</TableCell>
                                    <TableCell>{i.model}</TableCell>
                                    <TableCell>{itemSummary(i) || '—'}</TableCell>
                                    <TableCell>{i.quantity}</TableCell>
                                    <TableCell>{i.notes || '—'}</TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                            <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} mt={1.5}>
                              {o.notes && (
                                <Typography variant="body2">
                                  <b>Instructions:</b> {o.notes}
                                </Typography>
                              )}
                              {o.approvedByName && (
                                <Typography variant="body2" color="text.secondary">
                                  Approved by {o.approvedByName} on {fmtDate(o.approvedAt)}
                                </Typography>
                              )}
                              {o.status === 'rejected' && (
                                <Typography variant="body2" color="error">
                                  Rejected{o.rejectionReason ? `: ${o.rejectionReason}` : ''}
                                </Typography>
                              )}
                              {o.orderedAt && (
                                <Typography variant="body2" color="text.secondary">
                                  Sent on {fmtDate(o.orderedAt)}
                                </Typography>
                              )}
                              {o.receivedAt && (
                                <Typography variant="body2" color="text.secondary">
                                  Received on {fmtDate(o.receivedAt)}
                                </Typography>
                              )}
                              {isAdmin && ['approved', 'ordered', 'received'].includes(o.status) && (
                                <Button size="small" onClick={() => setPreviewOrder(o)}>
                                  Preview email
                                </Button>
                              )}
                            </Stack>
                          </Box>
                        </Collapse>
                      </TableCell>
                    </TableRow>
                  </React.Fragment>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>

      {/* Create / edit dialog */}
      <Dialog open={formOpen} onClose={() => !saving && setFormOpen(false)} maxWidth="lg" fullWidth>
        <DialogTitle>{editingId ? 'Edit order' : 'New order'}</DialogTitle>
        <DialogContent dividers>
          {formError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {formError}
            </Alert>
          )}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2, mb: 3 }}>
            <TextField
              select
              required
              label="Manufacturer"
              value={form.manufacturer}
              onChange={(e) => setForm((f) => ({ ...f, manufacturer: e.target.value }))}
            >
              {options.manufacturers.map((m) => (
                <MenuItem key={m} value={m}>
                  {m}
                </MenuItem>
              ))}
            </TextField>
            <Autocomplete
              freeSolo
              options={patients}
              getOptionLabel={(p) => (typeof p === 'string' ? p : p.name)}
              renderOption={(props, p) => (
                <li {...props} key={p.id}>
                  <Box>
                    <Typography variant="body2">{p.name}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {p.phone || '—'}
                    </Typography>
                  </Box>
                </li>
              )}
              filterOptions={(opts, state) => {
                const q = state.inputValue.trim().toLowerCase();
                if (!q) return opts.slice(0, 50);
                return opts.filter((p) => p.name.toLowerCase().includes(q) || p.phone.includes(q)).slice(0, 50);
              }}
              inputValue={form.patientName}
              onInputChange={(_, v, reason) => {
                if (reason === 'reset') return;
                setForm((f) => ({ ...f, patientName: v, enquiryId: '' }));
              }}
              onChange={(_, v) => {
                if (v && typeof v !== 'string') {
                  setForm((f) => ({
                    ...f,
                    patientName: v.name,
                    patientPhone: v.phone || f.patientPhone,
                    enquiryId: v.id,
                    centerId: v.centerId && centers.some((c) => c.id === v.centerId) ? v.centerId : f.centerId,
                  }));
                }
              }}
              renderInput={(params) => (
                <TextField {...params} label="Patient" helperText="Search enquiries or type a name. Leave blank for a stock order." />
              )}
            />
            <TextField
              label="Patient phone"
              value={form.patientPhone}
              onChange={(e) => setForm((f) => ({ ...f, patientPhone: e.target.value }))}
            />
            <TextField
              select
              label="Centre"
              value={form.centerId}
              onChange={(e) => setForm((f) => ({ ...f, centerId: e.target.value }))}
            >
              <MenuItem value="">—</MenuItem>
              {centers.map((c) => (
                <MenuItem key={c.id} value={c.id}>
                  {c.name}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              label="Priority"
              value={form.priority}
              onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as 'normal' | 'urgent' }))}
            >
              <MenuItem value="normal">Normal</MenuItem>
              <MenuItem value="urgent">Urgent</MenuItem>
            </TextField>
            <TextField
              label="Instructions for the company (optional)"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </Box>

          <Typography variant="subtitle1" fontWeight={700} mb={1}>
            Devices / items
          </Typography>
          <Stack spacing={2}>
            {form.items.map((item, idx) => {
              const isHA = item.itemType === 'Hearing Aid';
              return (
                <Paper key={idx} variant="outlined" sx={{ p: 2 }}>
                  <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1.5}>
                    <Typography variant="body2" fontWeight={600}>
                      Item {idx + 1}
                    </Typography>
                    <Stack direction="row" spacing={1}>
                      <Button size="small" onClick={() => duplicateItem(idx)}>
                        Duplicate
                      </Button>
                      {form.items.length > 1 && (
                        <IconButton size="small" onClick={() => removeItem(idx)}>
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      )}
                    </Stack>
                  </Stack>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)' }, gap: 2 }}>
                    <TextField
                      select
                      size="small"
                      label="Type"
                      value={item.itemType}
                      onChange={(e) => updateItem(idx, { itemType: e.target.value as OrderItemType })}
                    >
                      {ORDER_ITEM_TYPES.map((t) => (
                        <MenuItem key={t} value={t}>
                          {t}
                        </MenuItem>
                      ))}
                    </TextField>
                    <Autocomplete
                      freeSolo
                      size="small"
                      options={modelSuggestions(item.itemType)}
                      inputValue={item.model}
                      onInputChange={(_, v) => updateItem(idx, { model: v })}
                      renderInput={(params) => <TextField {...params} required label={isHA ? 'Hearing aid model' : 'Product / model'} />}
                      sx={{ gridColumn: { md: 'span 2' } }}
                    />
                    <TextField
                      type="number"
                      size="small"
                      label={isHA && item.ear === 'Binaural (Pair)' ? 'Qty (pairs)' : 'Qty'}
                      value={item.quantity}
                      inputProps={{ min: 1 }}
                      onChange={(e) => updateItem(idx, { quantity: Math.max(1, Number(e.target.value) || 1) })}
                    />
                    {isHA && (
                      <>
                        <Autocomplete
                          freeSolo
                          size="small"
                          options={options.styles}
                          inputValue={item.style || ''}
                          onInputChange={(_, v) => updateItem(idx, { style: v })}
                          renderInput={(params) => <TextField {...params} label="Style" />}
                        />
                        <TextField
                          select
                          size="small"
                          label="Ear / side"
                          value={item.ear}
                          onChange={(e) => updateItem(idx, { ear: e.target.value as EarSide })}
                        >
                          {EAR_SIDES.map((s) => (
                            <MenuItem key={s} value={s}>
                              {s}
                            </MenuItem>
                          ))}
                        </TextField>
                      </>
                    )}
                    <Autocomplete
                      freeSolo
                      size="small"
                      options={options.colours}
                      inputValue={item.colour || ''}
                      onInputChange={(_, v) => updateItem(idx, { colour: v })}
                      renderInput={(params) => <TextField {...params} required={isHA} label="Colour" />}
                    />
                    {isHA && (
                      <>
                        <Autocomplete
                          freeSolo
                          size="small"
                          options={options.receivers}
                          inputValue={item.receiver || ''}
                          onInputChange={(_, v) => updateItem(idx, { receiver: v })}
                          renderInput={(params) => <TextField {...params} label="Receiver (power)" />}
                        />
                        <Autocomplete
                          freeSolo
                          size="small"
                          options={DEFAULT_RECEIVER_LENGTHS}
                          inputValue={item.receiverLength || ''}
                          onInputChange={(_, v) => updateItem(idx, { receiverLength: v })}
                          renderInput={(params) => <TextField {...params} label="Receiver length" />}
                        />
                        <Autocomplete
                          freeSolo
                          size="small"
                          options={options.domes}
                          inputValue={item.dome || ''}
                          onInputChange={(_, v) => updateItem(idx, { dome: v })}
                          renderInput={(params) => <TextField {...params} label="Dome / ear tip" />}
                        />
                      </>
                    )}
                    <TextField
                      size="small"
                      label="Remarks"
                      value={item.notes || ''}
                      onChange={(e) => updateItem(idx, { notes: e.target.value })}
                      sx={{ gridColumn: { md: isHA ? 'span 1' : 'span 3' } }}
                    />
                  </Box>
                </Paper>
              );
            })}
          </Stack>
          <Button startIcon={<AddIcon />} onClick={addItem} sx={{ mt: 2 }}>
            Add another item
          </Button>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setFormOpen(false)} disabled={saving}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : editingId ? 'Save changes' : isAdmin ? 'Create order' : 'Submit for approval'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Reject dialog */}
      <Dialog open={!!rejecting} onClose={() => setRejecting(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Reject order {rejecting?.orderNumber}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            label="Reason (shown to the staff member)"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRejecting(null)}>Back</Button>
          <Button color="error" variant="contained" onClick={confirmReject}>
            Reject
          </Button>
        </DialogActions>
      </Dialog>

      {/* Email preview */}
      <Dialog open={!!previewOrder} onClose={() => setPreviewOrder(null)} maxWidth="md" fullWidth>
        <DialogTitle>Order email — {previewOrder?.manufacturer}</DialogTitle>
        <DialogContent dividers>
          <Box
            component="pre"
            sx={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, m: 0, userSelect: 'text' }}
          >
            {previewOrder ? buildOrderEmailText(previewOrder, myName) : ''}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPreviewOrder(null)}>Close</Button>
          <Button variant="contained" startIcon={<CopyIcon />} onClick={() => previewOrder && handleCopy(previewOrder)}>
            Copy
          </Button>
        </DialogActions>
      </Dialog>

      {isSuperAdmin && (
        <OrderOptionsDialog
          open={optionsOpen}
          onClose={() => setOptionsOpen(false)}
          custom={customOptions}
          onSaved={async (msg) => {
            await loadOptions();
            setToast({ type: 'success', text: msg });
          }}
          onError={(msg) => setToast({ type: 'error', text: msg })}
        />
      )}

      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {toast ? (
          <Alert severity={toast.type} onClose={() => setToast(null)} variant="filled">
            {toast.text}
          </Alert>
        ) : undefined}
      </Snackbar>
    </Box>
  );
}

/** Super-admin editor for custom manufacturers / colours / receivers / styles / domes. */
function OrderOptionsDialog({
  open,
  onClose,
  custom,
  onSaved,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  custom: Partial<OrderOptions>;
  onSaved: (msg: string) => void | Promise<void>;
  onError: (msg: string) => void;
}) {
  const keys = Object.keys(ORDER_OPTION_LABELS) as OrderOptionKey[];
  const [active, setActive] = useState<OrderOptionKey>('manufacturers');
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const customList = (Array.isArray(custom[active]) ? custom[active] : []) as string[];
  const builtIn = DEFAULT_ORDER_OPTIONS[active];

  const persist = async (next: string[], msg: string) => {
    try {
      setSaving(true);
      await setDoc(doc(db, ORDER_OPTIONS_DOC.collection, ORDER_OPTIONS_DOC.id), { [active]: next, updatedAt: Date.now() }, { merge: true });
      await onSaved(msg);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Could not save options.');
    } finally {
      setSaving(false);
    }
  };

  const add = async () => {
    const v = draft.trim();
    if (!v) return;
    const exists = [...builtIn, ...customList].some((x) => x.toLowerCase() === v.toLowerCase());
    if (exists) {
      onError(`"${v}" is already in the list.`);
      return;
    }
    await persist([...customList, v], `Added "${v}" to ${ORDER_OPTION_LABELS[active]}.`);
    setDraft('');
  };

  const remove = (v: string) =>
    persist(customList.filter((x) => x !== v), `Removed "${v}" from ${ORDER_OPTION_LABELS[active]}.`);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Order options</DialogTitle>
      <DialogContent dividers>
        <Tabs value={active} onChange={(_, v) => setActive(v)} variant="scrollable" scrollButtons="auto" sx={{ mb: 2 }}>
          {keys.map((k) => (
            <Tab key={k} value={k} label={ORDER_OPTION_LABELS[k]} />
          ))}
        </Tabs>
        <Stack direction="row" spacing={1} mb={2}>
          <TextField
            size="small"
            fullWidth
            label={`Add to ${ORDER_OPTION_LABELS[active].toLowerCase()}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void add();
              }
            }}
          />
          <Button variant="contained" onClick={add} disabled={saving || !draft.trim()}>
            Add
          </Button>
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Built-in
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5, mb: 2 }}>
          {builtIn.map((v) => (
            <Chip key={v} label={v} size="small" />
          ))}
        </Box>
        <Typography variant="caption" color="text.secondary">
          Added by you
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
          {customList.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              None yet.
            </Typography>
          ) : (
            customList.map((v) => (
              <Chip key={v} label={v} size="small" color="primary" variant="outlined" onDelete={saving ? undefined : () => remove(v)} />
            ))
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}
