/* ============================================================================
 * ReceiptSnap v2.0 — app.js
 * Vanilla ES, no build step. All dynamic strings are rendered via textContent
 * and DOM APIs (never innerHTML).
 *
 * v1.5 added: Safe-to-Spend / runway impact, Passive Leakage Radar
 * (recurring + overprice), and item-level price history.
 * v2.0 adds: Split receipts (Splits tab + editor lines), Voice notes and
 * voice adjustments (prefill only), Warranty Vault (+ .ics), Audit Packet
 * (HTML + JSON + SHA-256 manifest, optional on-device images).
 * ========================================================================== */
(function () {
  'use strict';

  const APP_VERSION = '2.0.0';
  const DB_NAME = 'receiptsnap';
  const DB_VERSION = 1;
  const CONFIDENCE_UI_THRESHOLD = 0.80;
  const FETCH_TIMEOUT_MS = 45000;
  const BASE64_MAX_CHARS = 4 * 1024 * 1024;
  const MAX_SPLITS_PER_RECEIPT = 20;
  const SPLIT_SUM_TOLERANCE = 0.01;
  const VOICE_MAX_SECONDS = 60;
  const VOICE_MAX_BYTES = 3 * 1024 * 1024;
    const WARRANTY_EXPIRING_DAYS = 30;
  const MAX_IMAGE_DIM = 1280;
  const JPEG_QUALITY = 0.75;
  const PREVIEW_MAX_DIM = 480;
  const BACKOFF_SECONDS = [2, 4, 8];
  const DONE_MEMORY_LIMIT = 12;

  /* v1.5 insight constants (fixed thresholds, not user-editable) */
  const MAX_ITEMS_PER_RECEIPT = 100;
  const LEAK_RECUR_MIN_COUNT = 3;
  const LEAK_RECUR_AMOUNT_TOLERANCE = 0.02;
  const LEAK_MONTHLY_GAP_MIN = 28;
  const LEAK_MONTHLY_GAP_MAX = 35;
  const LEAK_WEEKLY_GAP_MIN = 6;
  const LEAK_WEEKLY_GAP_MAX = 8;
  const LEAK_OVERPRICE_MIN_PURCHASES = 3;
  const LEAK_OVERPRICE_TRAILING_WINDOW = 3;
  const LEAK_OVERPRICE_THRESHOLD = 0.10;

  const CATEGORIES = [
    'Groceries', 'Dining', 'Transport', 'Utilities', 'Rent', 'Shopping',
    'Health', 'Education', 'Entertainment', 'Subscriptions', 'Travel',
    'Fees & Taxes', 'Other'
  ];
  const REQUIRED_FIELDS = ['Date', 'Shop_Name', 'Category', 'Currency', 'Total_Amount'];
  const FIELD_ORDER = [
    'Shop_Name', 'Date', 'Total_Amount', 'Currency', 'Category',
    'Payment_Method', 'Subtotal', 'Tax', 'Items_Summary', 'Warranty_Until'
  ];
  const RECEIPT_DATA_FIELDS = [
    'Date', 'Shop_Name', 'Category', 'Currency', 'Subtotal', 'Tax',
    'Total_Amount', 'Payment_Method', 'Items_Summary', 'Warranty_Until'
  ];
  const PAYMENT_METHODS = ['Cash', 'Card', 'Mobile Wallet', 'Bank Transfer', 'Other'];

  const CATEGORY_COLORS = {
    'Groceries': '#5B3DF5', 'Dining': '#7C5CFF', 'Transport': '#A78BFA',
    'Utilities': '#F59E0B', 'Rent': '#F97316', 'Shopping': '#10B981',
    'Health': '#38BDF8', 'Education': '#6366F1', 'Entertainment': '#FB7185',
    'Subscriptions': '#D946EF', 'Travel': '#0EA5E9', 'Fees & Taxes': '#64748B',
    'Other': '#94A3B8'
  };
  const CATEGORY_ICONS = {
    'Groceries': 'basket', 'Dining': 'cup', 'Transport': 'car', 'Utilities': 'bolt',
    'Rent': 'home', 'Shopping': 'bag', 'Health': 'heart', 'Education': 'book',
    'Entertainment': 'play', 'Subscriptions': 'repeat', 'Travel': 'plane',
    'Fees & Taxes': 'receipt', 'Other': 'receipt'
  };

  const ERROR_COPY = {
    AUTH_FAIL: 'Token rejected. Check the app token in Vault & Sync and APP_TOKEN in Apps Script.',
    CONFIG_ERROR: 'The backend is missing configuration. Check the deployment guide.',
    BAD_REQUEST: 'The request was incomplete or invalid.',
    INVALID_JSON: 'The server could not read the request.',
    BAD_ACTION: 'That action is not supported.',
    PAYLOAD_TOO_LARGE: 'The image is too large. Retake or crop it, or enter the details manually.',
    UNSUPPORTED_MIME: 'Only JPEG images are supported.',
    LOCK_TIMEOUT: 'The server is busy right now. Your receipt stays queued and will retry.',
    GEMINI_QUOTA: 'AI quota reached. Receipt is queued. You can also enter it manually.',
    GEMINI_UNAVAILABLE: 'The AI service is temporarily unavailable. Your receipt stays queued and will retry.',
    GEMINI_BLOCKED: 'The AI could not read this receipt. Enter the details manually.',
    GEMINI_SCHEMA_ERROR: 'We could not read this receipt. Enter the details manually.',
    GEMINI_ERROR: 'The AI service returned an error. Enter the details manually.',
    SHEET_ERROR: 'Could not save right now. Your receipt stays queued and will retry.',
    NOT_FOUND: 'Receipt not found. It may have been deleted.',
    INTERNAL: 'Something went wrong on the server. Your receipt stays queued and will retry.',
    NETWORK: 'Could not reach the server. Your receipt is safe in the queue and will retry automatically.',
    TIMEOUT: 'The server took too long to respond. Your receipt stays queued and will retry.',
    BAD_RESPONSE: 'Server hiccup. Retrying shortly.',
    STORAGE: "Can't save on this device (storage blocked or full)."
  };

  /* ---------------------------------------------------------------- icons */
  const ICONS = {
    home: ['M3 10.5 12 3l9 7.5', 'M5 9.5V21h14V9.5', 'M9.5 21v-6h5v6'],
    camera: ['M4 8h3l1.6-2h6.8L17 8h3v12H4z', 'M12 17.2a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2z'],
    chart: ['M4 20V10', 'M10 20V4', 'M16 20V8', 'M3 20h18'],
    shield: ['M12 3l7 3v5c0 4.5-2.8 8-7 10-4.2-2-7-5.5-7-10V6z', 'M9 12l2 2 4-4.5'],
    plus: ['M12 5v14', 'M5 12h14'],
    scan: ['M4 8V5a1 1 0 0 1 1-1h3', 'M16 4h3a1 1 0 0 1 1 1v3', 'M20 16v3a1 1 0 0 1-1 1h-3', 'M8 20H5a1 1 0 0 1-1-1v-3', 'M7 12h10'],
    image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 3-3 4 4', 'M9 9.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z'],
    edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
    trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v6', 'M14 11v6'],
    undo: ['M9 7L4 12l5 5', 'M4 12h10a5 5 0 0 1 5 5v1'],
    'check-circle': ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M8 12.5l2.7 2.7L16 9.5'],
    'alert-circle': ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M12 7.5v5.5', 'M12 16.5h.01'],
    'alert-triangle': ['M12 3.5 22 20H2z', 'M12 9.5v5', 'M12 17.2h.01'],
    info: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M12 11v6', 'M12 7.5h.01'],
    refresh: ['M20 12a8 8 0 1 1-2.3-5.6', 'M20 4v5h-5'],
    download: ['M12 4v11', 'M8 11l4 4 4-4', 'M5 20h14'],
    close: ['M6 6l12 12', 'M18 6L6 18'],
    'chevron-left': ['M15 5l-7 7 7 7'],
    'chevron-right': ['M9 5l7 7-7 7'],
    tag: ['M20.6 13.4 12 22 2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z', 'M7 7h.01'],
    eye: ['M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
    'eye-off': ['M3 3l18 18', 'M10.6 6.1A9.9 9.9 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17 17 0 0 1-3.2 4', 'M6.5 7.6A17 17 0 0 0 2 12s3.5 6.5 10 6.5c1.3 0 2.5-.2 3.6-.5', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'],
    receipt: ['M6 3h12v18l-3-2-3 2-3-2-3 2z', 'M9 8h6', 'M9 12h6'],
    copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
    cloud: ['M7 18h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 18z'],
    lock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
    calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
    sparkles: ['M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z'],
    basket: ['M4 10h16l-1.6 9H5.6z', 'M8 10l2-6', 'M16 10l-2-6', 'M9.5 13.5v3', 'M14.5 13.5v3'],
    cup: ['M5 8h11v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z', 'M16 10h1.5a2.5 2.5 0 0 1 0 5H16', 'M4 21h13'],
    car: ['M4 15l1.8-5.5A2 2 0 0 1 7.7 8h8.6a2 2 0 0 1 1.9 1.5L20 15v4h-2.5v-1.5h-11V19H4z', 'M7.5 15h.01', 'M16.5 15h.01'],
    bolt: ['M13 2 4 14h6l-1 8 9-12h-6z'],
    bag: ['M6 8h12l1 13H5z', 'M9 8a3 3 0 0 1 6 0'],
    heart: ['M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z'],
    book: ['M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z', 'M8 7h7'],
    play: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M10 8.5l6 3.5-6 3.5z'],
    repeat: ['M4 11a7 7 0 0 1 12-4l2 2', 'M18 4v5h-5', 'M20 13a7 7 0 0 1-12 4l-2-2', 'M6 20v-5h5'],
    plane: ['M3 13l18-7-7 18-3-7z'],
    mic: ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3', 'M8 21h8'],
    split: ['M6 4v5a5 5 0 0 0 5 5h8', 'M6 20v-5', 'M16 11l3 3-3 3'],
    search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-4-4'],
    clock: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M12 7v5l3 2'],
    file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 12h6', 'M9 16h6']
  };

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function icon(name, cls) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (cls) svg.setAttribute('class', cls);
    const paths = ICONS[name] || ICONS.receipt;
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function setIcon(node, name) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
    node.appendChild(icon(name));
  }

  /* ----------------------------------------------------------- DOM helpers */
  function $(id) { return document.getElementById(id); }

  function appendChildren(node, kids) {
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false || kid === true) continue;
      if (kid instanceof Node) node.appendChild(kid);
      else node.appendChild(document.createTextNode(String(kid)));
    }
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const val = props[key];
        if (val === null || val === undefined || val === false) continue;
        if (key === 'class') node.className = val;
        else if (key === 'text') node.textContent = String(val);
        else if (key === 'on') {
          for (const evt of Object.keys(val)) node.addEventListener(evt, val[evt]);
        } else if (key === 'dataset') Object.assign(node.dataset, val);
        else if (key === 'style') {
          for (const sk of Object.keys(val)) {
            if (sk.indexOf('--') === 0) node.style.setProperty(sk, val[sk]);
            else node.style[sk] = val[sk];
          }
        } else if (key === 'attrs') {
          for (const a of Object.keys(val)) {
            const av = val[a];
            if (av === false || av === null || av === undefined) continue;
            node.setAttribute(a, av === true ? '' : String(av));
          }
        } else if (key === 'type' && (tag === 'input' || tag === 'button')) {
          node.setAttribute('type', String(val));
        } else if (key === 'href' || key === 'src') {
          node.setAttribute(key, String(val));
        } else if (key in node && key !== 'list' && key !== 'form') {
          try { node[key] = val; } catch (e) { node.setAttribute(key, String(val)); }
        } else {
          node.setAttribute(key, val === true ? '' : String(val));
        }
      }
    }
    appendChildren(node, children);
    return node;
  }

  function clear(node) { if (node) while (node.firstChild) node.removeChild(node.firstChild); }

  function chip(label, tone, iconName) {
    const el = h('span', { class: 'chip chip-' + tone }, iconName ? icon(iconName) : null, label);
    return el;
  }

  function emptyState(iconName, text, actionLabel, onAction) {
    return h('div', { class: 'empty-state' },
      h('span', { class: 'empty-icon' }, icon(iconName)),
      h('p', { text: text }),
      actionLabel ? h('button', { class: 'btn btn-secondary', type: 'button', on: { click: onAction } }, actionLabel) : null
    );
  }

  function uid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    } catch (e) { /* fall through */ }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function nowIso() { return new Date().toISOString(); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* ------------------------------------------------------- dates & format */
  function localDateToIso(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function isoToLocalDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2], da = +m[3];
    const d = new Date(y, mo - 1, da);
    if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null;
    return d;
  }
  function isValidIsoDate(iso) { return !!isoToLocalDate(iso); }
  function todayIso() { return localDateToIso(new Date()); }
  function currentMonthKey() { return todayIso().slice(0, 7); }

  function addMonthsKey(monthKey, delta) {
    const p = String(monthKey).split('-');
    const d = new Date(+p[0], +p[1] - 1 + delta, 1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }

  function monthLabel(monthKey) {
    const p = String(monthKey).split('-');
    if (p.length < 2) return String(monthKey);
    return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })
      .format(new Date(+p[0], +p[1] - 1, 1));
  }
  function shortMonthLabel(monthKey) {
    const p = String(monthKey).split('-');
    return new Intl.DateTimeFormat('en-GB', { month: 'short' })
      .format(new Date(+p[0], +p[1] - 1, 1));
  }

  function formatShortDate(iso, forceYear) {
    const d = isoToLocalDate(String(iso || '').slice(0, 10));
    if (!d) return String(iso || '');
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const opts = { day: 'numeric', month: 'short' };
    if (forceYear || !sameYear) opts.year = 'numeric';
    return new Intl.DateTimeFormat('en-GB', opts).format(d);
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
  }

  function formatWhen(iso) {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const diff = Date.now() - d.getTime();
    if (diff >= 0 && diff < 60000) return 'just now';
    if (diff >= 0 && diff < 3600000) return Math.floor(diff / 60000) + ' min ago';
    if (diff >= 0 && diff < 86400000) return Math.floor(diff / 3600000) + ' h ago';
    return formatDateTime(iso);
  }

  function formatMoney(amount, currency) {
    const n = Number(amount);
    const value = isFinite(n) ? n : 0;
    const cur = String(currency || '').toUpperCase();
    if (/^[A-Z]{3}$/.test(cur)) {
      try {
        return new Intl.NumberFormat('en-US', {
          style: 'currency', currency: cur, currencyDisplay: 'code'
        }).format(value);
      } catch (e) { /* fall through */ }
    }
    const num = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
    return (cur ? cur + ' ' : '') + num;
  }

  function formatNumber(value) {
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(value) || 0);
  }

  function currencyDigits(currency) {
    const cur = String(currency || '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) return 2;
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits;
    } catch (e) { return 2; }
  }

  /** Rounds to the currency's display precision (0 for BDT/JPY, 2 for USD). */
  function roundToCurrency(amount, currency) {
    const n = Number(amount);
    if (!isFinite(n)) return 0;
    const f = Math.pow(10, currencyDigits(currency));
    return Math.round((n + (n >= 0 ? 1 : -1) * Number.EPSILON) * f) / f;
  }

  /** Money with currency code, trimming trailing zeros (BDT 412, BDT 1,234.50). */
  function formatMoneyShort(amount, currency) {
    const n = Number(amount);
    const value = isFinite(n) ? n : 0;
    const cur = String(currency || '').toUpperCase();
    if (/^[A-Z]{3}$/.test(cur)) {
      try {
        return new Intl.NumberFormat('en-US', {
          style: 'currency', currency: cur, currencyDisplay: 'code',
          minimumFractionDigits: 0, maximumFractionDigits: 2
        }).format(value);
      } catch (e) { /* fall through */ }
    }
    const num = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);
    return (cur ? cur + ' ' : '') + num;
  }

  function formatPercent(pct) {
    const n = Math.abs(Number(pct) || 0);
    return (Math.round(n * 10) / 10) + '%';
  }

  function addDaysIso(iso, days) {
    const d = isoToLocalDate(String(iso || '').slice(0, 10));
    if (!d) return '';
    d.setDate(d.getDate() + Math.round(Number(days) || 0));
    return localDateToIso(d);
  }

  function daysBetweenIso(fromIso, toIso) {
    const a = isoToLocalDate(String(fromIso || '').slice(0, 10));
    const b = isoToLocalDate(String(toIso || '').slice(0, 10));
    if (!a || !b) return NaN;
    return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
  }

  function medianOf(values) {
    const nums = (values || []).map(Number).filter(function (v) { return isFinite(v); }).sort(function (a, b) { return a - b; });
    if (!nums.length) return NaN;
    const mid = Math.floor(nums.length / 2);
    return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  }

  function daysLeftInMonth(now) {
    const d = now || new Date();
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return Math.max(1, last - d.getDate() + 1);
  }

  /* --------------------------------------------- field normalization (client) */
  function matchCategory(raw) {
    const s = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase();
    if (!s) return '';
    for (const c of CATEGORIES) if (c.toLowerCase() === s) return c;
    return '';
  }
  function canonicalCategory(raw) { return matchCategory(raw) || 'Other'; }
  function categoryColor(cat) { return CATEGORY_COLORS[canonicalCategory(cat)] || CATEGORY_COLORS.Other; }
  function categoryIcon(cat) { return CATEGORY_ICONS[canonicalCategory(cat)] || 'receipt'; }

  function normalizeShopClient(value) {
    let s = String(value === null || value === undefined ? '' : value)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/\s+/g, ' ').trim();
    s = s.replace(/[\s.,;:!?\-\u2013\u2014_\u0964\u0965]+$/g, '').trim();
    if (s.length > 120) s = s.slice(0, 120).trim();
    return s;
  }

  function normalizeCurrencyClient(value) {
    const raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw) return '';
    const key = raw.toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
    const map = {
      '৳': 'BDT', 'টাকা': 'BDT', 'taka': 'BDT', 'tk': 'BDT', 'bdt': 'BDT',
      '₹': 'INR', 'rs': 'INR', 'inr': 'INR', '€': 'EUR', 'eur': 'EUR',
      '£': 'GBP', 'gbp': 'GBP', '¥': 'JPY', 'jpy': 'JPY', 'usd': 'USD',
      'cad': 'CAD', 'aud': 'AUD', 'sgd': 'SGD', 'myr': 'MYR', 'aed': 'AED',
      'sar': 'SAR', 'pkr': 'PKR', 'eur': 'EUR'
    };
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    const letters = raw.replace(/[^A-Za-z]/g, '').toUpperCase();
    if (/^[A-Z]{3}$/.test(letters)) return letters;
    if (raw.indexOf('৳') !== -1) return 'BDT';
    if (raw.indexOf('₹') !== -1) return 'INR';
    if (raw.indexOf('€') !== -1) return 'EUR';
    if (raw.indexOf('£') !== -1) return 'GBP';
    if (raw.indexOf('¥') !== -1) return 'JPY';
    if (raw.indexOf('$') !== -1) return 'UNKNOWN';
    return raw.slice(0, 8).toUpperCase();
  }

  function normalizePaymentClient(value) {
    const raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw) return '';
    for (const p of PAYMENT_METHODS) if (p.toLowerCase() === raw.toLowerCase()) return p;
    const k = raw.toLowerCase();
    if (/cash/.test(k)) return 'Cash';
    if (/(card|visa|mastercard|amex|pos)/.test(k)) return 'Card';
    if (/(wallet|bkash|nagad|rocket|upi|paytm|gpay|google pay|apple pay|mfs)/.test(k)) return 'Mobile Wallet';
    if (/(bank|transfer|neft|eft|wire|ach)/.test(k)) return 'Bank Transfer';
    return 'Other';
  }

  function normalizeItemsClient(value) {
    let s = String(value === null || value === undefined ? '' : value)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\r\n?/g, '\n').replace(/\n+/g, '; ');
    const out = [];
    for (const seg of s.split(';')) {
      const t = seg.replace(/\s+/g, ' ').trim();
      if (t) out.push(t.length > 200 ? t.slice(0, 200).trim() : t);
    }
    let joined = out.join('; ');
    if (joined.length > 2000) joined = joined.slice(0, 2000);
    return joined;
  }

  /** Returns { blank, valid, value } — mirrors the server amount parser. */
  function parseAmountClient(value) {
    if (value === null || value === undefined) return { blank: true, valid: true, value: null };
    if (typeof value === 'number') {
      if (!isFinite(value) || value < 0 || value > 1e12) return { blank: false, valid: false, value: null };
      return { blank: false, valid: true, value: Math.round(value * 100) / 100 };
    }
    let s = String(value).replace(/[\s\u00A0]/g, '').replace(/,/g, '');
    if (s === '') return { blank: true, valid: true, value: null };
    const re = /^(?:BDT|USD|EUR|GBP|INR|PKR|AED|SAR|MYR|SGD|JPY|CAD|AUD|THB|Tk\.?|Rs\.?|৳|₹|\$|€|£|¥)/i;
    for (let i = 0; i < 2; i++) {
      s = s.replace(re, '').replace(/(?:BDT|USD|EUR|GBP|INR|PKR|AED|SAR|MYR|SGD|JPY|CAD|AUD|THB|Tk\.?|Rs\.?|৳|₹|\$|€|£|¥)$/i, '');
    }
    if (!/^-?\d+(?:\.\d+)?$/.test(s)) return { blank: false, valid: false, value: null };
    const n = Number(s);
    if (!isFinite(n) || n < 0 || n > 1e12) return { blank: false, valid: false, value: null };
    return { blank: false, valid: true, value: Math.round(n * 100) / 100 };
  }

  /** Structured item-line normalization (mirrors the server's items[] shape). */
  function parseItemNumber(value, decimals) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') {
      if (!isFinite(value) || value < 0 || value > 1e12) return null;
      const f = Math.pow(10, decimals === undefined ? 2 : decimals);
      return Math.round(value * f) / f;
    }
    const p = parseAmountClient(value);
    if (p.valid && !p.blank) return p.value;
    return null;
  }

  function normalizeItemList(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const raw of value) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (out.length >= MAX_ITEMS_PER_RECEIPT) break;
      const rawName = raw.name === undefined || raw.name === null ? '' : raw.name;
      let name = String(rawName)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\u2060\uFEFF]/g, '')
        .replace(/\s+/g, ' ').trim();
      if (!name) continue;
      if (name.length > 120) name = name.slice(0, 120).trim();
      const rawUnit = raw.unit === undefined || raw.unit === null ? '' : raw.unit;
      const unit = String(rawUnit)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\u2060\uFEFF]/g, '')
        .replace(/\s+/g, ' ').trim().slice(0, 16);
      const qp = parseAmountClient(raw.quantity);
      const quantity = (qp.valid && !qp.blank && qp.value > 0) ? qp.value : 1;
      let unitPrice = parseItemNumber(raw.unitPrice, 4);
      let lineTotal = parseItemNumber(raw.lineTotal, 2);
      if (unitPrice === null && lineTotal !== null && quantity > 0) {
        unitPrice = Math.round((lineTotal / quantity) * 10000) / 10000;
      }
      if (lineTotal === null && unitPrice !== null) lineTotal = round2(unitPrice * quantity);
      out.push({ name: name, quantity: quantity, unit: unit, unitPrice: unitPrice, lineTotal: lineTotal });
    }
    return out;
  }

  /** Grouping key for price history: lowercase, trimmed, whitespace collapsed; size tokens stay. */
  function itemKey(name) {
    return String(name === null || name === undefined ? '' : name).replace(/\s+/g, ' ').trim().toLowerCase();
  }

  /** Normalized merchant key (letters, numbers, single spaces, lowercase). */
  function shopKey(name) {
    return String(name === null || name === undefined ? '' : name).toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  }

  function itemCompareKey(items) {
    return JSON.stringify(normalizeItemList(items).map(function (it) {
      return [it.name, it.quantity, it.unit, it.unitPrice];
    }));
  }

  /* ---- v2 splits: [{ category, amount, items }] — amounts must sum to Total_Amount (±0.01) ---- */
  function normalizeSplitList(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const raw of value) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (out.length >= MAX_SPLITS_PER_RECEIPT) break;
      const rawCat = raw.category === undefined || raw.category === null ? '' : String(raw.category).trim();
      if (!rawCat) continue;
      const amt = parseAmountClient(raw.amount);
      if (!amt.valid || amt.blank || !(amt.value > 0)) continue;
      const itemsText = String(raw.items === undefined || raw.items === null ? '' : raw.items)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/\s+/g, ' ').trim().slice(0, 300);
      out.push({ category: matchCategory(rawCat) || canonicalCategory(rawCat), amount: round2(amt.value), items: itemsText });
    }
    return out;
  }

  function splitCompareKey(splits) {
    return JSON.stringify(normalizeSplitList(splits).map(function (sp) {
      return [sp.category, sp.amount, sp.items];
    }));
  }

  function splitSum(splits) {
    let sum = 0;
    for (const sp of normalizeSplitList(splits)) sum += sp.amount;
    return round2(sum);
  }

  function splitsBalanced(splits, total) {
    const list = normalizeSplitList(splits);
    if (!list.length) return true;
    const t = Number(total);
    if (total === null || total === undefined || total === '' || !isFinite(t)) return false;
    return Math.abs(splitSum(list) - round2(t)) <= SPLIT_SUM_TOLERANCE + 1e-9;
  }

  /** Returns [{category, amount, items}] — split parts when present, else the parent category. */
  function rowSplitParts(row) {
    const splits = normalizeSplitList(rowFields(row).splits);
    if (splits.length) return splits;
    return [{ category: canonicalCategory(rowFields(row).Category), amount: rowTotal(row), items: '' }];
  }

  function makeSoftKeyClient(fields) {
    const datePart = String(fields && fields.Date || '').trim();
    const shopPart = String(fields && fields.Shop_Name || '').toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
    const total = parseAmountClient(fields ? fields.Total_Amount : null);
    if (!datePart || !shopPart || total.blank || !total.valid) return '';
    return datePart + '|' + shopPart + '|' + total.value.toFixed(2);
  }

  function blankFields() {
    return {
      Date: '', Shop_Name: '', Category: '', Currency: '', Subtotal: null, Tax: null,
      Total_Amount: null, Payment_Method: '', Items_Summary: '', Warranty_Until: null, items: [], splits: []
    };
  }

  function fieldsFromData(data) {
    const src = data || {};
    const total = parseAmountClient(src.Total_Amount);
    const sub = parseAmountClient(src.Subtotal);
    const tax = parseAmountClient(src.Tax);
    return {
      Date: isValidIsoDate(String(src.Date || '')) ? String(src.Date) : '',
      Shop_Name: String(src.Shop_Name || ''),
      Category: matchCategory(src.Category),
      Currency: String(src.Currency || ''),
      Subtotal: sub.valid && !sub.blank ? sub.value : null,
      Tax: tax.valid && !tax.blank ? tax.value : null,
      Total_Amount: total.valid && !total.blank ? total.value : null,
      Payment_Method: normalizePaymentClient(src.Payment_Method),
      Items_Summary: String(src.Items_Summary || ''),
      Warranty_Until: isValidIsoDate(String(src.Warranty_Until || '')) ? String(src.Warranty_Until) : null,
      items: normalizeItemList(src.items),
      splits: normalizeSplitList(src.splits)
    };
  }

  function mergeFields(base, patch) {
    const out = Object.assign({}, base);
    for (const k of Object.keys(patch || {})) out[k] = patch[k];
    return out;
  }

  /* ------------------------------------------------------------ IndexedDB */
  let dbPromise = null;

  function storageError(cause) {
    const err = new Error('Storage unavailable');
    err.code = 'STORAGE';
    err.cause = cause;
    return err;
  }

  function openDbInternal() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(storageError(new Error('IndexedDB missing'))); return; }
      let req;
      try { req = window.indexedDB.open(DB_NAME, DB_VERSION); }
      catch (e) { reject(storageError(e)); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('queue')) {
          const q = db.createObjectStore('queue', { keyPath: 'id' });
          q.createIndex('by_status', 'status', { unique: false });
          q.createIndex('by_nextAttemptAt', 'nextAttemptAt', { unique: false });
          q.createIndex('by_createdAt', 'createdAt', { unique: false });
          q.createIndex('by_imageHash', 'imageHash', { unique: false });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('cache')) {
          const c = db.createObjectStore('cache', { keyPath: 'receiptId' });
          c.createIndex('by_date', 'fields.Date', { unique: false });
          c.createIndex('by_status', 'fields.Status', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { try { db.close(); } catch (e) { /* ignore */ } };
        resolve(db);
      };
      req.onerror = () => reject(storageError(req.error || new Error('Could not open database')));
      req.onblocked = () => reject(storageError(new Error('Database blocked by another tab')));
    });
  }

  function openDb() {
    if (!dbPromise) {
      dbPromise = openDbInternal().catch((err) => { dbPromise = null; throw err; });
    }
    return dbPromise;
  }

  async function dbGet(store, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const rq = tx.objectStore(store).get(key);
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error || new Error('Read failed'));
    });
  }

  async function dbGetAll(store) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const rq = tx.objectStore(store).getAll();
      rq.onsuccess = () => resolve(rq.result || []);
      rq.onerror = () => reject(rq.error || new Error('Read failed'));
    });
  }

  async function dbPut(store, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(store, 'readwrite'); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error || new Error('Write failed'));
      tx.onabort = () => reject(tx.error || new Error('Write aborted'));
      try { tx.objectStore(store).put(value); } catch (e) { reject(e); }
    });
  }

  async function dbDelete(store, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(store, 'readwrite'); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('Delete failed'));
      tx.onabort = () => reject(tx.error || new Error('Delete aborted'));
      try { tx.objectStore(store).delete(key); } catch (e) { reject(e); }
    });
  }

  async function dbClearAll(store) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('Clear failed'));
      tx.objectStore(store).clear();
    });
  }

  /* ------------------------------------------------------- app state/settings */
  const settings = {
    backendUrl: '', appToken: '', monthlyBudget: 0, baseCurrency: '',
    maskBeforeUpload: false, maskOnExport: true, lastSyncAt: '', lastStatus: null
  };

  const state = {
    cache: [],
    queue: [],
    route: 'home',
    queueFilter: 'all',
    analytics: { range: 'monthly', category: 'all', selectedKey: null },
    editor: null,
    sheet: null,
    offline: !navigator.onLine,
    conn: null,            // { state: 'connected' | 'error', code, message, data, at }
    testing: false,
    installPrompt: null,
    swRegistration: null,
    swWaiting: null,
    lastDayKey: '',
    warrantyUi: { query: '', group: 'all' },
    voice: { active: false },
    audit: { mode: 'month', category: 'all' }
  };

  function isConfigured() {
    return !!(settings.backendUrl && settings.appToken);
  }

  function round2(n) {
    const x = Number(n);
    if (!isFinite(x)) return 0;
    return Math.round((x + (x >= 0 ? 1 : -1) * Number.EPSILON) * 100) / 100;
  }

  function toFiniteNumber(v) {
    const n = typeof v === 'number' ? v : Number(v);
    return isFinite(n) ? n : NaN;
  }

  async function loadSettingsFromDb() {
    let rows = [];
    try { rows = await dbGetAll('settings'); } catch (e) { rows = []; }
    const map = {};
    for (const row of rows) if (row && typeof row.key === 'string') map[row.key] = row.value;
    settings.backendUrl = typeof map.backendUrl === 'string' ? map.backendUrl : '';
    settings.appToken = typeof map.appToken === 'string' ? map.appToken : '';
    settings.monthlyBudget = isFinite(Number(map.monthlyBudget)) && Number(map.monthlyBudget) > 0 ? Number(map.monthlyBudget) : 0;
    settings.baseCurrency = typeof map.baseCurrency === 'string' ? map.baseCurrency.toUpperCase() : '';
    settings.maskBeforeUpload = map.maskBeforeUpload === true;
    // v2: masking on exports defaults ON until the user explicitly turns it off.
    settings.maskOnExport = map.maskOnExport === undefined ? true : map.maskOnExport === true;
    settings.lastSyncAt = typeof map.lastSyncAt === 'string' ? map.lastSyncAt : '';
    const ls = map.lastStatus;
    if (ls && typeof ls === 'object' && ls.data && typeof ls.data === 'object') {
      settings.lastStatus = ls;
      state.conn = { state: 'connected', data: ls.data, at: ls.checkedAt || null, code: null, message: '' };
    } else if (ls && typeof ls === 'object') {
      settings.lastStatus = { data: ls, checkedAt: ls.serverTime || null };
      state.conn = { state: 'connected', data: ls, at: ls.serverTime || null, code: null, message: '' };
    } else {
      settings.lastStatus = null;
    }
  }

  async function saveSetting(key, value) {
    settings[key] = value;
    await dbPut('settings', { key: key, value: value });
  }

  async function refreshData() {
    try {
      const results = await Promise.all([dbGetAll('cache'), dbGetAll('queue')]);
      state.cache = results[0] || [];
      state.queue = (results[1] || []).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    } catch (e) {
      toast('error', ERROR_COPY.STORAGE);
    }
  }

  /* --------------------------------------------------------- derived numbers */
  function rowFields(row) { return (row && row.fields) || {}; }
  function rowStatus(row) { return String(rowFields(row).Status || '').toLowerCase(); }
  function rowTotal(row) {
    const n = Number(rowFields(row).Total_Amount);
    return isFinite(n) ? n : 0;
  }
  function countedReceipt(row, currency) {
    if (!row) return false;
    if (rowStatus(row) === 'duplicate') return false;
    const cur = String(rowFields(row).Currency || '').toUpperCase();
    return !!currency && cur === currency;
  }
  function dominantCurrency(rows) {
    const counts = new Map();
    for (const r of rows || []) {
      if (rowStatus(r) === 'duplicate') continue;
      const c = String(rowFields(r).Currency || '').toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) continue;
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    let best = '', bestN = 0;
    for (const pair of counts) {
      if (pair[1] > bestN || (pair[1] === bestN && pair[0] < best)) { best = pair[0]; bestN = pair[1]; }
    }
    return best;
  }
  function effectiveCurrency() {
    return settings.baseCurrency || dominantCurrency(state.cache);
  }

  function computeBudgetSummary() {
    const base = effectiveCurrency();
    const monthKey = currentMonthKey();
    const today = todayIso();
    let spend = 0;
    const byCategory = new Map();
    for (const row of state.cache) {
      if (!countedReceipt(row, base)) continue;
      const f = rowFields(row);
      const dateStr = String(f.Date || '').slice(0, 10);
      if (dateStr.slice(0, 7) !== monthKey) continue;
      if (dateStr > today) continue; // future-dated receipts never count toward runway
      const amt = rowTotal(row);
      if (!(amt > 0)) continue;
      spend += amt;
      // v2: split receipts attribute each split amount to its category; the parent total counts once.
      for (const part of rowSplitParts(row)) {
        if (!(part.amount > 0)) continue;
        byCategory.set(part.category, round2((byCategory.get(part.category) || 0) + part.amount));
      }
    }
    spend = round2(spend);
    const budget = Number(settings.monthlyBudget) > 0 ? Number(settings.monthlyBudget) : 0;
    const remaining = round2(budget - spend);
    const ratio = budget > 0 ? spend / budget : 0;
    const level = ratio >= 1 ? 'danger' : ratio >= 0.75 ? 'warning' : 'success';
    const label = level === 'danger' ? 'Over budget' : level === 'warning' ? 'Getting close' : 'On track';
    const daysLeft = daysLeftInMonth();
    const overBudget = budget > 0 && remaining < 0;
    const safeToSpend = budget > 0 ? roundToCurrency(Math.max(0, remaining) / daysLeft, base) : 0;
    return {
      base: base, monthKey: monthKey, today: today, spend: spend, budget: budget, remaining: remaining,
      ratio: ratio, level: level, label: label, byCategory: byCategory,
      daysLeft: daysLeft, overBudget: overBudget, safeToSpend: safeToSpend
    };
  }

  /** Contribution of one receipt to this month's runway (0 when excluded). */
  function runwayContributionOf(fields, status, base, monthKey, today) {
    if (!fields) return 0;
    if (String(status || '').toLowerCase() === 'duplicate') return 0;
    if (!base) return 0;
    if (String(fields.Currency || '').toUpperCase() !== base) return 0;
    const dateStr = String(fields.Date || '').slice(0, 10);
    if (!isValidIsoDate(dateStr)) return 0;
    if (dateStr.slice(0, 7) !== monthKey || dateStr > today) return 0;
    const amt = Number(fields.Total_Amount);
    if (!(amt > 0)) return 0;
    return round2(amt);
  }

  function donutSlices(byCategory) {
    const entries = [];
    for (const pair of byCategory) {
      if (pair[1] > 0) entries.push({ name: pair[0], amount: pair[1], color: categoryColor(pair[0]), clickable: true });
    }
    entries.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    if (entries.length <= 4) return entries;
    const top = entries.slice(0, 4);
    let rest = 0;
    for (const e of entries.slice(4)) rest += e.amount;
    if (rest > 0) top.push({ name: 'Other', amount: round2(rest), color: CATEGORY_COLORS.Other, clickable: false, isRest: true });
    return top;
  }

  function startOfWeek(d) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dow = (x.getDay() + 6) % 7; // Monday = 0
    x.setDate(x.getDate() - dow);
    return x;
  }

  function buildMonthlyBuckets() {
    const cur = currentMonthKey();
    const out = [];
    for (let i = 5; i >= 0; i--) {
      const key = addMonthsKey(cur, -i);
      out.push({ key: key, label: shortMonthLabel(key), title: monthLabel(key), startIso: key + '-01', endIso: key + '-31' });
    }
    return out;
  }

  function buildWeeklyBuckets() {
    const thisWeek = startOfWeek(new Date());
    const out = [];
    for (let i = 7; i >= 0; i--) {
      const start = new Date(thisWeek.getFullYear(), thisWeek.getMonth(), thisWeek.getDate() - i * 7);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      const startIso = localDateToIso(start), endIso = localDateToIso(end);
      out.push({
        key: startIso,
        label: String(start.getDate()),
        title: 'Week of ' + formatShortDate(startIso, true) + ' – ' + formatShortDate(endIso, true),
        start: start, end: end
      });
    }
    return out;
  }

  function computeAnalytics() {
    const range = state.analytics.range === 'weekly' ? 'weekly' : 'monthly';
    const currency = effectiveCurrency();
    const buckets = range === 'monthly' ? buildMonthlyBuckets() : buildWeeklyBuckets();
    const counted = state.cache.filter((r) => countedReceipt(r, currency));
    const present = new Map(); // category -> amount within the chart period
    const values = buckets.map(() => 0);

    function inPeriodAndAdd(dateStr, cat, amount, add) {
      if (!dateStr) return false;
      if (range === 'monthly') {
        const mk = String(dateStr).slice(0, 7);
        const idx = buckets.findIndex((b) => b.key === mk);
        if (idx === -1) return false;
        if (add) { values[idx] += amount; present.set(cat, (present.get(cat) || 0) + amount); }
        return true;
      }
      const d = isoToLocalDate(String(dateStr).slice(0, 10));
      if (!d) return false;
      const t = d.getTime();
      for (let i = 0; i < buckets.length; i++) {
        if (t >= buckets[i].start.getTime() && t <= buckets[i].end.getTime()) {
          if (add) { values[i] += amount; present.set(cat, (present.get(cat) || 0) + amount); }
          return true;
        }
      }
      return false;
    }

    // Categories available in the range (respecting the current range, not the category filter).
    // v2: a receipt with splits contributes each split category; its parent Category is excluded.
    for (const row of counted) {
      const dateStr = String(rowFields(row).Date || '');
      for (const part of rowSplitParts(row)) inPeriodAndAdd(dateStr, part.category, 0, true);
    }
    const categories = Array.from(present.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map((p) => p[0]);

    let category = state.analytics.category;
    if (category !== 'all' && CATEGORIES.indexOf(category) === -1) category = 'all';
    state.analytics.category = category;

    const series = buckets.map((b, i) => ({
      key: b.key, label: b.label, title: b.title,
      value: 0, hasValue: false
    }));
    let total = 0;
    for (const row of counted) {
      const f = rowFields(row);
      const parts = rowSplitParts(row);
      let amt;
      if (category === 'all') {
        amt = rowTotal(row); // parent Total_Amount counts once (split receipts unchanged)
      } else {
        amt = 0;
        for (const part of parts) if (part.category === category) amt += part.amount;
        amt = round2(amt);
        if (!(amt > 0)) continue;
      }
      const dateStr = String(f.Date || '');
      let idx = -1;
      if (range === 'monthly') {
        idx = buckets.findIndex((b) => b.key === dateStr.slice(0, 7));
      } else {
        const d = isoToLocalDate(dateStr.slice(0, 10));
        if (d) {
          const t = d.getTime();
          idx = buckets.findIndex((b) => t >= b.start.getTime() && t <= b.end.getTime());
        }
      }
      if (idx === -1) continue;
      if (!(amt > 0)) continue;
      series[idx].value += amt;
      series[idx].hasValue = true;
      total += amt;
    }
    for (const s of series) s.value = round2(s.value);
    total = round2(total);

    let selectedKey = state.analytics.selectedKey;
    if (!series.some((s) => s.key === selectedKey)) selectedKey = series[series.length - 1].key;
    state.analytics.selectedKey = selectedKey;

    const periodLabel = range === 'monthly'
      ? monthLabel(buckets[0].key) + ' – ' + monthLabel(buckets[buckets.length - 1].key)
      : 'Week of ' + formatShortDate(buckets[0].key, true) + ' – ' + formatShortDate(localDateToIso(buckets[buckets.length - 1].end), true);

    return {
      range: range, currency: currency, buckets: series, categories: categories,
      category: category, total: total, selectedKey: selectedKey,
      periodLabel: periodLabel, hasAny: series.some((s) => s.hasValue)
    };
  }

  /* --------------------------------------------- v1.5 insights: leaks & prices */
  function analyticsBounds(a) {
    const buckets = (a && a.buckets) || [];
    if (!buckets.length) return { start: '', end: '' };
    const first = String(buckets[0].key || '');
    const last = String(buckets[buckets.length - 1].key || '');
    if (a.range === 'weekly') return { start: first, end: addDaysIso(last, 6) };
    return { start: first + '-01', end: last + '-31' };
  }

  /** Counted base-currency receipts inside the period + category pill filter. */
  function insightReceipts(bounds, category) {
    const base = effectiveCurrency();
    const today = todayIso();
    const out = [];
    for (const row of state.cache) {
      if (!countedReceipt(row, base)) continue;
      const f = rowFields(row);
      const dateStr = String(f.Date || '').slice(0, 10);
      if (!isValidIsoDate(dateStr)) continue;
      if (dateStr > today) continue; // future-dated receipts never count
      if (bounds && (dateStr < bounds.start || dateStr > bounds.end)) continue;
      let cat = canonicalCategory(f.Category);
      if (category && category !== 'all') {
        // A split receipt matches a category when any split part is in it.
        const parts = rowSplitParts(row);
        if (!parts.some(function (p) { return p.category === category; })) continue;
        cat = category;
      }
      const amt = Number(f.Total_Amount);
      out.push({
        row: row, fields: f, id: row.receiptId, date: dateStr,
        shop: String(f.Shop_Name || '').trim(), shopK: shopKey(f.Shop_Name),
        amount: isFinite(amt) ? amt : 0, category: cat, currency: base
      });
    }
    out.sort(function (x, y) {
      if (x.date !== y.date) return x.date < y.date ? -1 : 1;
      return String(x.id).localeCompare(String(y.id));
    });
    return out;
  }

  /**
   * Recurring detection: same normalized merchant + amount within ±2%, at least
   * 3 charges, every gap within 28–35 days (monthly) or 6–8 days (weekly).
   */
  function detectRecurringLeaks(receipts) {
    const byShop = new Map();
    for (const r of receipts) {
      if (!r.shopK || !(r.amount > 0)) continue;
      if (!byShop.has(r.shopK)) byShop.set(r.shopK, []);
      byShop.get(r.shopK).push(r);
    }
    const cards = [];
    for (const entry of byShop) {
      const sk = entry[0], list = entry[1];
      list.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return String(a.id).localeCompare(String(b.id));
      });
      const clusters = [];
      for (const r of list) {
        let target = null;
        let bestDiff = Infinity;
        for (const c of clusters) {
          const anchor = c[c.length - 1].amount;
          const diff = Math.abs(r.amount - anchor);
          if (diff <= LEAK_RECUR_AMOUNT_TOLERANCE * anchor + 1e-9 && diff < bestDiff) {
            bestDiff = diff;
            target = c;
          }
        }
        if (target) target.push(r);
        else clusters.push([r]);
      }
      for (const c of clusters) {
        if (c.length < LEAK_RECUR_MIN_COUNT) continue;
        const gaps = [];
        let validGaps = true;
        for (let i = 1; i < c.length; i++) {
          const g = daysBetweenIso(c[i - 1].date, c[i].date);
          if (!(g > 0)) { validGaps = false; break; }
          gaps.push(g);
        }
        if (!validGaps || !gaps.length) continue;
        const monthly = gaps.every(function (g) { return g >= LEAK_MONTHLY_GAP_MIN && g <= LEAK_MONTHLY_GAP_MAX; });
        const weekly = !monthly && gaps.every(function (g) { return g >= LEAK_WEEKLY_GAP_MIN && g <= LEAK_WEEKLY_GAP_MAX; });
        if (!monthly && !weekly) continue;
        const cadence = monthly ? 'monthly' : 'weekly';
        const gapMedian = medianOf(gaps);
        const last = c[c.length - 1], prev = c[c.length - 2];
        const priceDelta = round2(last.amount - prev.amount);
        const pricePct = prev.amount > 0 ? round2(((last.amount - prev.amount) / prev.amount) * 100) : 0;
        cards.push({
          kind: 'recurring', shopKey: sk, shop: last.shop || 'Merchant',
          cadence: cadence, cadenceLabel: monthly ? 'month' : 'week',
          expectedAmount: last.amount, previousAmount: prev.amount,
          priceDelta: priceDelta, pricePct: pricePct,
          nextDate: addDaysIso(last.date, gapMedian), lastDate: last.date,
          count: c.length, category: last.category, currency: last.currency,
          receiptIds: c.map(function (x) { return x.id; }), receipts: c
        });
      }
    }
    cards.sort(function (a, b) {
      if (a.nextDate !== b.nextDate) return a.nextDate < b.nextDate ? -1 : 1;
      return String(a.shop).localeCompare(String(b.shop));
    });
    return cards;
  }

  /**
   * Overprice anomaly: same merchant + normalized item, latest unit price vs
   * the trailing median of up to 3 earlier purchases; flag when > 10% higher.
   */
  function detectOverpriceLeaks(receipts) {
    const groups = new Map();
    for (const r of receipts) {
      if (!r.shopK) continue;
      const items = normalizeItemList(r.fields.items);
      for (const it of items) {
        if (it.unitPrice === null || it.unitPrice === undefined || !isFinite(it.unitPrice) || it.unitPrice <= 0) continue;
        const key = r.shopK + '\u0001' + itemKey(it.name);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({
          receiptId: r.id, date: r.date, shop: r.shop, shopK: r.shopK, category: r.category,
          currency: r.currency, name: it.name, quantity: it.quantity, unit: it.unit || '',
          unitPrice: it.unitPrice, lineTotal: it.lineTotal
        });
      }
    }
    const cards = [];
    for (const entry of groups) {
      const key = entry[0], list = entry[1];
      if (list.length < LEAK_OVERPRICE_MIN_PURCHASES) continue;
      list.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return String(a.receiptId).localeCompare(String(b.receiptId));
      });
      const latest = list[list.length - 1];
      const prior = list.slice(0, -1).slice(-LEAK_OVERPRICE_TRAILING_WINDOW);
      const usual = medianOf(prior.map(function (p) { return p.unitPrice; }));
      if (!(usual > 0)) continue;
      const pctExact = (latest.unitPrice - usual) / usual;
      if (!(pctExact > LEAK_OVERPRICE_THRESHOLD)) continue;
      cards.push({
        kind: 'overprice', key: key, shopKey: latest.shopK, shop: latest.shop,
        itemKey: itemKey(latest.name), name: latest.name, unit: latest.unit,
        category: latest.category, currency: latest.currency,
        latestPrice: latest.unitPrice, usualPrice: round2(usual),
        pct: Math.round(pctExact * 1000) / 10, pctExact: pctExact,
        spikeDate: latest.date, receiptId: latest.receiptId, purchases: list
      });
    }
    cards.sort(function (a, b) {
      if (b.pctExact !== a.pctExact) return b.pctExact - a.pctExact;
      return String(a.name).localeCompare(String(b.name));
    });
    return cards;
  }

  /** Per-item price history grouped by normalized item key (size tokens kept). */
  function computePriceHistory(receipts) {
    const map = new Map();
    for (const r of receipts) {
      const items = normalizeItemList(r.fields.items);
      for (const it of items) {
        if (it.unitPrice === null || it.unitPrice === undefined || !isFinite(it.unitPrice) || it.unitPrice <= 0) continue;
        const key = itemKey(it.name);
        if (!key) continue;
        if (!map.has(key)) map.set(key, { key: key, units: new Set(), purchases: [] });
        const entry = map.get(key);
        if (it.unit) entry.units.add(it.unit);
        entry.purchases.push({
          receiptId: r.id, date: r.date, shop: r.shop, shopK: r.shopK, category: r.category,
          currency: r.currency, name: it.name, quantity: it.quantity, unit: it.unit || '',
          unitPrice: it.unitPrice, lineTotal: it.lineTotal
        });
      }
    }
    const out = [];
    for (const entry of map.values()) {
      entry.purchases.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return String(a.receiptId).localeCompare(String(b.receiptId));
      });
      const n = entry.purchases.length;
      const last = entry.purchases[n - 1];
      const prev = n > 1 ? entry.purchases[n - 2] : null;
      const delta = prev ? round2(last.unitPrice - prev.unitPrice) : null;
      const deltaPct = prev && prev.unitPrice > 0 ? round2(((last.unitPrice - prev.unitPrice) / prev.unitPrice) * 100) : null;
      const merchants = [];
      const seen = new Set();
      for (const p of entry.purchases) {
        if (!p.shop || seen.has(p.shopK)) continue;
        seen.add(p.shopK);
        merchants.push(p.shop);
      }
      const unitList = Array.from(entry.units);
      out.push({
        key: entry.key, name: last.name, unit: last.unit || (unitList.length === 1 ? unitList[0] : ''),
        purchases: entry.purchases, count: n, lastPrice: last.unitPrice, lastDate: last.date,
        lastShop: last.shop, previousPrice: prev ? prev.unitPrice : null,
        delta: delta, deltaPct: deltaPct, merchants: merchants,
        currency: last.currency, category: last.category,
        receiptIds: Array.from(new Set(entry.purchases.map(function (p) { return p.receiptId; })))
      });
    }
    out.sort(function (a, b) {
      const ac = a.count >= 2 ? 1 : 0, bc = b.count >= 2 ? 1 : 0;
      if (ac !== bc) return bc - ac;
      if (a.lastDate !== b.lastDate) return a.lastDate < b.lastDate ? 1 : -1;
      return String(a.name).localeCompare(String(b.name));
    });
    return out;
  }

  function computeInsights(a) {
    const bounds = analyticsBounds(a);
    const receipts = insightReceipts(bounds, a && a.category);
    return {
      bounds: bounds,
      receipts: receipts,
      recurring: detectRecurringLeaks(receipts),
      overprice: detectOverpriceLeaks(receipts),
      priceHistory: computePriceHistory(receipts)
    };
  }

  /* ------------------------------------------------------------------ toasts */
  const recentToasts = new Map();

  function toast(tone, message, opts) {
    opts = opts || {};
    const region = $('toastRegion');
    if (!region) return function () {};
    const key = tone + '|' + message;
    const now = Date.now();
    if (recentToasts.get(key) && now - recentToasts.get(key) < 1400) return function () {};
    recentToasts.set(key, now);
    const iconName = tone === 'success' ? 'check-circle'
      : tone === 'error' ? 'alert-circle'
      : tone === 'warning' ? 'alert-triangle' : 'info';
    let dismissed = false;
    let timer = null;
    const node = h('div', { class: 'toast toast-' + (tone || 'info'), role: tone === 'error' ? 'alert' : 'status' },
      h('span', { class: 'toast-icon' }, icon(iconName)),
      h('span', { class: 'toast-msg', text: message })
    );
    function dismiss(ranAction) {
      if (dismissed) return;
      dismissed = true;
      if (timer) clearTimeout(timer);
      if (node.parentNode) node.parentNode.removeChild(node);
      if (!ranAction && typeof opts.onDismiss === 'function') {
        try { opts.onDismiss(); } catch (e) { /* ignore */ }
      }
    }
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      node.appendChild(h('button', {
        class: 'toast-action', type: 'button',
        on: { click: function () { const fn = opts.onAction; dismiss(true); try { fn(); } catch (e) { /* ignore */ } } }
      }, opts.actionLabel));
    }
    region.appendChild(node);
    while (region.children.length > 3) region.removeChild(region.firstChild);
    const ms = typeof opts.duration === 'number' ? opts.duration : (opts.actionLabel ? 8000 : 4200);
    timer = setTimeout(function () { dismiss(false); }, ms);
    return function () { dismiss(false); };
  }

  /* ------------------------------------------------------------------ sheets */
  function openSheet(opts) {
    opts = opts || {};
    if (state.sheet) { closeSheet(true); releaseCaptureBusy(); }
    const lastFocus = document.activeElement;
    state.sheet = { onClose: opts.onClose || null, lastFocus: lastFocus };
    $('sheetTitle').textContent = opts.title || '';
    const body = $('sheetBody');
    clear(body);
    appendChildren(body, [opts.body || null]);
    $('sheetRoot').hidden = false;
    document.body.classList.add('sheet-open');
    const sheet = $('sheetRoot').querySelector('.sheet');
    if (sheet) sheet.scrollTop = 0;
    const focusTarget = opts.initialFocus || $('sheetCloseBtn');
    if (focusTarget && typeof focusTarget.focus === 'function') {
      setTimeout(function () { try { if (state.sheet) focusTarget.focus(); } catch (e) { /* ignore */ } }, 20);
    }
  }

  function closeSheet(silent) {
    const s = state.sheet;
    if (!s) return;
    state.sheet = null;
    $('sheetRoot').hidden = true;
    document.body.classList.remove('sheet-open');
    clear($('sheetBody'));
    $('sheetTitle').textContent = '';
    if (!silent && typeof s.onClose === 'function') {
      try { s.onClose(); } catch (e) { /* ignore */ }
    }
    if (!silent && s.lastFocus && typeof s.lastFocus.focus === 'function' && document.contains(s.lastFocus)) {
      try { s.lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function confirmSheet(opts) {
    return new Promise(function (resolve) {
      let resolved = false;
      function finish(val) { if (!resolved) { resolved = true; resolve(val); } }
      const cancelBtn = h('button', {
        class: 'btn btn-ghost', type: 'button',
        on: { click: function () { closeSheet(true); finish(false); restoreFocus(opts); } }
      }, opts.cancelLabel || 'Cancel');
      const okBtn = h('button', {
        class: 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary'), type: 'button', id: 'sheetConfirmOk',
        on: { click: function () { closeSheet(true); finish(true); restoreFocus(opts); } }
      }, opts.confirmLabel || 'Confirm');
      openSheet({
        title: opts.title || 'Are you sure?',
        onClose: function () { finish(false); },
        body: [
          h('p', { text: opts.message || '' }),
          h('div', { class: 'sheet-actions' }, cancelBtn, okBtn)
        ],
        initialFocus: cancelBtn
      });
    });
  }

  function restoreFocus(opts) {
    if (opts && opts.returnFocus && document.contains(opts.returnFocus)) {
      try { opts.returnFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  /* --------------------------------------------------------- offline banner */
  function queuedCount() {
    let n = 0;
    for (const it of state.queue) if (it && (it.status === 'queued' || it.status === 'syncing')) n++;
    return n;
  }
  function failedCount() {
    let n = 0;
    for (const it of state.queue) if (it && it.status === 'failed') n++;
    return n;
  }
  function reviewCount() {
    let n = 0;
    for (const it of state.queue) if (it && it.status === 'needs_review') n++;
    return n;
  }

  function renderOfflineBanner(el) {
    if (!el) return;
    clear(el);
    if (state.offline) {
      const n = queuedCount();
      let text = 'Offline — captures are saved on this device and will sync when you are back online.';
      if (n > 0) text = 'Offline — ' + n + ' waiting to sync. Captures are saved on this device and will send when you are back online.';
      appendChildren(el, [icon('cloud'), h('span', { text: text })]);
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  }


  /* ------------------------------------------------------- status chip helpers */
  function statusChip(status) {
    const s = String(status || 'verified').toLowerCase();
    if (s === 'duplicate') return chip('Duplicate', 'danger', 'copy');
    if (s === 'needs_review') return chip('Needs review', 'warning', 'alert-circle');
    return chip('Verified', 'success', 'check-circle');
  }

  function pendingChip(item) {
    if (item.status === 'syncing') {
      return h('span', { class: 'chip chip-primary' }, h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), 'Syncing');
    }
    if (item.status === 'failed') return chip('Failed', 'danger', 'alert-circle');
    if (item.pendingOp === 'update' || item.pendingOp === 'delete') return chip('Saving', 'neutral', 'cloud');
    return chip('Queued', 'neutral', 'cloud');
  }

  function greetingForNow() {
    const hr = new Date().getHours();
    if (hr < 12) return 'Good morning';
    if (hr < 17) return 'Good afternoon';
    return 'Good evening';
  }

  /* ------------------------------------------------------------ budget sheet */
  function openBudgetSheet() {
    const budgetInput = h('input', {
      id: 'budgetSheetInput', type: 'text', inputmode: 'decimal', autocomplete: 'off',
      placeholder: 'e.g. 30000', attrs: { 'aria-describedby': 'budgetSheetError' }
    });
    budgetInput.value = settings.monthlyBudget > 0 ? String(settings.monthlyBudget) : '';
    const currencyInput = h('input', {
      id: 'currencySheetInput', type: 'text', list: 'currencyList', maxlength: '8',
      autocomplete: 'off', autocapitalize: 'characters', placeholder: 'BDT',
      attrs: { 'aria-describedby': 'currencySheetError' }
    });
    currencyInput.value = settings.baseCurrency || dominantCurrency(state.cache) || '';
    const budgetErr = h('p', { class: 'field-error', id: 'budgetSheetError', role: 'alert', hidden: true });
    const currencyErr = h('p', { class: 'field-error', id: 'currencySheetError', role: 'alert', hidden: true });

    function setErr(node, input, msg) {
      if (msg) { node.textContent = msg; node.hidden = false; input.setAttribute('aria-invalid', 'true'); }
      else { node.textContent = ''; node.hidden = true; input.removeAttribute('aria-invalid'); }
    }

    const form = h('form', { class: 'form-stack', novalidate: true, autocomplete: 'off' },
      h('p', { class: 'caption', text: 'Your budget stays on this device. It is used to work out your remaining runway for the current month.' }),
      h('div', { class: 'field' },
        h('label', { for: 'budgetSheetInput', text: 'Monthly budget' }),
        budgetInput,
        budgetErr
      ),
      h('div', { class: 'field' },
        h('label', { for: 'currencySheetInput', text: 'Base currency' }),
        currencyInput,
        h('p', { class: 'field-help', text: 'Budget, runway and charts count receipts in this currency only.' }),
        currencyErr
      ),
      h('div', { class: 'sheet-actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', on: { click: function () { closeSheet(false); } } }, 'Cancel'),
        h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save budget')
      )
    );

    form.addEventListener('input', function (ev) {
      if (ev.target === budgetInput) setErr(budgetErr, budgetInput, '');
      if (ev.target === currencyInput) setErr(currencyErr, currencyInput, '');
    });

    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      let ok = true;
      const parsedBudget = parseAmountClient(budgetInput.value);
      if (parsedBudget.blank) { setErr(budgetErr, budgetInput, 'Enter your monthly budget amount.'); ok = false; }
      else if (!parsedBudget.valid || !(parsedBudget.value > 0)) { setErr(budgetErr, budgetInput, 'Enter a budget amount greater than 0, like 30000.'); ok = false; }
      else setErr(budgetErr, budgetInput, '');

      const rawCur = String(currencyInput.value || '').trim();
      const cur = normalizeCurrencyClient(rawCur);
      if (!rawCur) { setErr(currencyErr, currencyInput, 'Enter your 3-letter base currency, like BDT.'); ok = false; }
      else if (!/^[A-Z]{3}$/.test(cur)) { setErr(currencyErr, currencyInput, 'Use a 3-letter currency code, like BDT or USD.'); ok = false; }
      else setErr(currencyErr, currencyInput, '');

      if (!ok) {
        if (budgetErr.hidden === false) { try { budgetInput.focus(); } catch (e) { /* ignore */ } }
        else { try { currencyInput.focus(); } catch (e) { /* ignore */ } }
        return;
      }
      try {
        await saveSetting('monthlyBudget', parsedBudget.value);
        await saveSetting('baseCurrency', cur);
      } catch (e) {
        setErr(budgetErr, budgetInput, "Couldn't save on this device (storage blocked or full).");
        return;
      }
      closeSheet(true);
      toast('success', 'Budget updated.');
      renderAll();
      try { scheduleNextDrainCheck(); } catch (e) { /* ignore */ }
    });

    openSheet({ title: 'Set your monthly budget', body: form, initialFocus: budgetInput });
  }

  /* --------------------------------------------------------------- Home render */
  function renderHomeStatusButton() {
    const dot = $('homeStatusDot'), text = $('homeStatusText'), btn = $('homeStatusBtn');
    if (!dot || !text || !btn) return;
    let cls = 'status-dot', label = 'Online';
    const q = queuedCount(), f = failedCount();
    if (state.offline) { cls += ' is-offline'; label = 'Offline'; }
    else if (drainState.inFlight) { cls += ' is-busy'; label = 'Syncing'; }
    else if (f > 0) { cls += ' is-error'; label = f === 1 ? '1 needs attention' : f + ' need attention'; }
    else if (q > 0) { label = q + ' queued'; }
    dot.className = cls;
    text.textContent = label;
    btn.setAttribute('aria-label', 'Sync status: ' + label + '. Open Vault and Sync.');
  }

  function renderHero(summary) {
    const hero = $('heroCard');
    if (!hero) return;
    clear(hero);
    const main = h('div', { class: 'hero-main' });
    if (!(summary.budget > 0)) {
      main.appendChild(h('p', { class: 'hero-overline', text: 'Remaining runway' }));
      main.appendChild(h('p', { class: 'hero-amount is-text', text: 'Set your monthly budget' }));
      main.appendChild(h('p', { class: 'hero-caption', text: 'Add a budget to see how much is left to spend this month.' }));
      appendChildren(hero, [
        main,
        h('button', { class: 'hero-cta', type: 'button', on: { click: openBudgetSheet } }, icon('plus'), 'Set budget')
      ]);
      return;
    }
    const cur = summary.base || settings.baseCurrency;
    main.appendChild(h('p', { class: 'hero-overline', text: 'Remaining runway' }));
    if (summary.remaining < 0) {
      main.appendChild(h('span', { class: 'hero-over-pill' }, icon('alert-triangle'), 'Over budget'));
      main.appendChild(h('p', { class: 'hero-amount', text: 'Over by ' + formatMoney(Math.abs(summary.remaining), cur) }));
    } else {
      main.appendChild(h('p', { class: 'hero-amount', text: formatMoney(summary.remaining, cur) }));
    }
    main.appendChild(h('p', {
      class: 'hero-caption',
      text: 'Spent ' + formatMoney(summary.spend, cur) + ' of ' + formatMoney(summary.budget, cur) + ' budget'
    }));
    const safeLine = 'Safe to spend ' + formatMoneyShort(summary.safeToSpend, cur) + ' / day · ' +
      summary.daysLeft + (summary.daysLeft === 1 ? ' day' : ' days') + ' left' +
      (summary.overBudget ? ' · over budget' : '');
    main.appendChild(h('p', { class: 'hero-caption hero-safespend', text: safeLine }));
    appendChildren(hero, [
      main,
      h('button', { class: 'hero-cta', type: 'button', on: { click: openBudgetSheet } }, icon('edit'), 'Edit budget')
    ]);
  }

  function renderBudgetCard(summary) {
    const card = $('budgetCard');
    if (!card) return;
    clear(card);
    card.className = 'card budget-card';
    if (!(summary.budget > 0)) {
      appendChildren(card, [
        h('div', { class: 'budget-head' },
          h('span', { class: 'budget-title', text: 'Monthly budget' }),
          h('span', { class: 'budget-status', text: 'Not set' })
        ),
        h('p', { class: 'caption', text: 'Set a monthly budget to track how much runway you have left.' })
      ]);
      return;
    }
    const pct = Math.round(summary.ratio * 100);
    const fillPct = Math.min(100, Math.max(0, summary.ratio * 100));
    appendChildren(card, [
      h('div', { class: 'budget-head' },
        h('span', { class: 'budget-title', text: 'Monthly budget' }),
        h('span', { class: 'budget-status is-' + summary.level, text: summary.label })
      ),
      h('div', {
        class: 'progress-track',
        attrs: {
          role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100',
          'aria-valuenow': String(Math.min(100, pct)), 'aria-label': 'Budget used: ' + pct + '%'
        }
      }, h('div', { class: 'progress-fill is-' + summary.level, style: { width: fillPct.toFixed(1) + '%' } })),
      h('div', { class: 'budget-caption' },
        h('span', { class: 'caption', text: pct + '% of budget used' }),
        h('span', { class: 'caption', text: formatMoney(summary.spend, summary.base) + ' spent' })
      )
    ]);
  }

  function buildDonutSvg(slices, total, ariaLabel) {
    const R = 70, CX = 92, CY = 92, SW = 26;
    const C = 2 * Math.PI * R;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'donut-svg');
    svg.setAttribute('viewBox', '0 0 184 184');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', ariaLabel);
    const base = document.createElementNS(SVG_NS, 'circle');
    base.setAttribute('cx', String(CX)); base.setAttribute('cy', String(CY)); base.setAttribute('r', String(R));
    base.setAttribute('fill', 'none'); base.setAttribute('stroke', 'var(--color-muted)'); base.setAttribute('stroke-width', String(SW));
    svg.appendChild(base);
    if (!(total > 0) || slices.length === 0) return svg;
    if (slices.length === 1) {
      const only = document.createElementNS(SVG_NS, 'circle');
      only.setAttribute('cx', String(CX)); only.setAttribute('cy', String(CY)); only.setAttribute('r', String(R));
      only.setAttribute('fill', 'none'); only.setAttribute('stroke', slices[0].color); only.setAttribute('stroke-width', String(SW));
      svg.appendChild(only);
      return svg;
    }
    let offset = 0;
    for (const s of slices) {
      const len = Math.max(0, (s.amount / total) * C);
      if (len <= 0.05) continue;
      const seg = document.createElementNS(SVG_NS, 'circle');
      seg.setAttribute('cx', String(CX)); seg.setAttribute('cy', String(CY)); seg.setAttribute('r', String(R));
      seg.setAttribute('fill', 'none'); seg.setAttribute('stroke', s.color); seg.setAttribute('stroke-width', String(SW));
      seg.setAttribute('stroke-dasharray', len.toFixed(2) + ' ' + Math.max(0, C - len).toFixed(2));
      seg.setAttribute('stroke-dashoffset', (-offset).toFixed(2));
      svg.appendChild(seg);
      offset += len;
    }
    return svg;
  }

  function openAnalyticsCategory(cat) {
    state.analytics.category = cat;
    state.analytics.selectedKey = null;
    navigate('analytics');
  }

  function renderDonut(summary) {
    const wrap = $('donutWrap'), legend = $('donutLegend'), monthEl = $('donutMonth');
    if (!wrap || !legend) return;
    clear(wrap); clear(legend);
    if (monthEl) monthEl.textContent = monthLabel(summary.monthKey);
    const total = summary.spend;
    const cur = summary.base || settings.baseCurrency || '';
    const slices = donutSlices(summary.byCategory);
    const aria = total > 0
      ? ('Spending this month: ' + formatMoney(total, cur) + ' across ' + slices.length + ' categories')
      : 'No spending this month';
    const donut = h('div', { class: 'donut-chart' }, buildDonutSvg(slices, total, aria));
    const center = h('div', { class: 'donut-center' });
    if (total > 0) {
      center.appendChild(h('div', { class: 'donut-amount', text: formatMoney(total, cur) }));
      center.appendChild(h('span', { class: 'caption', text: 'this month' }));
    } else {
      center.appendChild(h('span', { class: 'caption', text: 'No spending this month' }));
    }
    donut.appendChild(center);
    wrap.appendChild(donut);

    if (!slices.length) {
      legend.appendChild(h('p', {
        class: 'caption',
        text: total > 0 ? '' : 'Receipts in ' + (cur || 'your base currency') + ' from this month will show up here.'
      }));
      return;
    }
    const topHasOther = slices.some((s) => !s.isRest && s.name === 'Other');
    for (const s of slices) {
      const pctText = total > 0 ? Math.round((s.amount / total) * 100) + '%' : '0%';
      const labelName = s.isRest ? (topHasOther ? 'Other categories' : 'Other') : s.name;
      const rowKids = [
        h('span', { class: 'legend-dot', style: { background: s.color } }),
        h('span', { class: 'legend-name', text: labelName }),
        h('span', { class: 'legend-amount', text: formatMoney(s.amount, cur) }),
        h('span', { class: 'legend-pct', text: pctText })
      ];
      if (s.clickable) {
        legend.appendChild(h('button', {
          class: 'legend-row', type: 'button',
          attrs: { 'aria-label': s.name + ': ' + formatMoney(s.amount, cur) + ', ' + pctText + '. Open analytics for this category.' },
          on: { click: function () { openAnalyticsCategory(s.name); } }
        }, rowKids));
      } else {
        legend.appendChild(h('div', { class: 'legend-row' }, rowKids));
      }
    }
  }

  function latestEntries(limit) {
    const entries = [];
    for (const row of state.cache) {
      if (!row || !row.receiptId) continue;
      const ts = Date.parse(row.timestamp || row.updatedAt || '') || 0;
      entries.push({ kind: 'cache', row: row, sortTime: ts, id: row.receiptId });
    }
    for (const it of state.queue) {
      if (!it || it.serverReceiptId) continue;
      if (it.status !== 'queued' && it.status !== 'syncing' && it.status !== 'failed') continue;
      entries.push({ kind: 'pending', item: it, sortTime: Date.parse(it.createdAt) || 0, id: it.id });
    }
    entries.sort(function (a, b) { return b.sortTime - a.sortTime || String(b.id).localeCompare(String(a.id)); });
    return entries.slice(0, limit);
  }

  function pendingFieldsOf(item) {
    if (item.extractedData) return item.extractedData;
    if (item.manualData && item.manualData.fields) return item.manualData.fields;
    return null;
  }

  function buildCacheRow(row) {
    const f = rowFields(row);
    const status = rowStatus(row) || 'verified';
    const shop = String(f.Shop_Name || 'Receipt');
    const cat = canonicalCategory(f.Category);
    const meta = [];
    if (f.Date) meta.push(formatShortDate(f.Date));
    meta.push(cat);
    const amountText = (f.Total_Amount === null || f.Total_Amount === undefined || f.Total_Amount === '')
      ? '—' : formatMoney(f.Total_Amount, f.Currency);

    const rowWrap = h('div', { class: 'receipt-row' },
      h('div', { class: 'receipt-main' },
        h('div', { class: 'receipt-icon' }, icon(categoryIcon(cat))),
        h('div', { class: 'receipt-info' },
          h('div', { class: 'receipt-shop', text: shop }),
          h('div', { class: 'receipt-meta', text: meta.join(' · ') })
        ),
        h('div', { class: 'receipt-trail' },
          h('span', { class: 'receipt-amount', text: amountText }),
          statusChip(status)
        )
      )
    );
    const actions = h('div', { class: 'receipt-row-actions' });
    if (status === 'needs_review') {
      actions.appendChild(h('button', {
        class: 'row-action', type: 'button',
        on: { click: function (ev) { openReceiptEditorById(row.receiptId, ev.currentTarget); } }
      }, icon('edit'), 'Review'));
    } else {
      actions.appendChild(h('button', {
        class: 'row-action', type: 'button',
        on: { click: function (ev) { openReceiptEditorById(row.receiptId, ev.currentTarget); } }
      }, icon('edit'), 'Edit'));
    }
    actions.appendChild(h('button', {
      class: 'row-action is-danger', type: 'button',
      on: { click: function (ev) { undoCacheReceipt(row, ev.currentTarget); } }
    }, icon('undo'), 'Undo'));
    rowWrap.appendChild(actions);
    return rowWrap;
  }

  function buildPendingRow(item) {
    const f = pendingFieldsOf(item);
    let title = 'Processing…';
    if (item.pendingOp === 'delete') title = 'Removing receipt…';
    else if (item.pendingOp === 'update') title = (f && f.Shop_Name) ? String(f.Shop_Name) : 'Updating receipt…';
    else if (f && f.Shop_Name) title = String(f.Shop_Name);
    else if (item.source === 'manual') title = 'Manual entry';
    const cat = (f && matchCategory(f.Category)) ? matchCategory(f.Category) : 'Other';
    const meta = [];
    if (item.pendingOp === 'delete') {
      meta.push('Deleting ' + String(item.deleteReceiptId || item.targetReceiptId || 'receipt'));
    } else if (item.pendingOp === 'update' && !f) {
      meta.push('Saving changes to ' + String(item.updateReceiptId || 'receipt'));
    } else if (f && f.Date) {
      meta.push(formatShortDate(f.Date));
      meta.push(cat);
    } else {
      meta.push(item.source === 'manual' ? 'Manual entry' : 'Receipt photo');
      meta.push(formatWhen(item.createdAt));
    }
    let amountText = '—';
    if (f && f.Total_Amount !== null && f.Total_Amount !== undefined && f.Total_Amount !== '' && isFinite(Number(f.Total_Amount))) {
      amountText = formatMoney(f.Total_Amount, f.Currency || effectiveCurrency());
    }
    const rowWrap = h('div', { class: 'receipt-row' },
      h('div', { class: 'receipt-main' },
        h('div', { class: 'receipt-icon' }, icon(item.pendingOp === 'delete' ? 'trash' : (f && f.Category ? categoryIcon(cat) : 'receipt'))),
        h('div', { class: 'receipt-info' },
          h('div', { class: 'receipt-shop', text: title }),
          h('div', { class: 'receipt-meta', text: meta.join(' · ') })
        ),
        h('div', { class: 'receipt-trail' },
          h('span', { class: 'receipt-amount', text: amountText }),
          pendingChip(item)
        )
      ),
      h('div', { class: 'receipt-row-actions' },
        h('button', {
          class: 'row-action is-danger', type: 'button',
          on: { click: function (ev) { removePendingItem(item, ev.currentTarget); } }
        }, icon('trash'), item.pendingOp === 'delete' ? 'Cancel' : 'Delete')
      )
    );
    return rowWrap;
  }

  function renderLatest() {
    const list = $('latestList');
    if (!list) return;
    clear(list);
    const entries = latestEntries(5);
    if (!entries.length) {
      list.appendChild(emptyState('receipt', 'No receipts yet — tap Scan a receipt to capture your first one.', 'Scan a receipt', openSourceSheet));
      return;
    }
    for (const entry of entries) {
      if (entry.kind === 'cache') list.appendChild(buildCacheRow(entry.row));
      else list.appendChild(buildPendingRow(entry.item));
    }
  }

  function renderHome() {
    const now = new Date();
    const greet = $('homeGreeting'), dateLine = $('homeDateLine'), monthEl = $('homeMonth');
    if (greet) greet.textContent = greetingForNow();
    if (dateLine) {
      try {
        dateLine.textContent = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(now);
      } catch (e) { dateLine.textContent = 'Home'; }
    }
    if (monthEl) monthEl.textContent = monthLabel(currentMonthKey());
    renderHomeStatusButton();
    renderOfflineBanner($('offlineBannerHome'));
    const summary = computeBudgetSummary();
    renderWarrantyChip();
    renderHero(summary);
    renderBudgetCard(summary);
    renderDonut(summary);
    renderLatest();
  }


  /* --------------------------------------------------- cache/queue mutations */
  function cloneCacheRow(row) {
    if (!row) return null;
    const clone = JSON.parse(JSON.stringify(row));
    return clone;
  }

  function normalizeCacheFields(data, statusOverride, fallbackItems, fallbackSplits) {
    const src = data || {};
    const total = parseAmountClient(src.Total_Amount);
    const sub = parseAmountClient(src.Subtotal);
    const tax = parseAmountClient(src.Tax);
    let conf = null;
    if (src.Confidence !== null && src.Confidence !== undefined && src.Confidence !== '') {
      const n = Number(src.Confidence);
      if (isFinite(n)) conf = n;
    }
    const items = Array.isArray(src.items) ? normalizeItemList(src.items) : normalizeItemList(fallbackItems);
    const splits = src.splits !== undefined && src.splits !== null ? normalizeSplitList(src.splits) : normalizeSplitList(fallbackSplits);
    return {
      Date: String(src.Date || ''),
      Shop_Name: String(src.Shop_Name || ''),
      Category: matchCategory(src.Category) || (String(src.Category || '').trim() ? canonicalCategory(src.Category) : ''),
      Currency: String(src.Currency || '').toUpperCase(),
      Subtotal: sub.valid && !sub.blank ? sub.value : null,
      Tax: tax.valid && !tax.blank ? tax.value : null,
      Total_Amount: total.valid && !total.blank ? total.value : null,
      Payment_Method: normalizePaymentClient(src.Payment_Method),
      Items_Summary: String(src.Items_Summary || ''),
      items: items,
      splits: splits,
      Confidence: conf,
      Status: String(statusOverride || src.Status || 'verified').toLowerCase(),
      Warranty_Until: isValidIsoDate(String(src.Warranty_Until || '')) ? String(src.Warranty_Until) : null
    };
  }

  function cacheRecordFromResponse(receiptId, data, reviewStatus, fieldConfidence, existing, imagePreview, imageMasked) {
    const now = nowIso();
    const fallbackItems = existing && existing.fields ? existing.fields.items : [];
    const fallbackSplits = existing && existing.fields ? existing.fields.splits : [];
    const keepPreview = !!(imagePreview || (existing && existing.imagePreview));
    return {
      receiptId: receiptId,
      timestamp: (existing && existing.timestamp) || now,
      fields: normalizeCacheFields(data, reviewStatus || (data && data.Status) || 'verified', fallbackItems, fallbackSplits),
      fieldConfidence: fieldConfidence || (existing && existing.fieldConfidence) || null,
      // v2: optional on-device receipt thumbnail for Audit Packet images (never sent to the backend).
      imagePreview: imagePreview || (existing && existing.imagePreview) || null,
      imageMasked: imagePreview ? !!imageMasked : !!(existing && existing.imageMasked),
      updatedAt: now
    };
  }

  async function undoCacheReceipt(row, triggerEl) {
    if (!row) return;
    const f = rowFields(row);
    const ok = await confirmSheet({
      title: 'Remove this receipt?',
      message: (f.Shop_Name ? '“' + f.Shop_Name + '” will be deleted from your Sheet. ' : 'This receipt will be deleted from your Sheet. ') + "This can't be undone.",
      confirmLabel: 'Remove',
      cancelLabel: 'Keep',
      danger: true,
      returnFocus: triggerEl
    });
    if (!ok) return;
    await performCacheDelete(row.receiptId);
  }

  async function performCacheDelete(receiptId) {
    const row = state.cache.find((r) => r && r.receiptId === receiptId);
    if (!row) return;
    const now = nowIso();
    const all = await dbGetAll('queue').catch(() => state.queue.slice());
    for (const it of all) {
      if (!it || it.status === 'syncing') continue;
      const targets = it.serverReceiptId === receiptId || it.updateReceiptId === receiptId ||
        it.deleteReceiptId === receiptId || it.targetReceiptId === receiptId;
      if (targets) {
        try { await dbDelete('queue', it.id); } catch (e) { /* ignore */ }
      }
    }
    const f = rowFields(row);
    const op = {
      id: uid(), createdAt: now, updatedAt: now, source: 'edit', status: 'queued', pendingOp: 'delete',
      attempts: 0, nextAttemptAt: null, lastError: null, mimeType: '', imageBase64: null, imageHash: null,
      softKey: '', previewDataUrl: null, extractedData: fieldsFromData(f), fieldConfidence: null,
      serverReceiptId: null, reviewStatus: null, relatedReceiptId: null, manualData: null,
      deleteReceiptId: receiptId, targetReceiptId: receiptId, backupReceipt: cloneCacheRow(row),
      label: String(f.Shop_Name || 'Receipt')
    };
    try {
      await dbPut('queue', op);
    } catch (e) {
      toast('error', ERROR_COPY.STORAGE + ' Nothing was removed.');
      return;
    }
    try { await dbDelete('cache', receiptId); } catch (e) { /* ignore */ }
    await refreshData();
    renderAll();
    toast('success', 'Receipt removed.', { duration: 2800 });
    triggerDrain(0);
  }

  async function removePendingItem(item, triggerEl) {
    if (!item) return;
    if (item.status === 'syncing') return;
    if (item.pendingOp === 'delete') {
      try { await dbDelete('queue', item.id); } catch (e) { toast('error', ERROR_COPY.STORAGE); return; }
      if (item.backupReceipt && item.backupReceipt.receiptId) {
        try { await dbPut('cache', item.backupReceipt); } catch (e) { /* ignore */ }
      }
      await refreshData();
      renderAll();
      toast('info', 'Delete cancelled — the receipt is kept.');
      scheduleNextDrainCheck();
      return;
    }
    const isUpdate = item.pendingOp === 'update';
    const ok = await confirmSheet({
      title: isUpdate ? 'Discard unsaved changes?' : 'Remove this receipt?',
      message: isUpdate
        ? "This can't be undone. The changes waiting to sync will be discarded."
        : (item.source === 'manual'
          ? "This can't be undone. The manual entry will be removed from the queue."
          : "This can't be undone. The receipt photo will be removed from the queue."),
      confirmLabel: isUpdate ? 'Discard' : 'Remove',
      cancelLabel: 'Keep',
      danger: true,
      returnFocus: triggerEl
    });
    if (!ok) return;
    let current = null;
    try { current = await dbGet('queue', item.id); } catch (e) { current = null; }
    if (current && current.status === 'syncing') {
      toast('info', 'This item is syncing right now. Try again in a moment.');
      return;
    }
    try { await dbDelete('queue', item.id); } catch (e) { toast('error', ERROR_COPY.STORAGE); return; }
    if (isUpdate && item.backupReceipt && item.backupReceipt.receiptId) {
      try { await dbPut('cache', item.backupReceipt); } catch (e) { /* ignore */ }
    }
    await refreshData();
    renderAll();
    toast('info', isUpdate ? 'Changes discarded.' : 'Removed from the queue.');
    scheduleNextDrainCheck();
  }

  async function retryQueueItem(item) {
    if (!item) return;
    const cur = (await dbGet('queue', item.id).catch(() => null)) || item;
    if (cur.status === 'syncing') return;
    cur.status = 'queued';
    cur.attempts = 0;
    cur.nextAttemptAt = null;
    cur.lastError = null;
    cur.updatedAt = nowIso();
    try { await dbPut('queue', cur); } catch (e) { toast('error', ERROR_COPY.STORAGE); return; }
    await refreshData();
    renderAll();
    if (state.offline) toast('info', 'You are offline. It will send when you are back online.');
    else if (!isConfigured()) toast('warning', 'Set your backend URL and token in Vault & Sync first.');
    else triggerDrain(0);
  }

  async function dismissDuplicate(item) {
    if (!item || item.status === 'syncing') return;
    try { await dbDelete('queue', item.id); } catch (e) { toast('error', ERROR_COPY.STORAGE); return; }
    await refreshData();
    renderAll();
    toast('info', 'Duplicate dismissed.');
    scheduleNextDrainCheck();
  }

  function viewExistingReceipt(item) {
    const id = (item && (item.duplicateOf || item.relatedReceiptId)) || '';
    navigate('home');
    const row = state.cache.find((r) => r && r.receiptId === id);
    if (row) {
      setTimeout(function () { openReceiptEditorById(id); }, 80);
    } else {
      toast('info', 'Receipt ' + (id || '') + ' is already in your Sheet.');
    }
  }

  async function resolveSoftDuplicate(item, decision) {
    if (!item || !item.serverReceiptId) return;
    const cur = (await dbGet('queue', item.id).catch(() => null)) || item;
    if (cur.status === 'syncing') return;
    const newStatus = decision === 'keep' ? 'verified' : 'duplicate';
    const existingCache = state.cache.find((r) => r && r.receiptId === cur.serverReceiptId) || null;
    cur.pendingOp = 'update';
    cur.updateReceiptId = cur.serverReceiptId;
    cur.updateChanges = { Status: newStatus };
    cur.backupReceipt = existingCache ? cloneCacheRow(existingCache) : null;
    cur.status = 'queued';
    cur.attempts = 0;
    cur.nextAttemptAt = null;
    cur.lastError = null;
    cur.updatedAt = nowIso();
    if (cur.extractedData) cur.extractedData = Object.assign({}, cur.extractedData, { Status: newStatus });
    try {
      await dbPut('queue', cur);
      if (existingCache) {
        const merged = Object.assign({}, existingCache.fields, { Status: newStatus });
        await dbPut('cache', {
          receiptId: existingCache.receiptId,
          timestamp: existingCache.timestamp || nowIso(),
          fields: normalizeCacheFields(merged, newStatus),
          fieldConfidence: existingCache.fieldConfidence || null,
          updatedAt: nowIso()
        });
      }
    } catch (e) {
      toast('error', ERROR_COPY.STORAGE);
      return;
    }
    closeEditorIfOpen();
    await refreshData();
    renderAll();
    toast('info', decision === 'keep'
      ? 'Kept — this receipt now counts in your spending.'
      : 'Marked as duplicate — excluded from spending.', { duration: 3600 });
    triggerDrain(0);
  }

  /* ----------------------------------------------------------- Snap / Queue */
  function queueItemFields(item) {
    if (!item) return null;
    if (item.extractedData) return item.extractedData;
    if (item.manualData && item.manualData.fields) return item.manualData.fields;
    return null;
  }

  function queueSourceLabel(item) {
    if (!item) return 'Receipt';
    if (item.pendingOp === 'delete') return 'Delete';
    if (item.pendingOp === 'update' && item.source === 'edit') return 'Edit';
    if (item.pendingOp === 'manual' && item.source !== 'manual') return 'Manual entry';
    if (item.source === 'manual') return 'Manual';
    if (item.source === 'camera') return 'Camera';
    if (item.source === 'gallery') return 'Gallery';
    return 'Receipt';
  }

  function recentDoneRows() {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const referenced = new Set();
    for (const it of state.queue) {
      if (!it) continue;
      const target = it.serverReceiptId || it.updateReceiptId;
      if (target && (it.status === 'needs_review' || it.pendingOp === 'update')) referenced.add(target);
    }
    return state.cache.filter((r) => {
      if (!r || !r.receiptId) return false;
      if (referenced.has(r.receiptId)) return false;
      const t = Date.parse(r.updatedAt || r.timestamp || '') || 0;
      return t >= cutoff;
    }).sort(function (a, b) {
      return (Date.parse(b.updatedAt || b.timestamp || '') || 0) - (Date.parse(a.updatedAt || a.timestamp || '') || 0);
    });
  }

  function buildQueueCard(item) {
    const f = queueItemFields(item);
    let title = 'Receipt';
    if (item.pendingOp === 'delete') title = String(item.label || 'Receipt');
    else if (f && f.Shop_Name) title = String(f.Shop_Name);
    else if (item.pendingOp === 'capture') title = 'Receipt photo';
    else if (item.source === 'manual' || item.pendingOp === 'manual') title = 'Manual entry';
    else if (item.serverReceiptId) title = 'Receipt ' + item.serverReceiptId;

    // Chip
    let chipEl = null;
    if (item.status === 'queued' || item.status === 'syncing') chipEl = pendingChip(item);
    else if (item.status === 'needs_review') chipEl = statusChip('needs_review');
    else if (item.status === 'failed') chipEl = chip('Failed', 'danger', 'alert-circle');
    else if (item.status === 'duplicate') chipEl = chip('Duplicate', 'danger', 'copy');

    // Sub copy
    let subText = '', subClass = 'queue-sub';
    if (item.status === 'queued') {
      if (item.pendingOp === 'delete') subText = state.offline ? 'Offline — the delete will send when connected.' : (isConfigured() ? 'Waiting to send.' : 'Waiting — connect your backend in Vault & Sync.');
      else if (item.pendingOp === 'update') {
        if (state.offline) subText = 'Offline — your changes will send when connected.';
        else if (!isConfigured()) subText = 'Waiting — connect your backend in Vault & Sync.';
        else if (item.attempts > 0) subText = 'Waiting to retry your changes (attempt ' + item.attempts + ')…';
        else subText = 'Waiting to send your changes.';
      } else if (state.offline) subText = 'Offline — will send when connected.';
      else if (!isConfigured()) subText = 'Waiting — connect your backend in Vault & Sync to start syncing.';
      else if (item.attempts > 0) subText = 'Waiting to send (attempt ' + item.attempts + ' failed).';
      else subText = 'Waiting to send.';
      if (!state.offline && !isConfigured()) subClass = 'queue-sub is-warning';
    } else if (item.status === 'syncing') {
      if (item.pendingOp === 'update') subText = 'Saving your changes…';
      else if (item.pendingOp === 'delete') subText = 'Removing the receipt…';
      else if (item.pendingOp === 'manual') subText = 'Saving your receipt…';
      else subText = 'Reading your receipt…';
    } else if (item.status === 'needs_review') {
      subClass = 'queue-sub is-warning';
      if (item.relatedReceiptId) subText = 'Possible duplicate of receipt ' + item.relatedReceiptId + ' — keep it or discard it.';
      else subText = 'Some fields were unclear — review and fix them.';
    } else if (item.status === 'failed') {
      subClass = 'queue-sub is-error';
      let msg = (item.lastError && item.lastError.message) ? item.lastError.message : 'Something went wrong with this item.';
      if (item.lastError && item.lastError.retryable && item.pendingOp) msg += ' It will retry automatically.';
      subText = msg;
    } else if (item.status === 'duplicate') {
      subClass = 'queue-sub is-error';
      const dupId = item.duplicateOf || item.relatedReceiptId || (item.serverReceiptId || '');
      subText = 'Already saved as ' + (dupId || 'an existing receipt') + '.';
    }

    const thumb = item.previewDataUrl && item.status !== 'duplicate'
      ? h('img', { class: 'queue-thumb', src: item.previewDataUrl, alt: '', loading: 'lazy' })
      : h('div', { class: 'queue-thumb-placeholder' }, icon(item.status === 'duplicate' ? 'copy' : (item.pendingOp === 'delete' ? 'trash' : (f && f.Category ? categoryIcon(canonicalCategory(f.Category)) : (item.source === 'manual' || item.pendingOp === 'manual' ? 'edit' : 'receipt')))));

    const metaRow = h('div', { class: 'queue-meta' },
      chipEl,
      h('span', { class: 'caption', text: queueSourceLabel(item) + ' · ' + formatWhen(item.createdAt) })
    );

    const card = h('article', { class: 'queue-card', dataset: { id: item.id } },
      h('div', { class: 'queue-top' },
        thumb,
        h('div', { class: 'queue-info' },
          h('div', { class: 'queue-title', text: title }),
          metaRow,
          h('div', { class: subClass, text: subText })
        )
      )
    );

    const actions = h('div', { class: 'queue-actions' });
    function addBtn(label, cls, iconName, fn, aria) {
      const b = h('button', {
        class: 'btn ' + cls, type: 'button',
        attrs: aria ? { 'aria-label': aria } : null,
        on: { click: function (ev) { ev.stopPropagation(); fn(ev.currentTarget); } }
      }, iconName ? icon(iconName) : null, label);
      actions.appendChild(b);
      return b;
    }

    if (item.status === 'queued' || item.status === 'failed') {
      if (item.status === 'failed') {
        addBtn('Retry', 'btn-primary', 'refresh', function () { retryQueueItem(item); });
      }
      if (item.pendingOp === 'capture') {
        if (item.status === 'queued') addBtn('Manual entry', 'btn-secondary', 'edit', function () { openManualEditor({ queueId: item.id, prefill: queueItemFields(item) || undefined }); });
        else addBtn('Manual entry', 'btn-secondary', 'edit', function () { openManualEditor({ queueId: item.id, prefill: queueItemFields(item) || undefined }); });
        addBtn('Delete', 'btn-danger-outline', 'trash', function (el) { removePendingItem(item, el); });
      } else if (item.pendingOp === 'manual') {
        addBtn(item.status === 'failed' ? 'Edit details' : 'Edit', 'btn-secondary', 'edit', function () { openQueueEditor(item.id); });
        addBtn('Delete', 'btn-danger-outline', 'trash', function (el) { removePendingItem(item, el); });
      } else if (item.pendingOp === 'update') {
        const targetInCache = state.cache.some((r) => r && r.receiptId === item.updateReceiptId);
        if (item.serverReceiptId) addBtn('Review & fix', 'btn-secondary', 'edit', function () { openQueueEditor(item.id); });
        else if (targetInCache) addBtn('Edit', 'btn-secondary', 'edit', function () { openQueueEditor(item.id); });
        addBtn('Discard', 'btn-danger-outline', 'trash', function (el) { removePendingItem(item, el); });
      } else if (item.pendingOp === 'delete') {
        addBtn('Cancel delete', 'btn-secondary', 'undo', function (el) { removePendingItem(item, el); });
      }
    } else if (item.status === 'needs_review') {
      addBtn('Review & fix', 'btn-primary', 'edit', function () { openQueueEditor(item.id); });
      if (item.relatedReceiptId) addBtn('Discard duplicate', 'btn-danger-outline', 'copy', function () { resolveSoftDuplicate(item, 'discard'); });
    } else if (item.status === 'duplicate') {
      addBtn('View existing', 'btn-secondary', 'eye', function () { viewExistingReceipt(item); });
      addBtn('Dismiss', 'btn-primary', 'check-circle', function () { dismissDuplicate(item); });
    }

    if (actions.children.length) card.appendChild(actions);
    return card;
  }

  function buildDoneCard(row) {
    const f = rowFields(row);
    const status = rowStatus(row) || 'verified';
    const title = String(f.Shop_Name || 'Receipt');
    const amountText = (f.Total_Amount === null || f.Total_Amount === undefined || f.Total_Amount === '')
      ? '' : ' · ' + formatMoney(f.Total_Amount, f.Currency);
    return h('article', { class: 'queue-card' },
      h('div', { class: 'queue-top' },
        h('div', { class: 'queue-thumb-placeholder' }, icon(status === 'duplicate' ? 'copy' : 'check-circle')),
        h('div', { class: 'queue-info' },
          h('div', { class: 'queue-title', text: title }),
          h('div', { class: 'queue-meta' },
            statusChip(status),
            h('span', { class: 'caption', text: formatWhen(row.updatedAt || row.timestamp) })
          ),
          h('div', { class: 'queue-sub', text: 'Saved to your Sheet · Receipt ' + row.receiptId + amountText })
        )
      ),
      h('div', { class: 'queue-actions' },
        h('button', { class: 'btn btn-secondary', type: 'button', on: { click: function () { navigate('home'); } } }, icon('home'), 'View in Home')
      )
    );
  }

  function countQueueStatus() {
    let queued = 0, syncing = 0, review = 0, failed = 0, duplicate = 0;
    for (const it of state.queue) {
      if (!it) continue;
      if (it.status === 'queued') queued++;
      else if (it.status === 'syncing') syncing++;
      else if (it.status === 'needs_review') review++;
      else if (it.status === 'failed') failed++;
      else if (it.status === 'duplicate') duplicate++;
    }
    return { queued: queued, syncing: syncing, review: review, failed: failed, duplicate: duplicate };
  }

  function renderSnap() {
    renderOfflineBanner($('offlineBannerSnap'));
    const counts = countQueueStatus();
    const doneRows = recentDoneRows();
    const summaryEl = $('queueSummary');
    if (summaryEl) {
      const parts = [];
      if (counts.queued + counts.syncing > 0) parts.push((counts.queued + counts.syncing) + ' waiting');
      if (counts.review > 0) parts.push(counts.review + ' to review');
      if (counts.failed > 0) parts.push(counts.failed + ' failed');
      if (counts.duplicate > 0) parts.push(counts.duplicate + ' duplicate' + (counts.duplicate === 1 ? '' : 's'));
      summaryEl.textContent = parts.length ? parts.join(' · ') : 'All caught up';
    }

    const filters = [
      { key: 'all', label: 'All', count: state.queue.length },
      { key: 'review', label: 'Needs review', count: counts.review },
      { key: 'queued', label: 'Queued', count: counts.queued + counts.syncing },
      { key: 'failed', label: 'Failed', count: counts.failed },
      { key: 'done', label: 'Done · 24 h', count: doneRows.length }
    ];
    if (!filters.some((f) => f.key === state.queueFilter)) state.queueFilter = 'all';
    const filterWrap = $('queueFilters');
    if (filterWrap) {
      clear(filterWrap);
      for (const f of filters) {
        filterWrap.appendChild(h('button', {
          class: 'pill', type: 'button',
          attrs: { 'aria-pressed': state.queueFilter === f.key ? 'true' : 'false' },
          on: { click: function () { state.queueFilter = f.key; renderSnap(); } }
        }, f.label, h('span', { class: 'pill-count', text: String(f.count) })));
      }
    }

    const list = $('queueList');
    if (!list) return;
    clear(list);

    if (state.queueFilter === 'done') {
      if (!doneRows.length) {
        list.appendChild(emptyState('check-circle', 'No receipts synced in the last 24 hours.'));
      } else {
        for (const row of doneRows) list.appendChild(buildDoneCard(row));
      }
      return;
    }

    let items = state.queue.slice();
    if (state.queueFilter === 'review') items = items.filter((it) => it.status === 'needs_review');
    else if (state.queueFilter === 'queued') items = items.filter((it) => it.status === 'queued' || it.status === 'syncing');
    else if (state.queueFilter === 'failed') items = items.filter((it) => it.status === 'failed');

    if (!items.length) {
      if (state.queueFilter === 'all') list.appendChild(emptyState('camera', 'Nothing in the queue. Snap a receipt to get started.', 'Scan a receipt', openSourceSheet));
      else if (state.queueFilter === 'review') list.appendChild(emptyState('check-circle', 'Nothing needs review right now.'));
      else if (state.queueFilter === 'queued') list.appendChild(emptyState('cloud', 'No receipts waiting to send.'));
      else if (state.queueFilter === 'failed') list.appendChild(emptyState('check-circle', 'No failed items.'));
      return;
    }
    for (const it of items) list.appendChild(buildQueueCard(it));
  }

  function openSourceSheet() {
    function option(iconName, title, sub, onClick) {
      return h('button', { class: 'source-option', type: 'button', on: { click: onClick } },
        h('span', { class: 'source-icon' }, icon(iconName)),
        h('span', {}, h('strong', { text: title }), h('small', { text: sub }))
      );
    }
    const body = [
      option('camera', 'Camera', 'Take a photo of the receipt', function () { closeSheet(true); triggerFilePicker('cameraInput', 'camera'); }),
      option('image', 'Gallery', 'Pick a photo or screenshot', function () { closeSheet(true); triggerFilePicker('galleryInput', 'gallery'); }),
      option('mic', 'Voice note', 'Say the details — AI fills the editor for you to confirm', function () { closeSheet(true); openVoiceSheet(); }),
      option('edit', 'Manual entry', 'Type the details yourself — no AI needed', function () { closeSheet(true); openManualEditor(); })
    ];
    openSheet({ title: 'Add a receipt', body: body, initialFocus: body[0] });
  }


  /* -------------------------------------------------------- Analytics render */
  function formatCompactNumber(value) {
    const n = Number(value) || 0;
    try {
      if (Math.abs(n) < 1000) return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n);
      return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
    } catch (e) {
      return n >= 1000 ? Math.round(n / 100) / 10 + 'K' : String(Math.round(n));
    }
  }

  function buildRecurringCard(card) {
    const per = card.cadence === 'weekly' ? 'week' : 'month';
    const title = card.shop || 'Merchant';
    const line2 = formatMoneyShort(card.expectedAmount, card.currency) + ' / ' + per +
      ' · next expected ' + formatShortDate(card.nextDate);
    let priceLine;
    if (card.priceDelta > 0) {
      priceLine = 'Price up ' + formatMoneyShort(card.priceDelta, card.currency) + ' (+' + formatPercent(card.pricePct) + ') vs previous';
    } else if (card.priceDelta < 0) {
      priceLine = 'Price down ' + formatMoneyShort(Math.abs(card.priceDelta), card.currency) + ' (−' + formatPercent(card.pricePct) + ') vs previous';
    } else {
      priceLine = 'Same price as previous';
    }
    return h('button', {
      class: 'leak-card is-recurring', type: 'button',
      attrs: { 'aria-label': 'Recurring · ' + title + ' · ' + line2 + '. View receipts.' },
      on: { click: function () { openLeakReceiptsSheet(card); } }
    },
      h('span', { class: 'leak-icon' }, icon('repeat')),
      h('span', { class: 'leak-body' },
        h('span', { class: 'leak-head' },
          h('span', { class: 'leak-kicker', text: 'Recurring' }),
          h('strong', { class: 'leak-title', text: title })
        ),
        h('span', { class: 'leak-line', text: line2 }),
        h('span', { class: 'leak-sub', text: priceLine + ' · ' + card.count + ' charges' })
      ),
      h('span', { class: 'leak-chevron' }, icon('chevron-right'))
    );
  }

  function buildOverpriceCard(card, analyticsRef) {
    const title = card.name + ' at ' + (card.shop || 'this shop');
    const line2 = '+' + card.pct + '% vs your usual ' + formatMoneyShort(card.usualPrice, card.currency) +
      ' · now ' + formatMoneyShort(card.latestPrice, card.currency);
    return h('button', {
      class: 'leak-card is-overprice', type: 'button',
      attrs: { 'aria-label': 'Price up · ' + title + ' · ' + line2 + '. View price history.' },
      on: { click: function () { openItemPriceSheet(card.itemKey, analyticsRef); } }
    },
      h('span', { class: 'leak-icon' }, icon('alert-triangle')),
      h('span', { class: 'leak-body' },
        h('span', { class: 'leak-head' },
          h('span', { class: 'leak-kicker', text: 'Price up' }),
          h('strong', { class: 'leak-title', text: title })
        ),
        h('span', { class: 'leak-line', text: line2 }),
        h('span', { class: 'leak-sub', text: 'Latest ' + formatShortDate(card.spikeDate, true) + ' · usual based on ' + Math.min(card.purchases.length - 1, LEAK_OVERPRICE_TRAILING_WINDOW) + ' earlier purchases' })
      ),
      h('span', { class: 'leak-chevron' }, icon('chevron-right'))
    );
  }

  function buildSparkline(values, tone) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'sparkline' + (tone ? ' is-' + tone : ''));
    svg.setAttribute('viewBox', '0 0 100 28');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Unit price trend: ' + values.map(function (v) { return formatNumber(v); }).join(' to '));
    const pts = values.slice(-10);
    if (!pts.length) return svg;
    const min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
    const span = max - min;
    const w = 100, hgt = 28, padX = 4, padY = 4;
    function xy(i, v) {
      const x = pts.length === 1 ? w / 2 : padX + (i * (w - padX * 2)) / (pts.length - 1);
      const y = span === 0 ? hgt / 2 : (hgt - padY) - ((v - min) / span) * (hgt - padY * 2);
      return [x, y];
    }
    if (pts.length > 1) {
      const poly = document.createElementNS(SVG_NS, 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', 'currentColor');
      poly.setAttribute('stroke-width', '2');
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('points', pts.map(function (v, i) {
        const p = xy(i, v);
        return p[0].toFixed(1) + ',' + p[1].toFixed(1);
      }).join(' '));
      svg.appendChild(poly);
    }
    pts.forEach(function (v, i) {
      const p = xy(i, v);
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', p[0].toFixed(1));
      c.setAttribute('cy', p[1].toFixed(1));
      c.setAttribute('r', i === pts.length - 1 ? '2.6' : '1.6');
      c.setAttribute('fill', 'currentColor');
      svg.appendChild(c);
    });
    return svg;
  }

  function buildPriceHistoryCard(entry, analyticsRef) {
    const tone = entry.delta === null ? 'flat' : entry.delta > 0 ? 'up' : entry.delta < 0 ? 'down' : 'flat';
    let deltaText = 'New';
    if (entry.delta !== null) {
      if (entry.delta > 0) deltaText = '+' + formatPercent(entry.deltaPct) + ' (+' + formatMoneyShort(entry.delta, entry.currency) + ')';
      else if (entry.delta < 0) deltaText = '−' + formatPercent(entry.deltaPct) + ' (−' + formatMoneyShort(Math.abs(entry.delta), entry.currency) + ')';
      else deltaText = 'No change';
    }
    const prevText = entry.previousPrice === null ? 'First purchase' : 'Previous ' + formatMoneyShort(entry.previousPrice, entry.currency);
    const merchantText = entry.merchants.slice(0, 3).join(', ') +
      (entry.merchants.length > 3 ? ' +' + (entry.merchants.length - 3) + ' more' : '');
    const meta = entry.count + ' purchase' + (entry.count === 1 ? '' : 's') + (merchantText ? ' · ' + merchantText : '');
    return h('button', {
      class: 'ph-item', type: 'button',
      attrs: {
        'aria-label': entry.name + ', last paid ' + formatMoney(entry.lastPrice, entry.currency) +
          (entry.delta !== null ? ', ' + deltaText + ' vs previous' : '') + '. View price history.'
      },
      on: { click: function () { openItemPriceSheet(entry.key, analyticsRef); } }
    },
      h('span', { class: 'ph-top' },
        h('span', { class: 'ph-name-wrap' },
          h('strong', { class: 'ph-name', text: entry.name }),
          h('span', { class: 'ph-meta', text: formatShortDate(entry.lastDate, true) + (entry.unit ? ' · ' + entry.unit : '') })
        ),
        h('span', { class: 'ph-delta is-' + tone, text: deltaText })
      ),
      h('span', { class: 'ph-mid' },
        h('span', { class: 'ph-price', text: 'Last ' + formatMoney(entry.lastPrice, entry.currency) }),
        h('span', { class: 'ph-prev', text: prevText })
      ),
      h('span', { class: 'ph-bottom' },
        buildSparkline(entry.purchases.map(function (p) { return p.unitPrice; }), tone),
        h('span', { class: 'ph-meta', text: meta })
      )
    );
  }

  function openLeakReceiptsSheet(card) {
    const rows = (card.receipts || []).slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return String(a.id).localeCompare(String(b.id));
    });
    const body = [];
    body.push(h('p', {
      class: 'sheet-lead',
      text: 'Possible ' + card.cadence + ' payment of about ' + formatMoneyShort(card.expectedAmount, card.currency) +
        '. ' + card.count + ' matching charges in the selected period.'
    }));
    const stack = h('div', { class: 'stack' });
    for (const r of rows) {
      stack.appendChild(h('button', {
        class: 'mini-receipt', type: 'button',
        on: { click: function () { closeSheet(true); openReceiptEditorById(r.id); } }
      },
        h('span', { class: 'mini-receipt-main' },
          h('strong', { text: r.shop || 'Receipt' }),
          h('span', { class: 'caption', text: formatShortDate(r.date, true) + ' · ' + r.category })
        ),
        h('span', { class: 'mini-receipt-amt', text: formatMoney(r.amount, r.currency) })
      ));
    }
    body.push(stack);
    openSheet({ title: 'Recurring · ' + (card.shop || 'Receipts'), body: body });
  }

  function openItemPriceSheet(itemKeyValue, analyticsRef) {
    const range = analyticsRef && analyticsRef.range === 'weekly' ? 'weekly' : 'monthly';
    const ref = {
      range: range,
      category: (analyticsRef && analyticsRef.category) || 'all',
      buckets: range === 'monthly' ? buildMonthlyBuckets() : buildWeeklyBuckets()
    };
    const insights = computeInsights(ref);
    const entry = insights.priceHistory.find(function (p) { return p.key === itemKeyValue; });
    if (!entry) { toast('info', 'No price history for this item in the current filter.'); return; }
    const body = [];
    body.push(h('p', {
      class: 'sheet-lead',
      text: entry.count + ' purchase' + (entry.count === 1 ? '' : 's') + ' in this period' +
        (entry.merchants.length ? ' · ' + entry.merchants.join(', ') : '') +
        ' · latest ' + formatMoney(entry.lastPrice, entry.currency)
    }));
    const stack = h('div', { class: 'stack' });
    entry.purchases.slice().reverse().forEach(function (p) {
      stack.appendChild(h('button', {
        class: 'mini-receipt', type: 'button',
        on: { click: function () { closeSheet(true); openReceiptEditorById(p.receiptId); } }
      },
        h('span', { class: 'mini-receipt-main' },
          h('strong', { text: formatShortDate(p.date, true) + ' · ' + (p.shop || 'Receipt') }),
          h('span', { class: 'caption', text: formatNumber(p.quantity) + (p.unit ? ' ' + p.unit : '') + ' × ' + formatMoneyShort(p.unitPrice, entry.currency) })
        ),
        h('span', { class: 'mini-receipt-amt', text: formatMoney(p.unitPrice, entry.currency) })
      ));
    });
    body.push(stack);
    openSheet({ title: entry.name, body: body });
  }

  function renderAnalytics() {
    const a = computeAnalytics();
    const segBtns = document.querySelectorAll('.segmented-btn');
    for (const btn of segBtns) btn.setAttribute('aria-pressed', btn.dataset.range === a.range ? 'true' : 'false');

    const sub = $('analyticsSubtitle');
    if (sub) {
      sub.textContent = a.range === 'monthly'
        ? 'Last 6 months to ' + monthLabel(currentMonthKey())
        : 'Last 8 weeks to ' + formatShortDate(todayIso(), true);
    }

    const pills = $('analyticsPills');
    if (pills) {
      clear(pills);
      const allBtn = h('button', {
        class: 'pill', type: 'button', attrs: { 'aria-pressed': a.category === 'all' ? 'true' : 'false' },
        on: { click: function () { state.analytics.category = 'all'; state.analytics.selectedKey = null; renderAnalytics(); } }
      }, 'All');
      pills.appendChild(allBtn);
      for (const cat of a.categories) {
        pills.appendChild(h('button', {
          class: 'pill', type: 'button', attrs: { 'aria-pressed': a.category === cat ? 'true' : 'false' },
          on: { click: function () { state.analytics.category = cat; state.analytics.selectedKey = null; renderAnalytics(); } }
        }, cat));
      }
      const activePill = pills.querySelector('[aria-pressed="true"]');
      if (activePill && typeof activePill.scrollIntoView === 'function') {
        try { activePill.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* ignore */ }
      }
    }

    const ctx = $('barContext');
    if (ctx) ctx.textContent = a.periodLabel + (a.currency ? ' · ' + a.currency : '');
    const titleEl = $('barTitle');
    if (titleEl) titleEl.textContent = 'Spending trend';

    const barChart = $('barChart');
    const summaryEl = $('barSummary');
    let noteEl = $('barSelectedNote');
    if (barChart && !noteEl && barChart.parentNode) {
      noteEl = h('p', { id: 'barSelectedNote', class: 'caption', attrs: { 'aria-live': 'polite' } });
      barChart.parentNode.insertBefore(noteEl, barChart.nextSibling);
    }

    if (barChart) {
      clear(barChart);
      if (!a.hasAny) {
        barChart.appendChild(emptyState('chart', 'No receipts in this period yet.', a.category !== 'all' ? 'Show all categories' : null, function () {
          state.analytics.category = 'all'; state.analytics.selectedKey = null; renderAnalytics();
        }));
        if (noteEl) { noteEl.hidden = true; noteEl.textContent = ''; }
        if (summaryEl) summaryEl.textContent = 'No receipts in this period yet.';
      } else {
        const max = Math.max.apply(null, a.buckets.map((b) => b.value).concat([0]));
        let selectedBucket = null;
        for (const b of a.buckets) {
          const pct = max > 0 ? (b.value / max) * 100 : 0;
          const selected = b.key === a.selectedKey;
          if (selected) selectedBucket = b;
          const col = h('button', {
            class: 'bar-col' + (b.hasValue ? ' has-value' : '') + (selected ? ' is-selected' : ''),
            type: 'button',
            dataset: { barKey: b.key },
            style: { '--bar-h': pct.toFixed(1) + '%' },
            attrs: {
              'aria-pressed': selected ? 'true' : 'false',
              'aria-label': b.title + ': ' + formatMoney(b.value, a.currency || '')
            },
            on: {
              click: function () {
                state.analytics.selectedKey = b.key;
                renderAnalytics();
                const again = $('barChart') && $('barChart').querySelector('[data-bar-key="' + b.key + '"]');
                if (again) { try { again.focus(); } catch (e) { /* ignore */ } }
              }
            }
          },
            h('span', { class: 'bar-area' },
              h('span', { class: 'bar-value', text: b.value > 0 ? formatCompactNumber(b.value) : '' }),
              h('span', { class: 'bar-fill' })
            ),
            h('span', { class: 'bar-label', text: b.label })
          );
          barChart.appendChild(col);
        }
        if (noteEl) {
          noteEl.hidden = false;
          if (selectedBucket) {
            noteEl.textContent = selectedBucket.title + ': ' + formatMoney(selectedBucket.value, a.currency || '');
          } else {
            noteEl.textContent = 'Tap a bar to see its total.';
          }
        }
        if (summaryEl) {
          summaryEl.textContent = 'Spending trend, ' + a.periodLabel + ': ' +
            a.buckets.map((b) => b.title + ' ' + formatMoney(b.value, a.currency || '')).join('; ') +
            '. Total ' + formatMoney(a.total, a.currency || '') + '.';
        }
      }
    }

    const insights = computeInsights(a);
    const leaks = $('leaksList');
    if (leaks) {
      clear(leaks);
      if (!insights.recurring.length && !insights.overprice.length) {
        leaks.appendChild(emptyState('check-circle', a.hasAny
          ? 'No leaks spotted in this filter yet. Recurring charges (3+ at a steady monthly or weekly rhythm) and price jumps over 10% at the same shop show up here.'
          : 'Leak detection needs receipts in this period. Capture a few receipts to build your baseline.'));
      } else {
        for (const card of insights.recurring) leaks.appendChild(buildRecurringCard(card));
        for (const card of insights.overprice) leaks.appendChild(buildOverpriceCard(card, a));
      }
    }
    const ph = $('priceHistory');
    if (ph) {
      clear(ph);
      if (!insights.priceHistory.length) {
        ph.appendChild(emptyState('chart', insights.receipts.length
          ? 'No item prices in this filter yet. Add item lines when you review or enter a receipt to build price history.'
          : 'Item-level price history needs receipts with item lines in this period.'));
      } else {
        const list = h('div', { class: 'ph-list' });
        for (const entry of insights.priceHistory) list.appendChild(buildPriceHistoryCard(entry, a));
        ph.appendChild(list);
      }
    }
  }

  /* -------------------------------------------------------- Vault & Sync */
  const CONN_HELP = {
    AUTH_FAIL: 'Token rejected — check APP_TOKEN in your Apps Script properties and here.',
    CONFIG_ERROR: "The backend is missing configuration. Check that APP_TOKEN, GEMINI_API_KEY, GEMINI_MODEL and SHEET_ID are set in Apps Script properties.",
    NETWORK: "Couldn't reach the backend. Check your connection and the Web App URL.",
    TIMEOUT: 'The backend took too long to respond. Try again in a moment.',
    BAD_RESPONSE: 'The backend returned an unexpected response. Check that the Web App is deployed with access for anyone.',
    SHEET_ERROR: "The backend couldn't open your Sheet. Check SHEET_ID and that the Sheet exists.",
    INTERNAL: 'Something went wrong on the server. Check the Logs tab in your Sheet.'
  };

  function connectionErrorText(err) {
    const code = (err && err.code) || 'BAD_RESPONSE';
    if (CONN_HELP[code]) return CONN_HELP[code];
    if (err && err.message) return err.message;
    return 'Could not connect. Check the URL and token.';
  }

  function focusConfigUrl() {
    const input = $('backendUrlInput');
    if (!input) return;
    try {
      input.scrollIntoView({ block: 'center', behavior: 'smooth' });
      input.focus({ preventScroll: true });
    } catch (e) { try { input.focus(); } catch (e2) { /* ignore */ } }
  }

  function openQueueFilter(filter) {
    state.queueFilter = filter;
    navigate('snap');
  }

  function renderStatusCard() {
    const card = $('statusCard');
    if (!card) return;
    clear(card);
    card.className = 'card status-card';
    const counts = countQueueStatus();
    const waiting = counts.queued + counts.syncing;
    const failed = counts.failed;
    const review = counts.review;
    const conn = state.conn;
    const configured = isConfigured();
    let tone = '', iconName = 'shield', title = 'Not checked yet', sub = 'Tap Test connection to confirm your Sheet and backend are reachable.';

    if (!configured) {
      tone = 'is-warning'; iconName = 'cloud'; title = 'Not configured';
      sub = 'Set your backend URL and token to start syncing.';
    } else if (conn && conn.state === 'error') {
      tone = 'is-danger'; iconName = 'alert-circle';
      if (conn.code === 'AUTH_FAIL') { title = 'Token rejected'; sub = CONN_HELP.AUTH_FAIL; }
      else if (conn.code === 'CONFIG_ERROR') { title = 'Backend setup problem'; sub = CONN_HELP.CONFIG_ERROR; }
      else { title = 'Connection problem'; sub = conn.message || connectionErrorText(conn); }
    } else if (conn && conn.state === 'connected') {
      const d = conn.data || {};
      const missingKey = d.geminiConfigured === false;
      const missingModel = d.modelConfigured === false;
      if (missingKey || missingModel) {
        tone = 'is-warning'; iconName = 'alert-triangle'; title = 'Connected — AI not set up yet';
        sub = 'Manual entry works, but scanning needs ' +
          (missingKey && missingModel ? 'GEMINI_API_KEY and GEMINI_MODEL' : (missingKey ? 'GEMINI_API_KEY' : 'GEMINI_MODEL')) +
          ' in Apps Script properties.';
      } else {
        tone = 'is-success'; iconName = 'check-circle'; title = 'Connected';
        sub = (d.sheetName ? 'Sheet: ' + d.sheetName + ' · ' : '') + 'Checked ' + formatWhen(conn.at);
      }
    }
    if (tone) card.classList.add(tone);

    const head = h('div', { class: 'status-head' },
      h('div', { class: 'status-icon' }, icon(iconName)),
      h('div', { class: 'status-title-wrap' },
        h('h2', { class: 'status-title', text: title }),
        h('p', { class: 'status-sub', text: sub })
      )
    );
    card.appendChild(head);

    const actions = h('div', { class: 'status-actions' });
    if (!configured) {
      actions.appendChild(h('button', { class: 'btn btn-primary', type: 'button', on: { click: focusConfigUrl } }, icon('edit'), 'Set up backend'));
    } else {
      actions.appendChild(h('button', {
        class: 'btn btn-secondary', type: 'button',
        attrs: state.testing ? { disabled: true, 'aria-busy': 'true' } : null,
        on: { click: function () { testConnection(); } }
      }, state.testing ? h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }) : icon('refresh'), state.testing ? 'Testing…' : 'Test connection'));
      if (waiting > 0 && !state.offline) {
        actions.appendChild(h('button', {
          class: 'btn btn-secondary', type: 'button',
          attrs: state.offline ? { disabled: true } : null,
          on: { click: function () { triggerDrain(0); toast('info', 'Checking the queue…', { duration: 2000 }); } }
        }, icon('cloud'), 'Sync now'));
      }
    }
    card.appendChild(actions);

    const d = (conn && conn.state === 'connected' && conn.data) ? conn.data : null;
    const grid = h('div', { class: 'status-grid' });
    function stat(label, value, small, onClick, aria) {
      const kids = [h('span', { class: 'stat-label', text: label }), h('span', { class: 'stat-value' + (small ? ' is-small' : ''), text: value })];
      if (onClick) {
        return h('button', { class: 'stat', type: 'button', attrs: aria ? { 'aria-label': aria } : null, on: { click: onClick } }, kids);
      }
      return h('div', { class: 'stat' }, kids);
    }
    grid.appendChild(stat('Waiting to sync', String(waiting), false, function () { openQueueFilter('queued'); }, waiting + ' waiting to sync. Open queue.'));
    grid.appendChild(stat('Failed', String(failed), false, function () { openQueueFilter('failed'); }, failed + ' failed items. Open queue.'));
    const reviewDisplay = d && typeof d.needsReviewCount === 'number' ? d.needsReviewCount : review;
    grid.appendChild(stat('Needs review', String(reviewDisplay), false, function () { openQueueFilter('review'); }, reviewDisplay + ' receipts need review. Open queue.'));
    grid.appendChild(stat('Last sync', settings.lastSyncAt ? formatWhen(settings.lastSyncAt) : 'Never', true));
    grid.appendChild(stat('Last checked', conn && conn.at ? formatWhen(conn.at) : 'Never', true));
    grid.appendChild(stat('Server errors · 24 h', d && typeof d.recentErrors === 'number' ? String(d.recentErrors) : '—', false));
    card.appendChild(grid);

    // Quota notice from queue failures
    const quotaHit = state.queue.some((it) => it && it.lastError && it.lastError.code === 'GEMINI_QUOTA' && (it.status === 'queued' || it.status === 'failed'));
    if (quotaHit) {
      card.appendChild(h('div', { class: 'banner banner-warning', attrs: { role: 'status' } },
        icon('alert-triangle'),
        h('span', { text: 'AI quota reached for now. Receipts stay queued; you can enter them manually.' })
      ));
    }
  }

  function syncField(el, value, isCheckbox) {
    if (!el) return;
    if (document.activeElement === el) return;
    if (el.dataset && el.dataset.dirty === '1') return;
    if (isCheckbox) {
      if (el.checked !== !!value) el.checked = !!value;
    } else if (el.value !== value) {
      el.value = value;
    }
  }

  function syncVaultFields() {
    syncField($('backendUrlInput'), settings.backendUrl || '');
    syncField($('appTokenInput'), settings.appToken || '');
    syncField($('budgetInput'), settings.monthlyBudget > 0 ? String(settings.monthlyBudget) : '');
    syncField($('currencyInput'), settings.baseCurrency || '');
    syncField($('maskUploadToggle'), settings.maskBeforeUpload, true);
    syncField($('maskExportToggle'), settings.maskOnExport, true);

    // v2 Audit Packet controls
    const modeEl = $('exportPeriodMode');
    if (modeEl && !modeEl.value) modeEl.value = 'month';
    const mode = modeEl && modeEl.value === 'range' ? 'range' : 'month';
    const monthField = $('exportMonthField');
    if (monthField) monthField.hidden = mode === 'range';
    const rangeFields = $('exportRangeFields');
    if (rangeFields) rangeFields.hidden = mode !== 'range';
    const monthInput = $('exportMonth');
    if (monthInput && !monthInput.value && monthInput.dataset.dirty !== '1') monthInput.value = currentMonthKey();
    const monthRange = monthInput && monthInput.value ? monthDateRange(monthInput.value) : null;
    const startInput = $('exportStart');
    const endInput = $('exportEnd');
    if (startInput && !startInput.value && startInput.dataset.dirty !== '1' && monthRange) startInput.value = monthRange.start;
    if (endInput && !endInput.value && endInput.dataset.dirty !== '1' && monthRange) endInput.value = monthRange.end;
    const catSel = $('exportCategory');
    if (catSel) {
      const prev = catSel.value || 'all';
      const present = new Set();
      for (const r of state.cache) {
        if (!r) continue;
        for (const part of rowSplitParts(r)) if (part.category) present.add(part.category);
      }
      const ordered = CATEGORIES.filter(function (c) { return present.has(c); })
        .concat(Array.from(present).filter(function (c) { return CATEGORIES.indexOf(c) === -1; }).sort());
      const wanted = ordered.join('|');
      if (catSel.dataset.options !== wanted || !catSel.options.length) {
        clear(catSel);
        catSel.appendChild(h('option', { value: 'all', text: 'All categories' }));
        for (const c of ordered) catSel.appendChild(h('option', { value: c, text: c }));
        catSel.dataset.options = wanted;
        catSel.value = (prev === 'all' || ordered.indexOf(prev) !== -1) ? prev : 'all';
      }
    }
    const imagesToggle = $('exportImagesToggle');
    if (imagesToggle && imagesToggle.dataset.touched !== '1') imagesToggle.checked = false;
  }

  function renderInstallGuide() {
    const guide = $('installGuide');
    if (!guide) return;
    clear(guide);
    const btn = $('installAppBtn');
    if (btn) btn.hidden = !(state.installPrompt && !isStandalone());
    if (isStandalone()) {
      guide.appendChild(h('p', { text: 'ReceiptSnap is installed and running as an app.' }));
      return;
    }
    const platform = detectPlatform();
    if (platform === 'ios') {
      guide.appendChild(h('p', { text: 'On iPhone or iPad, install from Safari:' }));
      guide.appendChild(h('ol', { class: 'install-steps' },
        h('li', { text: 'Tap the Share icon in Safari.' }),
        h('li', { text: 'Scroll down and tap Add to Home Screen.' }),
        h('li', { text: 'Tap Add.' })
      ));
      guide.appendChild(h('p', { class: 'install-note', text: "In-app browsers like Instagram or Facebook can't install apps. Open this page in Safari first." }));
    } else if (platform === 'android') {
      guide.appendChild(h('p', { text: 'On Android, install from Chrome:' }));
      guide.appendChild(h('ol', { class: 'install-steps' },
        h('li', { text: 'Open the browser menu (⋮).' }),
        h('li', { text: 'Tap Install app or Add to Home screen.' }),
        h('li', { text: 'Confirm by tapping Install.' })
      ));
      guide.appendChild(h('p', { class: 'install-note', text: "If Install app doesn't appear, use Add to Home screen instead. ReceiptSnap works offline for capturing once installed." }));
    } else {
      guide.appendChild(h('p', { text: 'To install on your phone, open this page in Chrome on Android or Safari on iOS, then use the browser’s install or Add to Home Screen option.' }));
      guide.appendChild(h('p', { class: 'install-note', text: 'On this device, look for Install app in the address bar or browser menu. ReceiptSnap works offline for capturing.' }));
    }
  }

  function renderVault() {
    renderStatusCard();
    syncVaultFields();

    const toggleBtn = $('toggleTokenBtn');
    const tokenInput = $('appTokenInput');
    const showToken = !!(toggleBtn && toggleBtn.getAttribute('aria-pressed') === 'true' && tokenInput && tokenInput.type === 'text');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-label', showToken ? 'Hide token' : 'Show token');
      toggleBtn.setAttribute('aria-pressed', showToken ? 'true' : 'false');
      setIcon($('toggleTokenIcon'), showToken ? 'eye-off' : 'eye');
    }

    const testBtn = $('testConnectionBtn');
    const testLabel = $('testConnectionLabel');
    const testIcon = $('testConnectionIcon');
    if (testBtn) {
      testBtn.disabled = state.testing;
      if (state.testing) testBtn.setAttribute('aria-busy', 'true'); else testBtn.removeAttribute('aria-busy');
    }
    if (testLabel) testLabel.textContent = state.testing ? 'Testing…' : 'Test connection';
    if (testIcon) {
      clear(testIcon);
      if (state.testing) {
        testIcon.appendChild(h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }));
      } else {
        testIcon.appendChild(icon('refresh'));
      }
    }
    const versionEl = $('appVersion');
    if (versionEl) versionEl.textContent = 'v' + APP_VERSION;
    renderInstallGuide();
  }

  function setFormNote(el, text, tone) {
    if (!el) return;
    el.textContent = text || '';
    el.classList.remove('is-error', 'is-success');
    if (tone === 'error') el.classList.add('is-error');
    else if (tone === 'success') el.classList.add('is-success');
  }


  /* ------------------------------------------------------ Field editor (page) */
  const EDITABLE_KEYS = ['Date', 'Shop_Name', 'Category', 'Currency', 'Subtotal', 'Tax', 'Total_Amount', 'Payment_Method', 'Items_Summary', 'Warranty_Until', 'items', 'splits'];

  function canonicalFromAny(src) {
    const f = src || {};
    const total = parseAmountClient(f.Total_Amount);
    const sub = parseAmountClient(f.Subtotal);
    const tax = parseAmountClient(f.Tax);
    return {
      Date: isValidIsoDate(String(f.Date || '')) ? String(f.Date) : '',
      Shop_Name: normalizeShopClient(f.Shop_Name),
      Category: matchCategory(f.Category) || (String(f.Category || '').trim() ? 'Other' : ''),
      Currency: String(f.Currency || '').trim().toUpperCase(),
      Subtotal: sub.valid && !sub.blank ? sub.value : null,
      Tax: tax.valid && !tax.blank ? tax.value : null,
      Total_Amount: total.valid && !total.blank ? total.value : null,
      Payment_Method: normalizePaymentClient(f.Payment_Method),
      Items_Summary: normalizeItemsClient(f.Items_Summary),
      Warranty_Until: isValidIsoDate(String(f.Warranty_Until || '')) ? String(f.Warranty_Until) : null,
      items: normalizeItemList(f.items),
      splits: normalizeSplitList(f.splits)
    };
  }

  function diffFields(next, baseline) {
    const base = canonicalFromAny(baseline || {});
    const changes = {};
    for (const k of EDITABLE_KEYS) {
      if (k === 'items') {
        if (itemCompareKey(next.items) !== itemCompareKey(base.items)) changes.items = normalizeItemList(next.items);
        continue;
      }
      if (k === 'splits') {
        if (splitCompareKey(next.splits) !== splitCompareKey(base.splits)) changes.splits = normalizeSplitList(next.splits);
        continue;
      }
      const a = next[k] === undefined ? null : next[k];
      const b = base[k] === undefined ? null : base[k];
      const same = (a === b) || (a === '' && b === null) || (a === null && b === '');
      if (!same) changes[k] = a;
    }
    return changes;
  }

  function formValuesFromFields(src) {
    const f = src || {};
    const total = parseAmountClient(f.Total_Amount);
    const sub = parseAmountClient(f.Subtotal);
    const tax = parseAmountClient(f.Tax);
    function amtText(raw, parsed) {
      if (parsed.valid && !parsed.blank) return String(parsed.value);
      if (raw === null || raw === undefined || raw === '') return '';
      return String(raw);
    }
    return {
      Shop_Name: String(f.Shop_Name || ''),
      Date: isValidIsoDate(String(f.Date || '')) ? String(f.Date) : '',
      Total_Amount: amtText(f.Total_Amount, total),
      Currency: String(f.Currency || ''),
      Category: matchCategory(f.Category) || (String(f.Category || '').trim() ? canonicalCategory(f.Category) : ''),
      Payment_Method: normalizePaymentClient(f.Payment_Method),
      Subtotal: amtText(f.Subtotal, sub),
      Tax: amtText(f.Tax, tax),
      Items_Summary: String(f.Items_Summary || ''),
      Warranty_Until: isValidIsoDate(String(f.Warranty_Until || '')) ? String(f.Warranty_Until) : '',
      items: normalizeItemList(f.items).map(function (it) {
        return {
          name: it.name,
          quantity: String(it.quantity),
          unit: it.unit || '',
          unitPrice: (it.unitPrice === null || it.unitPrice === undefined) ? '' : String(it.unitPrice)
        };
      }),
      splits: normalizeSplitList(f.splits).map(function (sp) {
        return { category: sp.category, amount: String(sp.amount), items: sp.items || '' };
      })
    };
  }

  function blankItemRow() {
    return { name: '', quantity: '', unit: '', unitPrice: '' };
  }

  function blankSplitRow() {
    return { category: '', amount: '', items: '' };
  }

  function blankFormValues() {
    return {
      Shop_Name: '', Date: todayIso(), Total_Amount: '', Currency: settings.baseCurrency || '',
      Category: '', Payment_Method: '', Subtotal: '', Tax: '', Items_Summary: '', Warranty_Until: '',
      items: [], splits: []
    };
  }

  function parseFormFields(v) {
    const errors = {};
    const shop = normalizeShopClient(v.Shop_Name);
    if (!shop) errors.Shop_Name = 'Enter the shop or business name.';
    const date = String(v.Date || '').trim();
    if (!isValidIsoDate(date)) errors.Date = 'Choose the receipt date.';
    const cat = matchCategory(v.Category);
    if (!cat) errors.Category = 'Choose a category.';
    const curRaw = String(v.Currency || '').trim();
    const cur = normalizeCurrencyClient(curRaw);
    if (!curRaw) errors.Currency = 'Enter the currency, like BDT or USD.';
    else if (!/^[A-Z]{3,8}$/.test(cur) || cur === 'UNKNOWN') errors.Currency = 'Use a currency code like BDT or USD.';
    const total = parseAmountClient(v.Total_Amount);
    if (total.blank) errors.Total_Amount = 'Enter the total amount.';
    else if (!total.valid) errors.Total_Amount = 'Enter the total as a number, like 1250 or 1250.50.';
    const sub = parseAmountClient(v.Subtotal);
    if (!sub.valid) errors.Subtotal = 'Enter a number of 0 or more, or leave it blank.';
    const tax = parseAmountClient(v.Tax);
    if (!tax.valid) errors.Tax = 'Enter a number of 0 or more, or leave it blank.';
    const warranty = String(v.Warranty_Until || '').trim();
    if (warranty && !isValidIsoDate(warranty)) errors.Warranty_Until = 'Enter a valid date or leave it blank.';
    const parsedItems = [];
    const itemRows = Array.isArray(v.items) ? v.items : [];
    for (let i = 0; i < itemRows.length; i++) {
      const row = itemRows[i] || {};
      const name = String(row.name || '').replace(/\s+/g, ' ').trim();
      const qtyText = String(row.quantity === undefined || row.quantity === null ? '' : row.quantity).trim();
      const unit = String(row.unit || '').replace(/\s+/g, ' ').trim().slice(0, 16);
      const priceText = String(row.unitPrice === undefined || row.unitPrice === null ? '' : row.unitPrice).trim();
      if (!name && !qtyText && !unit && !priceText) continue; // ignore fully blank rows
      if (!name) { if (!errors.items) errors.items = 'Item line ' + (i + 1) + ' needs a name.'; continue; }
      let qty = 1;
      if (qtyText) {
        const qp = parseAmountClient(qtyText);
        if (!(qp.valid && !qp.blank && qp.value > 0)) { if (!errors.items) errors.items = 'Quantity for "' + name + '" must be a number greater than 0.'; continue; }
        qty = qp.value;
      }
      let price = null;
      if (priceText) {
        const pp = parseAmountClient(priceText);
        if (!(pp.valid && !pp.blank && pp.value >= 0)) { if (!errors.items) errors.items = 'Unit price for "' + name + '" must be a number of 0 or more.'; continue; }
        price = Math.round(pp.value * 10000) / 10000;
      }
      parsedItems.push({
        name: name.slice(0, 120), quantity: qty, unit: unit,
        unitPrice: price, lineTotal: price === null ? null : round2(price * qty)
      });
    }
    // v2: split lines — category + amount (optional note). Blank rows are ignored;
    // any non-empty split list must add up to Total_Amount within 0.01.
    const parsedSplits = [];
    const splitRows = Array.isArray(v.splits) ? v.splits : [];
    for (let s = 0; s < splitRows.length; s++) {
      const row = splitRows[s] || {};
      const sCatRaw = String(row.category === undefined || row.category === null ? '' : row.category).trim();
      const sAmtText = String(row.amount === undefined || row.amount === null ? '' : row.amount).trim();
      const sNote = String(row.items === undefined || row.items === null ? '' : row.items).replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!sCatRaw && !sAmtText && !sNote) continue; // ignore fully blank split rows
      if (!sCatRaw) { if (!errors.splits) errors.splits = 'Split line ' + (s + 1) + ' needs a category.'; continue; }
      const sAmt = parseAmountClient(sAmtText);
      if (!(sAmt.valid && !sAmt.blank && sAmt.value > 0)) { if (!errors.splits) errors.splits = 'Split line ' + (s + 1) + ' needs an amount greater than 0.'; continue; }
      if (parsedSplits.length >= MAX_SPLITS_PER_RECEIPT) { if (!errors.splits) errors.splits = 'Up to ' + MAX_SPLITS_PER_RECEIPT + ' split lines per receipt.'; continue; }
      parsedSplits.push({ category: matchCategory(sCatRaw) || canonicalCategory(sCatRaw), amount: round2(sAmt.value), items: sNote });
    }
    if (parsedSplits.length && !errors.splits) {
      if (!(total.valid && !total.blank)) {
        if (!errors.splits) errors.splits = 'Enter the receipt total before adding splits.';
      } else {
        let splitTotal = 0;
        for (const sp of parsedSplits) splitTotal += sp.amount;
        splitTotal = round2(splitTotal);
        if (Math.abs(splitTotal - round2(total.value)) > SPLIT_SUM_TOLERANCE + 1e-9) {
          errors.splits = 'Split amounts add up to ' + splitTotal.toFixed(2) + ', but the total is ' + round2(total.value).toFixed(2) + '. Adjust splits or total.';
        }
      }
    }
    const fields = {
      Date: errors.Date ? '' : date,
      Shop_Name: errors.Shop_Name ? '' : shop,
      Category: cat || '',
      Currency: errors.Currency ? '' : cur,
      Subtotal: (!sub.valid || sub.blank) ? null : sub.value,
      Tax: (!tax.valid || tax.blank) ? null : tax.value,
      Total_Amount: (total.valid && !total.blank) ? total.value : null,
      Payment_Method: normalizePaymentClient(v.Payment_Method),
      Items_Summary: normalizeItemsClient(v.Items_Summary),
      Warranty_Until: (warranty && isValidIsoDate(warranty)) ? warranty : null,
      items: normalizeItemList(parsedItems),
      splits: normalizeSplitList(parsedSplits)
    };
    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      fields: fields,
      isZeroTotal: !!(total.valid && !total.blank && total.value === 0)
    };
  }

  function editorConfidenceInfo(ed, field) {
    if (!ed || !ed.showConfidence) return null;
    const required = REQUIRED_FIELDS.indexOf(field) !== -1;
    const raw = ed.fields ? ed.fields[field] : '';
    const blank = raw === null || raw === undefined || String(raw).trim() === '';
    if (required && blank) return { tone: 'missing', text: "Couldn't read this", iconName: 'alert-triangle' };
    const fc = ed.fieldConfidence;
    if (fc && typeof fc === 'object') {
      const c = fc[field];
      if (typeof c === 'number' && isFinite(c)) {
        if (c < CONFIDENCE_UI_THRESHOLD) return { tone: 'low', text: 'Check this', iconName: 'alert-circle' };
        return { tone: 'high', text: 'Looks clear', iconName: 'check-circle' };
      }
    }
    return null;
  }

  function paintMarker(node, info, extraText) {
    if (!node) return;
    clear(node);
    if (!info) { node.hidden = true; node.className = 'conf-marker'; return; }
    node.hidden = false;
    node.className = 'conf-marker conf-' + info.tone;
    node.appendChild(icon(info.iconName));
    node.appendChild(document.createTextNode(info.text + (extraText || '')));
  }

  function refreshEditorMarker(ed, field) {
    if (!ed || !ed.dom || !ed.dom.fields[field]) return;
    const entry = ed.dom.fields[field];
    if (entry.marker) paintMarker(entry.marker, editorConfidenceInfo(ed, field));
  }

  function setFieldError(ed, field, msg) {
    if (!ed || !ed.dom || !ed.dom.fields[field]) return;
    const entry = ed.dom.fields[field];
    if (entry.error) {
      entry.error.textContent = msg || '';
      entry.error.hidden = !msg;
    }
    if (entry.control) {
      if (msg) entry.control.setAttribute('aria-invalid', 'true');
      else entry.control.removeAttribute('aria-invalid');
    }
  }

  function clearAllEditorErrors(ed) {
    if (!ed) return;
    const gen = $('editorGeneralError');
    if (gen) { gen.hidden = true; gen.textContent = ''; }
    if (ed.dom && ed.dom.fields) {
      for (const k of Object.keys(ed.dom.fields)) setFieldError(ed, k, '');
    }
  }

  function showEditorGeneralError(msg) {
    const gen = $('editorGeneralError');
    if (!gen) return;
    gen.textContent = msg || '';
    gen.hidden = !msg;
    if (msg) { try { gen.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ } }
  }

  function buildDupCard(ed) {
    const related = ed.dupInfo.relatedReceiptId;
    return h('div', { class: 'dup-card', attrs: { role: 'group', 'aria-label': 'Possible duplicate' } },
      h('div', { class: 'dup-title' }, icon('alert-triangle'), 'Possible duplicate'),
      h('p', {
        class: 'dup-text',
        text: 'This looks like receipt ' + related + ' (same date, shop, and total). Keep it if this is a separate purchase, or discard it so it doesn\'t count toward spending.'
      }),
      h('div', { class: 'dup-actions' },
        h('button', {
          class: 'btn btn-primary', type: 'button',
          on: { click: function () { resolveSoftDuplicate({ id: ed.queueId, serverReceiptId: ed.receiptId }, 'keep'); } }
        }, icon('check-circle'), 'Keep anyway'),
        h('button', {
          class: 'btn btn-secondary', type: 'button',
          on: { click: function () { resolveSoftDuplicate({ id: ed.queueId, serverReceiptId: ed.receiptId }, 'discard'); } }
        }, icon('copy'), 'Discard duplicate')
      )
    );
  }

  function buildEditorFields(ed) {
    const wrap = $('editorFields');
    if (!wrap) return;
    clear(wrap);
    ed.dom = { fields: {} };

    function shell(field, labelText, control, opts) {
      opts = opts || {};
      const marker = h('span', { class: 'conf-marker', hidden: true });
      const error = h('p', { class: 'field-error', id: 'ed-' + field + '-error', role: 'alert', hidden: true });
      const controlId = 'ed-' + field;
      if (control.setAttribute && !opts.group) control.setAttribute('id', controlId);
      const labelEl = opts.group
        ? h('span', { class: 'form-label', id: controlId + '-label', text: labelText })
        : h('label', { for: controlId, text: labelText });
      const kids = [h('div', { class: 'field-label-row' }, labelEl, marker)];
      if (opts.help) kids.push(h('p', { class: 'field-help', text: opts.help }));
      kids.push(control);
      if (opts.extra) kids.push(opts.extra);
      kids.push(error);
      const fieldEl = h('div', { class: 'editor-field', dataset: { field: field } }, kids);
      wrap.appendChild(fieldEl);
      ed.dom.fields[field] = { root: fieldEl, control: control, error: error, marker: marker };
      return ed.dom.fields[field];
    }

    function textInput(value, attrs) {
      const input = h('input', { type: 'text', autocomplete: 'off' });
      input.value = value || '';
      if (attrs) for (const k of Object.keys(attrs)) {
        if (k === 'list') input.setAttribute('list', attrs[k]);
        else if (k === 'inputmode') input.setAttribute('inputmode', attrs[k]);
        else if (k === 'maxlength') input.setAttribute('maxlength', attrs[k]);
        else if (k === 'placeholder') input.setAttribute('placeholder', attrs[k]);
        else if (k === 'autocapitalize') input.setAttribute('autocapitalize', attrs[k]);
        else if (k === 'enterkeyhint') input.setAttribute('enterkeyhint', attrs[k]);
      }
      return input;
    }

    function wireText(entry, field) {
      entry.control.setAttribute('aria-describedby', entry.error.id);
      const onEdit = function () {
        ed.fields[field] = entry.control.value;
        ed.dirty = true;
        setFieldError(ed, field, '');
        refreshEditorMarker(ed, field);
        refreshEditorImpact(ed);
        if (field === 'Total_Amount') refreshSplitSummary();
      };
      entry.control.addEventListener('input', onEdit);
      entry.control.addEventListener('change', onEdit);
    }

    // Shop name
    const shopEntry = shell('Shop_Name', 'Shop name', textInput(ed.fields.Shop_Name, { maxlength: '120', placeholder: 'e.g. Meena Bazar', enterkeyhint: 'next' }));
    wireText(shopEntry, 'Shop_Name');

    // Date
    const dateInput = h('input', { type: 'date' });
    dateInput.value = ed.fields.Date || '';
    const dateEntry = shell('Date', 'Date', dateInput);
    wireText(dateEntry, 'Date');

    // Total
    const totalEntry = shell('Total_Amount', 'Total amount', textInput(ed.fields.Total_Amount, { inputmode: 'decimal', placeholder: '0.00', enterkeyhint: 'next' }));
    wireText(totalEntry, 'Total_Amount');

    // Currency
    const curEntry = shell('Currency', 'Currency', textInput(ed.fields.Currency, { list: 'currencyList', maxlength: '8', placeholder: 'BDT', autocapitalize: 'characters', enterkeyhint: 'next' }));
    wireText(curEntry, 'Currency');

    // Category pills
    function choiceGroup(field, labelText, options, currentValue, opts) {
      opts = opts || {};
      const group = h('div', { class: 'choice-pills', attrs: { role: 'radiogroup', 'aria-labelledby': 'ed-' + field + '-label' } });
      const buttons = [];
      for (const opt of options) {
        const val = typeof opt === 'string' ? opt : opt.value;
        const text = typeof opt === 'string' ? opt : opt.label;
        const b = h('button', {
          class: 'choice-pill', type: 'button',
          attrs: { role: 'radio', 'aria-checked': val === currentValue ? 'true' : 'false', tabindex: val === currentValue ? '0' : '-1' },
          dataset: { value: val },
          on: { click: function () { select(val); } }
        }, text);
        buttons.push(b);
        group.appendChild(b);
      }
      function select(val) {
        ed.fields[field] = val;
        ed.dirty = true;
        for (const b of buttons) {
          const on = b.dataset.value === val;
          b.setAttribute('aria-checked', on ? 'true' : 'false');
          b.setAttribute('tabindex', on ? '0' : '-1');
        }
        // If nothing was selected yet and the user picked one, make sure a tab stop exists.
        setFieldError(ed, field, '');
        refreshEditorMarker(ed, field);
        refreshEditorImpact(ed);
      }
      if (!buttons.some((b) => b.getAttribute('tabindex') === '0') && buttons.length) buttons[0].setAttribute('tabindex', '0');
      group.addEventListener('keydown', function (ev) {
        const idx = buttons.indexOf(document.activeElement);
        if (idx === -1) return;
        let next = -1;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (idx + 1) % buttons.length;
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (idx - 1 + buttons.length) % buttons.length;
        else if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); buttons[idx].click(); return; }
        if (next !== -1) {
          ev.preventDefault();
          buttons[next].focus();
          select(buttons[next].dataset.value);
        }
      });
      const entry = shell(field, labelText, group, { group: true });
      entry.pills = buttons;
      entry.control.setAttribute('aria-describedby', entry.error.id);
      return entry;
    }

    choiceGroup('Category', 'Category', CATEGORIES, ed.fields.Category || '');

    const payOptions = [{ value: '', label: 'Not set' }].concat(PAYMENT_METHODS.map((p) => ({ value: p, label: p })));
    choiceGroup('Payment_Method', 'Payment method', payOptions, ed.fields.Payment_Method || '');

    // Subtotal / Tax
    const subEntry = shell('Subtotal', 'Subtotal (optional)', textInput(ed.fields.Subtotal, { inputmode: 'decimal', placeholder: '0.00', enterkeyhint: 'next' }));
    wireText(subEntry, 'Subtotal');
    const taxEntry = shell('Tax', 'Tax (optional)', textInput(ed.fields.Tax, { inputmode: 'decimal', placeholder: '0.00', enterkeyhint: 'next' }));
    wireText(taxEntry, 'Tax');

    // Items summary
    const itemsInput = h('textarea', { rows: '3', maxlength: '2000', placeholder: 'e.g. Rice 5kg x1 @ 750; Milk 1L x2 @ 90' });
    itemsInput.value = ed.fields.Items_Summary || '';
    const itemsEntry = shell('Items_Summary', 'Items (optional)', itemsInput);
    wireText(itemsEntry, 'Items_Summary');

    // Structured item lines (optional; drive price history + leak detection)
    if (!Array.isArray(ed.fields.items)) ed.fields.items = [];
    const itemLinesWrap = h('div', { class: 'item-lines-list', id: 'ed-items-lines' });
    const itemsGroup = h('div', { class: 'item-lines', attrs: { tabindex: '-1' } });
    function renderItemLines() {
      clear(itemLinesWrap);
      const rows = ed.fields.items || [];
      if (!rows.length) {
        itemLinesWrap.appendChild(h('p', { class: 'item-lines-empty', text: 'No item lines yet. Add them to track unit prices over time.' }));
      }
      rows.forEach(function (row, idx) {
        if (!row || typeof row !== 'object') { row = blankItemRow(); ed.fields.items[idx] = row; }
        function itemInput(key, placeholder, ariaLabel, extra) {
          const input = h('input', { type: 'text', autocomplete: 'off', placeholder: placeholder, attrs: { 'aria-label': ariaLabel } });
          if (extra) for (const k of Object.keys(extra)) input.setAttribute(k, extra[k]);
          input.value = row[key] === undefined || row[key] === null ? '' : String(row[key]);
          input.dataset.itemField = key;
          const onEdit = function () {
            ed.fields.items[idx][key] = input.value;
            ed.dirty = true;
            setFieldError(ed, 'items', '');
          };
          input.addEventListener('input', onEdit);
          input.addEventListener('change', onEdit);
          return input;
        }
        const line = h('div', { class: 'item-line', dataset: { index: String(idx) } },
          itemInput('name', 'Item name', 'Item ' + (idx + 1) + ' name', { maxlength: '120' }),
          h('div', { class: 'item-line-nums' },
            itemInput('quantity', 'Qty', 'Item ' + (idx + 1) + ' quantity', { inputmode: 'decimal', maxlength: '12' }),
            itemInput('unit', 'Unit', 'Item ' + (idx + 1) + ' unit', { maxlength: '16' }),
            itemInput('unitPrice', 'Unit price', 'Item ' + (idx + 1) + ' unit price', { inputmode: 'decimal', maxlength: '16' }),
            h('button', {
              class: 'icon-btn item-remove', type: 'button', attrs: { 'aria-label': 'Remove item ' + (idx + 1) },
              on: { click: function () {
                ed.fields.items.splice(idx, 1);
                ed.dirty = true;
                setFieldError(ed, 'items', '');
                renderItemLines();
              } }
            }, icon('trash'))
          )
        );
        itemLinesWrap.appendChild(line);
      });
    }
    const itemAddBtn = h('button', {
      class: 'btn btn-secondary item-add-btn', type: 'button',
      on: { click: function () {
        if (!Array.isArray(ed.fields.items)) ed.fields.items = [];
        if (ed.fields.items.length >= MAX_ITEMS_PER_RECEIPT) {
          setFieldError(ed, 'items', 'Up to ' + MAX_ITEMS_PER_RECEIPT + ' item lines per receipt.');
          return;
        }
        ed.fields.items.push(blankItemRow());
        ed.dirty = true;
        setFieldError(ed, 'items', '');
        renderItemLines();
        const inputs = itemLinesWrap.querySelectorAll('.item-line:last-child input');
        if (inputs.length) { try { inputs[0].focus(); } catch (e) { /* ignore */ } }
      } }
    }, icon('plus'), 'Add item line');
    itemsGroup.appendChild(itemLinesWrap);
    itemsGroup.appendChild(itemAddBtn);
    const itemLinesEntry = shell('items', 'Item lines (optional)', itemsGroup, { group: true, help: 'Name, quantity and unit price for each line. Used for price history and leak alerts.' });
    itemLinesEntry.control.setAttribute('aria-describedby', itemLinesEntry.error.id);
    renderItemLines();

    // v2: split across categories (optional; split amounts must add up to the total)
    if (!Array.isArray(ed.fields.splits)) ed.fields.splits = [];
    const splitLinesWrap = h('div', { class: 'split-lines-list', id: 'ed-splits-lines' });
    const splitSumEl = h('p', { class: 'split-sum', id: 'ed-splits-sum', attrs: { 'aria-live': 'polite' } });
    const splitsGroup = h('div', { class: 'item-lines split-lines' });
    function refreshSplitSummary() {
      const rows = Array.isArray(ed.fields.splits) ? ed.fields.splits : [];
      let sum = 0, count = 0, bad = false;
      for (const row of rows) {
        if (!row) continue;
        const cat = String(row.category || '').trim();
        const amtText = String(row.amount === undefined || row.amount === null ? '' : row.amount).trim();
        if (!cat && !amtText) continue;
        count++;
        const amt = parseAmountClient(amtText);
        if (!(amt.valid && !amt.blank && amt.value > 0)) { bad = true; continue; }
        sum += amt.value;
      }
      sum = round2(sum);
      if (!count) {
        splitSumEl.textContent = 'No splits — the whole receipt counts toward the chosen category.';
        splitSumEl.className = 'split-sum';
        return;
      }
      const totalParsed = parseAmountClient(ed.fields.Total_Amount);
      if (bad || !(totalParsed.valid && !totalParsed.blank)) {
        splitSumEl.textContent = 'Splits: ' + sum.toFixed(2) + ' so far — finish each split line and the total to check they match.';
        splitSumEl.className = 'split-sum is-bad';
        return;
      }
      const totalVal = round2(totalParsed.value);
      if (Math.abs(sum - totalVal) <= SPLIT_SUM_TOLERANCE + 1e-9) {
        splitSumEl.textContent = 'Splits add up to ' + sum.toFixed(2) + ' of ' + totalVal.toFixed(2) + ' ✓';
        splitSumEl.className = 'split-sum is-ok';
      } else {
        splitSumEl.textContent = 'Splits add up to ' + sum.toFixed(2) + ', but the total is ' + totalVal.toFixed(2) + '. Adjust splits or total.';
        splitSumEl.className = 'split-sum is-bad';
      }
    }
    function renderSplitLines() {
      clear(splitLinesWrap);
      const rows = ed.fields.splits || [];
      if (!rows.length) {
        splitLinesWrap.appendChild(h('p', { class: 'item-lines-empty', text: 'No splits. Add split lines only when one receipt covers more than one category.' }));
      }
      rows.forEach(function (row, idx) {
        if (!row || typeof row !== 'object') { row = blankSplitRow(); ed.fields.splits[idx] = row; }
        const select = h('select', { class: 'split-cat', attrs: { 'aria-label': 'Split ' + (idx + 1) + ' category' } },
          h('option', { value: '', text: 'Category' }),
          CATEGORIES.map((c) => h('option', { value: c, text: c }))
        );
        select.value = row.category || '';
        select.addEventListener('change', function () {
          ed.fields.splits[idx].category = select.value;
          ed.dirty = true;
          setFieldError(ed, 'splits', '');
          refreshSplitSummary();
        });
        const amtInput = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Amount', attrs: { 'aria-label': 'Split ' + (idx + 1) + ' amount', inputmode: 'decimal', maxlength: '16' } });
        amtInput.value = row.amount === undefined || row.amount === null ? '' : String(row.amount);
        const onAmt = function () {
          ed.fields.splits[idx].amount = amtInput.value;
          ed.dirty = true;
          setFieldError(ed, 'splits', '');
          refreshSplitSummary();
        };
        amtInput.addEventListener('input', onAmt);
        amtInput.addEventListener('change', onAmt);
        const noteInput = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Note or items (optional)', attrs: { 'aria-label': 'Split ' + (idx + 1) + ' note or items', maxlength: '300' } });
        noteInput.value = row.items || '';
        const onNote = function () {
          ed.fields.splits[idx].items = noteInput.value;
          ed.dirty = true;
        };
        noteInput.addEventListener('input', onNote);
        noteInput.addEventListener('change', onNote);
        const line = h('div', { class: 'split-line', dataset: { index: String(idx) } },
          h('div', { class: 'split-line-main' },
            select,
            amtInput,
            h('button', {
              class: 'icon-btn item-remove', type: 'button', attrs: { 'aria-label': 'Remove split ' + (idx + 1) },
              on: { click: function () {
                ed.fields.splits.splice(idx, 1);
                ed.dirty = true;
                setFieldError(ed, 'splits', '');
                renderSplitLines();
                refreshSplitSummary();
                refreshEditorImpact(ed);
              } }
            }, icon('trash'))
          ),
          noteInput
        );
        splitLinesWrap.appendChild(line);
      });
      refreshSplitSummary();
    }
    const splitAddBtn = h('button', {
      class: 'btn btn-secondary item-add-btn', type: 'button',
      on: { click: function () {
        if (!Array.isArray(ed.fields.splits)) ed.fields.splits = [];
        if (ed.fields.splits.length >= MAX_SPLITS_PER_RECEIPT) {
          setFieldError(ed, 'splits', 'Up to ' + MAX_SPLITS_PER_RECEIPT + ' split lines per receipt.');
          return;
        }
        ed.fields.splits.push(blankSplitRow());
        ed.dirty = true;
        setFieldError(ed, 'splits', '');
        renderSplitLines();
        const first = splitLinesWrap.querySelector('.split-line:last-child select');
        if (first) { try { first.focus(); } catch (e) { /* ignore */ } }
      } }
    }, icon('split'), 'Add split');
    splitsGroup.appendChild(splitLinesWrap);
    splitsGroup.appendChild(splitSumEl);
    splitsGroup.appendChild(splitAddBtn);
    const splitsEntry = shell('splits', 'Split across categories (optional)', splitsGroup, { group: true, help: 'Split amounts must add up to the total. Category totals use the split amounts; the receipt is still counted once.' });
    splitsEntry.control.setAttribute('aria-describedby', splitsEntry.error.id);
    renderSplitLines();

    // Warranty
    const warrantyInput = h('input', { type: 'date' });
    warrantyInput.value = ed.fields.Warranty_Until || '';
    const warrantyEntry = shell('Warranty_Until', 'Warranty ends (optional)', warrantyInput, { help: "Leave blank if the receipt doesn't mention a warranty." });
    wireText(warrantyEntry, 'Warranty_Until');

    // Paint initial confidence markers and the runway impact preview.
    for (const field of EDITABLE_KEYS) refreshEditorMarker(ed, field);
    refreshEditorImpact(ed);
  }

  /** What this receipt does to runway if saved with the editor's current values. */
  function computeEditorImpact(ed) {
    if (!ed) return null;
    const summary = computeBudgetSummary();
    if (!(summary.budget > 0)) return { hasBudget: false };
    let existingRow = null;
    if (ed.kind === 'cache' && ed.receiptId) {
      existingRow = state.cache.find(function (r) { return r && r.receiptId === ed.receiptId; }) || null;
    } else if (ed.kind === 'queue-review' || ed.kind === 'queue-edit-op') {
      existingRow = ed.receiptId ? (state.cache.find(function (r) { return r && r.receiptId === ed.receiptId; }) || null) : null;
    }
    const baseStatus = existingRow ? (rowStatus(existingRow) || 'verified') : 'verified';
    const nextStatus = baseStatus === 'duplicate' ? 'duplicate' : 'verified';
    const parsed = parseFormFields(ed.fields || {});
    const fields = parsed.fields || {};
    const oldContribution = existingRow
      ? runwayContributionOf(rowFields(existingRow), baseStatus, summary.base, summary.monthKey, summary.today) : 0;
    const newContribution = runwayContributionOf(fields, nextStatus, summary.base, summary.monthKey, summary.today);
    const spendAfter = round2(summary.spend - oldContribution + newContribution);
    const runwayAfter = round2(summary.budget - spendAfter);
    const safeAfter = roundToCurrency(Math.max(0, runwayAfter) / summary.daysLeft, summary.base);
    const delta = round2(newContribution - oldContribution);
    return {
      hasBudget: true, base: summary.base, spendAfter: spendAfter, runwayAfter: runwayAfter,
      safeAfter: safeAfter, delta: delta, oldContribution: oldContribution,
      newContribution: newContribution, daysLeft: summary.daysLeft,
      overBudget: runwayAfter < 0, counts: newContribution > 0
    };
  }

  function refreshEditorImpact(ed) {
    const el = $('editorRunwayImpact');
    if (!el) return;
    clear(el);
    if (!ed) { el.hidden = true; return; }
    const info = computeEditorImpact(ed);
    if (!info) { el.hidden = true; return; }
    el.hidden = false;
    el.className = 'impact-preview';
    if (!info.hasBudget) {
      el.appendChild(h('p', { class: 'impact-line', text: 'Set a monthly budget to see how this receipt changes your runway.' }));
      return;
    }
    const d = info.delta;
    const deltaText = d > 0
      ? '(−' + formatMoneyShort(d, info.base) + ')'
      : d < 0
        ? '(+' + formatMoneyShort(Math.abs(d), info.base) + ')'
        : '(−' + formatMoneyShort(0, info.base) + ')';
    const runwayText = info.runwayAfter < 0
      ? '−' + formatMoneyShort(Math.abs(info.runwayAfter), info.base)
      : formatMoneyShort(info.runwayAfter, info.base);
    let line = 'After this: runway ' + runwayText + ' ' + deltaText +
      ', safe-to-spend ' + formatMoneyShort(info.safeAfter, info.base) + '/day';
    if (info.overBudget) line += ' · over budget';
    el.appendChild(h('p', { class: 'impact-line', text: line }));
    if (!info.counts && (info.oldContribution > 0 || info.delta !== 0)) {
      el.appendChild(h('p', { class: 'impact-note', text: "This receipt won't count toward this month's budget (duplicate, other currency, or outside this month)." }));
    }
  }

  function focusFirstEditorIssue() {
    const ed = state.editor;
    if (!ed) return;
    const wrap = $('editorFields');
    if (!wrap) return;
    const issue = wrap.querySelector('.conf-missing, .conf-low');
    if (issue) {
      const fieldEl = issue.closest('.editor-field');
      if (fieldEl) { try { fieldEl.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ } }
    }
  }

  function showEditor(ed) {
    if (state.sheet) closeSheet(true);
    state.editor = ed;
    const titleEl = $('editorTitle');
    if (titleEl) titleEl.textContent = ed.title || 'Receipt';
    const chipWrap = $('editorStatusChip');
    if (chipWrap) { clear(chipWrap); if (ed.chip) chipWrap.appendChild(ed.chip); }

    const dupWrap = $('editorDupWarning');
    if (dupWrap) {
      clear(dupWrap);
      if (ed.dupInfo && ed.dupInfo.relatedReceiptId && ed.queueId) dupWrap.appendChild(buildDupCard(ed));
    }

    const voiceNoteEl = $('editorVoiceNote');
    if (voiceNoteEl) {
      clear(voiceNoteEl);
      const summary = String(ed.voiceSummary || '').trim();
      const note = String(ed.voiceNote || '').trim();
      if (summary || note) {
        voiceNoteEl.hidden = false;
        if (summary) voiceNoteEl.appendChild(h('p', { class: 'voice-summary', text: 'Heard: “' + summary + '”' }));
        if (note) voiceNoteEl.appendChild(h('p', { class: 'voice-note-text' }, icon('mic'), h('span', { text: note })));
      } else {
        voiceNoteEl.hidden = true;
      }
    }

    const editorVoiceBtn = $('editorVoiceBtn');
    if (editorVoiceBtn) {
      const canAdjust = !!(ed.receiptId && (ed.kind === 'cache' || ed.kind === 'queue-review' || ed.kind === 'queue-edit-op'));
      editorVoiceBtn.hidden = !canAdjust;
      editorVoiceBtn.disabled = false;
    }

    const imgWrap = $('editorImageWrap'), img = $('editorImage');
    if (imgWrap && img) {
      if (ed.imageSrc) {
        img.setAttribute('src', ed.imageSrc);
        imgWrap.hidden = false;
        imgWrap.open = false;
      } else {
        img.removeAttribute('src');
        imgWrap.hidden = true;
        imgWrap.open = false;
      }
    }

    buildEditorFields(ed);
    const gen = $('editorGeneralError');
    if (gen) { gen.hidden = true; gen.textContent = ''; }
    const saveBtn = $('editorSaveBtn');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = ed.saveLabel || 'Save changes'; }
    const cancelBtn = $('editorCancelBtn');
    if (cancelBtn) cancelBtn.textContent = ed.cancelLabel || 'Cancel';

    const page = $('editorPage');
    if (page) page.hidden = false;
    document.body.classList.add('subpage-open');
    const app = $('app');
    if (app) {
      app.setAttribute('aria-hidden', 'true');
      try { if ('inert' in app) app.inert = true; } catch (e) { /* ignore */ }
    }
    try { if (titleEl) titleEl.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    if (ed.scrollToIssue) setTimeout(focusFirstEditorIssue, 90);
  }

  function closeEditor(opts) {
    const ed = state.editor;
    if (!ed) return;
    state.editor = null;
    const page = $('editorPage');
    if (page) page.hidden = true;
    document.body.classList.remove('subpage-open');
    const app = $('app');
    if (app) {
      app.removeAttribute('aria-hidden');
      try { if ('inert' in app) app.inert = false; } catch (e) { /* ignore */ }
    }
    const img = $('editorImage');
    if (img) img.removeAttribute('src');
    const dupWrap = $('editorDupWarning');
    if (dupWrap) clear(dupWrap);
    const voiceNoteEl = $('editorVoiceNote');
    if (voiceNoteEl) { clear(voiceNoteEl); voiceNoteEl.hidden = true; }
    const editorVoiceBtn = $('editorVoiceBtn');
    if (editorVoiceBtn) { editorVoiceBtn.hidden = true; editorVoiceBtn.disabled = false; }
    const chipWrap = $('editorStatusChip');
    if (chipWrap) clear(chipWrap);
    const fieldsWrap = $('editorFields');
    if (fieldsWrap) clear(fieldsWrap);
    const gen = $('editorGeneralError');
    if (gen) { gen.hidden = true; gen.textContent = ''; }
    const impact = $('editorRunwayImpact');
    if (impact) { impact.hidden = true; clear(impact); }
    if (!opts || !opts.skipFocus) {
      let target = ed.returnFocus && document.contains(ed.returnFocus) ? ed.returnFocus : null;
      if (!target) target = document.querySelector('.tab[aria-current="page"]');
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
    }
  }

  function closeEditorIfOpen() {
    if (state.editor) closeEditor({ skipFocus: true });
  }

  /* -------------------------------------------------------------- openers */
  function openManualEditor(opts) {
    opts = opts || {};
    let ed = null;
    if (opts.queueId) {
      dbGet('queue', opts.queueId).then(function (item) {
        if (!item) { toast('error', 'That queue item no longer exists.'); refreshData().then(renderAll); return; }
        if (item.serverReceiptId) { openQueueEditor(item.id, opts.returnFocus); return; }
        if (item.pendingOp === 'manual') {
          const src = (item.manualData && item.manualData.fields) || item.extractedData || {};
          const fields = formValuesFromFields(src);
          if (!fields.Date) fields.Date = todayIso();
          if (!fields.Currency) fields.Currency = settings.baseCurrency || '';
          showEditor({
            kind: 'queue-manual', queueId: item.id, receiptId: null,
            fields: fields, baseline: canonicalFromAny(src), fieldConfidence: null,
            dupInfo: null, imageSrc: item.previewDataUrl || null,
            title: 'Edit manual entry', chip: chip('Queued', 'neutral', 'cloud'),
            saveLabel: 'Save changes', cancelLabel: 'Cancel', showConfidence: false,
            scrollToIssue: false, returnFocus: opts.returnFocus || null, dirty: false
          });
        } else {
          // Pending capture: convert it into a manual entry.
          const src = opts.prefill || item.extractedData || {};
          const fields = formValuesFromFields(src);
          if (!fields.Date) fields.Date = todayIso();
          if (!fields.Currency) fields.Currency = settings.baseCurrency || '';
          showEditor({
            kind: 'queue-capture-convert', queueId: item.id, receiptId: null,
            fields: fields, baseline: null, fieldConfidence: null,
            dupInfo: null, imageSrc: item.previewDataUrl || null,
            title: 'Manual entry', chip: chip('Manual', 'neutral', 'edit'),
            saveLabel: 'Save receipt', cancelLabel: 'Cancel', showConfidence: false,
            scrollToIssue: false, returnFocus: opts.returnFocus || null, dirty: false
          });
        }
      }).catch(function () { toast('error', ERROR_COPY.STORAGE); });
      return;
    }
    const fields = blankFormValues();
    if (opts.prefill) {
      const src = formValuesFromFields(opts.prefill);
      for (const k of Object.keys(fields)) if (src[k]) fields[k] = src[k];
      if (!fields.Date) fields.Date = todayIso();
      if (!fields.Currency) fields.Currency = settings.baseCurrency || '';
    }
    showEditor({
      kind: 'manual-new', queueId: null, receiptId: null,
      fields: fields, baseline: null, fieldConfidence: null,
      dupInfo: null, imageSrc: null,
      title: 'Manual entry', chip: chip('Manual', 'neutral', 'edit'),
      saveLabel: 'Save receipt', cancelLabel: 'Cancel', showConfidence: false,
      scrollToIssue: false, returnFocus: opts.returnFocus || null, dirty: false
    });
  }

  function openQueueEditor(queueId, triggerEl) {
    if (!queueId) return;
    dbGet('queue', queueId).then(function (item) {
      if (!item) { toast('error', 'That queue item no longer exists.'); refreshData().then(renderAll); return; }
      if (item.pendingOp === 'delete') { toast('info', "This change is waiting to sync and can't be edited."); return; }
      if (!item.serverReceiptId && (item.pendingOp === 'manual' || item.pendingOp === 'capture')) {
        openManualEditor({ queueId: item.id, returnFocus: triggerEl });
        return;
      }
      const targetId = item.serverReceiptId || item.updateReceiptId || null;
      const cacheRow = targetId ? (state.cache.find((r) => r && r.receiptId === targetId) || null) : null;
      const isReview = !!item.serverReceiptId;
      const pendingUpdate = item.pendingOp === 'update';
      const src = item.extractedData || (cacheRow ? cacheRow.fields : {}) || {};
      let baselineFields = src;
      if (pendingUpdate && item.backupReceipt && item.backupReceipt.fields) baselineFields = item.backupReceipt.fields;
      else if (!pendingUpdate && cacheRow) baselineFields = cacheRow.fields;
      const fc = pendingUpdate ? null : (item.fieldConfidence || (cacheRow && cacheRow.fieldConfidence) || null);
      const statusForChip = (cacheRow && rowStatus(cacheRow)) || (src && src.Status) || item.reviewStatus || 'verified';
      const fields = formValuesFromFields(src);
      showEditor({
        kind: isReview ? 'queue-review' : 'queue-edit-op',
        queueId: item.id,
        receiptId: targetId,
        fields: fields,
        baseline: canonicalFromAny(baselineFields),
        fieldConfidence: fc,
        dupInfo: (item.relatedReceiptId && !pendingUpdate) ? { relatedReceiptId: item.relatedReceiptId } : null,
        imageSrc: item.previewDataUrl || (cacheRow && cacheRow.imagePreview) || null,
        title: isReview ? 'Review receipt' : 'Edit receipt',
        chip: statusChip(statusForChip),
        saveLabel: 'Save changes', cancelLabel: 'Cancel',
        showConfidence: !!(fc && typeof fc === 'object'),
        scrollToIssue: isReview && !pendingUpdate && !!(fc && typeof fc === 'object'),
        returnFocus: triggerEl || null, dirty: false
      });
    }).catch(function () { toast('error', ERROR_COPY.STORAGE); });
  }

  function openReceiptEditorById(receiptId, triggerEl) {
    if (!receiptId) return;
    const candidates = state.queue.filter(function (it) {
      if (!it) return false;
      if (it.status === 'duplicate' || it.status === 'syncing') return false;
      if (it.pendingOp !== null && it.pendingOp !== undefined && it.pendingOp !== 'update') return false;
      return it.serverReceiptId === receiptId || it.updateReceiptId === receiptId;
    });
    if (candidates.length) {
      const preferred = candidates.find(function (it) { return it.status === 'needs_review'; }) || candidates[0];
      openQueueEditor(preferred.id, triggerEl);
      return;
    }
    const row = state.cache.find(function (r) { return r && r.receiptId === receiptId; });
    if (!row) {
      toast('error', "That receipt isn't on this device anymore.");
      refreshData().then(renderAll);
      return;
    }
    const status = rowStatus(row) || 'verified';
    const fc = row.fieldConfidence || null;
    showEditor({
      kind: 'cache', queueId: null, receiptId: row.receiptId,
      fields: formValuesFromFields(row.fields),
      baseline: canonicalFromAny(row.fields),
      fieldConfidence: fc,
      dupInfo: null,
      imageSrc: row.imagePreview || null,
      title: status === 'needs_review' ? 'Review receipt' : 'Edit receipt',
      chip: statusChip(status),
      saveLabel: 'Save changes', cancelLabel: 'Cancel',
      showConfidence: !!(fc && typeof fc === 'object'),
      scrollToIssue: status === 'needs_review' && !!(fc && typeof fc === 'object'),
      returnFocus: triggerEl || null, dirty: false
    });
  }


  /* --------------------------------------------------------- editor saving */
  function userError(msg) {
    const err = new Error(msg);
    err.userMessage = msg;
    return err;
  }

  function afterSaveToast(onlineMsg, offlineMsg) {
    if (!isConfigured()) toast('success', 'Saved to the queue. Connect your backend in Vault & Sync to sync it.');
    else if (state.offline) toast('success', offlineMsg || 'Saved offline. It will sync when you are online.');
    else toast('success', onlineMsg);
  }

  async function handleEditorSubmit(ev) {
    if (ev) ev.preventDefault();
    const ed = state.editor;
    if (!ed) return;
    clearAllEditorErrors(ed);
    const parsed = parseFormFields(ed.fields);
    if (!parsed.ok) {
      for (const k of Object.keys(parsed.errors)) setFieldError(ed, k, parsed.errors[k]);
      const firstKey = EDITABLE_KEYS.find((k) => parsed.errors[k]);
      if (firstKey && ed.dom && ed.dom.fields[firstKey]) {
        const entry = ed.dom.fields[firstKey];
        try { entry.control.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        try { entry.root.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
      }
      return;
    }
    const saveBtn = $('editorSaveBtn');
    if (saveBtn) saveBtn.disabled = true;
    try {
      if (ed.kind === 'manual-new' || ed.kind === 'queue-manual' || ed.kind === 'queue-capture-convert') {
        let zeroConfirmed = false;
        if (parsed.isZeroTotal) {
          const ok = await confirmSheet({
            title: 'Save a zero-total receipt?',
            message: "This receipt's total is 0. Save it only if that's really what the receipt says.",
            confirmLabel: 'Save anyway', cancelLabel: 'Go back', returnFocus: saveBtn
          });
          if (!ok) return;
          zeroConfirmed = true;
        }
        await saveManualKind(ed, parsed.fields, zeroConfirmed);
      } else {
        await saveUpdateKind(ed, parsed.fields);
      }
    } catch (err) {
      if (state.editor === ed) {
        showEditorGeneralError((err && (err.userMessage || err.message)) || 'Something went wrong while saving.');
      }
    } finally {
      if (saveBtn && state.editor === ed) saveBtn.disabled = false;
    }
  }

  async function saveManualKind(ed, fields, zeroConfirmed) {
    const now = nowIso();
    // Voice-prefilled receipts carry the AI extraction Confidence so the backend
    // applies the normal Confidence / Status flow when the user confirms.
    let voiceConf = (ed.kind === 'manual-new' && typeof ed.voiceConfidence === 'number' && isFinite(ed.voiceConfidence))
      ? ed.voiceConfidence : null;
    let existingItem = null;
    if (ed.kind !== 'manual-new') {
      try { existingItem = await dbGet('queue', ed.queueId); } catch (e) { existingItem = null; }
      if (voiceConf === null && existingItem && existingItem.manualData && existingItem.manualData.fields &&
          typeof existingItem.manualData.fields.Confidence === 'number' && isFinite(existingItem.manualData.fields.Confidence)) {
        voiceConf = existingItem.manualData.fields.Confidence;
      }
    }
    if (voiceConf !== null) {
      voiceConf = Math.round(Math.max(0, Math.min(1, voiceConf)) * 100) / 100;
      fields.Confidence = voiceConf;
    }
    const softKey = makeSoftKeyClient(fields);
    const data = Object.assign({}, fields);
    try {
      if (ed.kind === 'manual-new') {
        const item = {
          id: uid(), createdAt: now, updatedAt: now, source: 'manual', status: 'queued', pendingOp: 'manual',
          attempts: 0, nextAttemptAt: null, lastError: null, mimeType: '', imageBase64: null, imageHash: null,
          softKey: softKey, previewDataUrl: null, extractedData: data, fieldConfidence: null,
          serverReceiptId: null, reviewStatus: null, relatedReceiptId: null,
          manualData: { fields: fields, confirmZeroTotal: zeroConfirmed, confirmDuplicate: false }
        };
        await dbPut('queue', item);
      } else {
        const item = existingItem || await dbGet('queue', ed.queueId);
        if (!item) throw userError('This queue item no longer exists. Close the editor and check the queue.');
        if (item.status === 'syncing') throw userError('This item is already syncing. Try again in a moment.');
        item.pendingOp = 'manual';
        item.status = 'queued';
        item.attempts = 0;
        item.nextAttemptAt = null;
        item.lastError = null;
        item.updatedAt = now;
        item.manualData = { fields: fields, confirmZeroTotal: zeroConfirmed, confirmDuplicate: false };
        item.extractedData = data;
        item.softKey = softKey;
        if (ed.kind === 'queue-capture-convert') {
          item.imageBase64 = null;
          if (!/^[0-9a-f]{64}$/.test(String(item.imageHash || ''))) item.imageHash = null;
        }
        await dbPut('queue', item);
      }
    } catch (err) {
      if (err && err.userMessage) throw err;
      throw userError("Couldn't save on this device (storage blocked or full). Nothing was queued.");
    }
    const wasEdit = ed.kind !== 'manual-new';
    closeEditor();
    await refreshData();
    renderAll();
    afterSaveToast(wasEdit ? 'Manual entry updated.' : 'Manual receipt queued.',
      wasEdit ? 'Changes saved offline. They will sync when you are online.' : 'Manual receipt saved offline. It will sync when you are online.');
    triggerDrain(0);
  }

  async function saveUpdateKind(ed, fields) {
    const now = nowIso();
    const parsedCanonical = canonicalFromAny(fields);

    if (ed.kind === 'cache') {
      const cacheRow = state.cache.find((r) => r && r.receiptId === ed.receiptId);
      if (!cacheRow) { showEditorGeneralError("This receipt is no longer on this device."); return; }
      const changes = diffFields(parsedCanonical, cacheRow.fields);
      if (!Object.keys(changes).length) { toast('info', 'No changes to save.'); return; }
      const baseStatus = rowStatus(cacheRow) || 'verified';
      if (baseStatus === 'needs_review') changes.Status = 'verified';
      const newStatus = changes.Status || baseStatus;
      const backup = cloneCacheRow(cacheRow);
      const op = {
        id: uid(), createdAt: now, updatedAt: now, source: 'edit', status: 'queued', pendingOp: 'update',
        updateReceiptId: cacheRow.receiptId, updateChanges: changes, backupReceipt: backup,
        attempts: 0, nextAttemptAt: null, lastError: null, mimeType: '', imageBase64: null, imageHash: null,
        softKey: makeSoftKeyClient(fields), previewDataUrl: null,
        extractedData: Object.assign({}, parsedCanonical, { Status: newStatus }), fieldConfidence: null,
        serverReceiptId: null, reviewStatus: null, relatedReceiptId: null, manualData: null
      };
      const nextCache = {
        receiptId: cacheRow.receiptId,
        timestamp: cacheRow.timestamp || now,
        fields: normalizeCacheFields(Object.assign({}, cacheRow.fields, parsedCanonical, { Status: newStatus }), newStatus, cacheRow.fields.items, cacheRow.fields.splits),
        fieldConfidence: cacheRow.fieldConfidence || null,
        imagePreview: cacheRow.imagePreview || null,
        imageMasked: !!cacheRow.imageMasked,
        updatedAt: now
      };
      try {
        await dbPut('queue', op);
        await dbPut('cache', nextCache);
      } catch (e) {
        throw userError("Couldn't save your changes on this device (storage blocked or full).");
      }
      closeEditor();
      await refreshData();
      renderAll();
      afterSaveToast('Changes saved — syncing to your Sheet.', 'Changes saved offline. They will sync when you are online.');
      triggerDrain(0);
      return;
    }

    // Queue-backed update (review item or pending edit operation)
    const item = await dbGet('queue', ed.queueId);
    if (!item) throw userError('This queue item no longer exists. Close the editor and check the queue.');
    if (item.status === 'syncing') throw userError('This item is already syncing. Try again in a moment.');
    const targetId = item.serverReceiptId || item.updateReceiptId || ed.receiptId;
    if (!targetId) throw userError('This item has no receipt to update.');
    const cacheRow = state.cache.find((r) => r && r.receiptId === targetId) || null;
    let baselineFields = null;
    let backup = item.backupReceipt || null;
    if (item.pendingOp === 'update' && item.backupReceipt && item.backupReceipt.fields) {
      baselineFields = item.backupReceipt.fields;
    } else if (cacheRow) {
      baselineFields = cacheRow.fields;
      if (!backup) backup = cloneCacheRow(cacheRow);
    } else {
      baselineFields = item.extractedData || {};
    }
    const changes = diffFields(parsedCanonical, baselineFields);
    const baseStatus = String((baselineFields && baselineFields.Status) || (cacheRow && rowStatus(cacheRow)) || 'verified').toLowerCase();
    if (ed.kind === 'queue-review') changes.Status = 'verified';
    else if (baseStatus === 'needs_review') changes.Status = 'verified';
    if (!Object.keys(changes).length) {
      if (ed.kind === 'queue-review') changes.Status = 'verified';
      else { toast('info', 'No changes to save.'); return; }
    }
    const newStatus = changes.Status || baseStatus || 'verified';

    item.pendingOp = 'update';
    item.updateReceiptId = targetId;
    item.updateChanges = changes;
    item.backupReceipt = backup;
    item.extractedData = Object.assign({}, parsedCanonical, { Status: newStatus });
    item.softKey = makeSoftKeyClient(fields);
    item.fieldConfidence = null;
    item.status = 'queued';
    item.attempts = 0;
    item.nextAttemptAt = null;
    item.lastError = null;
    item.updatedAt = now;

    const baseFields = (cacheRow && cacheRow.fields) || (backup && backup.fields) || {};
    const nextCache = {
      receiptId: targetId,
      timestamp: (cacheRow && cacheRow.timestamp) || (backup && backup.timestamp) || now,
      fields: normalizeCacheFields(Object.assign({}, baseFields, parsedCanonical, { Status: newStatus }), newStatus, baseFields.items, baseFields.splits),
      fieldConfidence: (cacheRow && cacheRow.fieldConfidence) || null,
      imagePreview: (cacheRow && cacheRow.imagePreview) || (backup && backup.imagePreview) || null,
      imageMasked: (cacheRow && cacheRow.imagePreview) ? !!cacheRow.imageMasked : !!(backup && backup.imageMasked),
      updatedAt: now
    };
    try {
      await dbPut('queue', item);
      await dbPut('cache', nextCache);
    } catch (e) {
      throw userError("Couldn't save your changes on this device (storage blocked or full).");
    }
    closeEditor();
    await refreshData();
    renderAll();
    afterSaveToast('Changes saved — syncing to your Sheet.', 'Changes saved offline. They will sync when you are online.');
    triggerDrain(0);
  }

  /* ---------------------------------------------------- capture preparation */
  function bytesToBase64(u8) {
    const chunk = 0x8000;
    let binary = '';
    for (let i = 0; i < u8.length; i += chunk) {
      binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function sha256HexFallback(bytes) {
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const l = bytes.length;
    const bitLen = l * 8;
    const paddedLen = ((l + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[l] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296));
    dv.setUint32(paddedLen - 4, bitLen >>> 0);
    const w = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    let hex = '';
    for (let i = 0; i < 8; i++) hex += ('00000000' + H[i].toString(16)).slice(-8);
    return hex;
  }

  async function sha256Hex(arrayBuffer) {
    try {
      if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
        const digest = await window.crypto.subtle.digest('SHA-256', arrayBuffer);
        const bytes = new Uint8Array(digest);
        let hex = '';
        for (let i = 0; i < bytes.length; i++) hex += ('0' + bytes[i].toString(16)).slice(-2);
        return hex;
      }
    } catch (e) { /* fall through to the pure-JS implementation */ }
    return sha256HexFallback(new Uint8Array(arrayBuffer));
  }

  function encodeCanvasJpeg(canvas, quality) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob); else reject(new Error('Could not encode the image.'));
        }, 'image/jpeg', quality);
      } catch (e) { reject(e); }
    });
  }

  async function decodeImageFile(fileOrBlob) {
    if (typeof window.createImageBitmap === 'function') {
      try {
        const bmp = await window.createImageBitmap(fileOrBlob, { imageOrientation: 'from-image' });
        if (bmp && bmp.width && bmp.height) {
          return { source: bmp, width: bmp.width, height: bmp.height, close: function () { try { bmp.close(); } catch (e) { /* ignore */ } } };
        }
        try { bmp.close(); } catch (e) { /* ignore */ }
      } catch (e) { /* try without options, then <img> */ }
      try {
        const bmp2 = await window.createImageBitmap(fileOrBlob);
        if (bmp2 && bmp2.width && bmp2.height) {
          return { source: bmp2, width: bmp2.width, height: bmp2.height, close: function () { try { bmp2.close(); } catch (e) { /* ignore */ } } };
        }
        try { bmp2.close(); } catch (e) { /* ignore */ }
      } catch (e2) { /* fall through to <img> */ }
    }
    return await new Promise(function (resolve, reject) {
      const url = URL.createObjectURL(fileOrBlob);
      const img = new Image();
      img.onload = function () {
        if (!img.naturalWidth || !img.naturalHeight) { URL.revokeObjectURL(url); reject(new Error('Empty image.')); return; }
        resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, close: function () { URL.revokeObjectURL(url); } });
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not decode the image.')); };
      img.src = url;
    });
  }

  async function makePreviewDataUrl(blob) {
    let decoded = null;
    try {
      decoded = await decodeImageFile(blob);
      const nw = decoded.width, nh = decoded.height;
      const scale = Math.min(1, PREVIEW_MAX_DIM / Math.max(nw, nh));
      const w = Math.max(1, Math.round(nw * scale));
      const h = Math.max(1, Math.round(nh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(decoded.source, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.6);
    } catch (e) {
      return '';
    } finally {
      try { if (decoded) decoded.close(); } catch (e) { /* ignore */ }
    }
  }

  async function prepareImageBlob(file) {
    const decoded = await decodeImageFile(file);
    try {
      const nw = decoded.width, nh = decoded.height;
      const scale = Math.min(1, MAX_IMAGE_DIM / nw);
      const w = Math.max(1, Math.round(nw * scale));
      const h = Math.max(1, Math.round(nh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas is not available.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(decoded.source, 0, 0, w, h);
      const blob = await encodeCanvasJpeg(canvas, JPEG_QUALITY);
      if (!blob || !blob.size) throw new Error('Could not encode the image.');
      return blob;
    } finally {
      try { decoded.close(); } catch (e) { /* ignore */ }
    }
  }

  async function buildPreparedFromBlob(blob) {
    const arrayBuffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const base64 = bytesToBase64(bytes);
    const hash = await sha256Hex(arrayBuffer);
    const preview = await makePreviewDataUrl(blob);
    return { blob: blob, base64: base64, hash: hash, previewDataUrl: preview };
  }


  /* ------------------------------------------------------------ sync engine */
  const drainState = { inFlight: false, timer: null, rerun: false };
  const RETRYABLE_CODES = [
    'LOCK_TIMEOUT', 'GEMINI_QUOTA', 'GEMINI_UNAVAILABLE', 'SHEET_ERROR',
    'INTERNAL', 'NETWORK', 'TIMEOUT', 'BAD_RESPONSE'
  ];
  let persistRequested = false;

  function normalizeError(err) {
    if (err && typeof err === 'object') {
      const code = typeof err.code === 'string' && err.code ? err.code : 'INTERNAL';
      let retryable;
      if (typeof err.retryable === 'boolean') retryable = err.retryable;
      else retryable = RETRYABLE_CODES.indexOf(code) !== -1;
      return { code: code, retryable: retryable, message: typeof err.message === 'string' ? err.message : '' };
    }
    if (typeof err === 'string' && err) return { code: 'INTERNAL', retryable: true, message: err };
    return { code: 'INTERNAL', retryable: true, message: '' };
  }

  function publicErrorFor(code, serverMessage, item) {
    if (code === 'BAD_REQUEST' && serverMessage) return serverMessage;
    if (ERROR_COPY[code]) return ERROR_COPY[code];
    return serverMessage || ERROR_COPY.INTERNAL;
  }

  /**
   * POSTs a JSON payload to the Apps Script Web App and resolves with the
   * success envelope ({status:'success'|'duplicate', ...}). Throws a plain
   * {code, retryable, message} object for transport, HTTP and envelope errors.
   */
  async function apiRequest(payload) {
    if (!isConfigured()) {
      throw { code: 'CONFIG_ERROR', retryable: false, message: 'Backend URL and token are not set.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(function () { try { controller.abort(); } catch (e) { /* ignore */ } }, FETCH_TIMEOUT_MS);
    let resp;
    try {
      resp = await fetch(settings.backendUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        redirect: 'follow',
        credentials: 'omit',
        cache: 'no-store',
        signal: controller.signal
      });
    } catch (e) {
      if (e && (e.name === 'AbortError' || controller.signal.aborted)) {
        throw { code: 'TIMEOUT', retryable: true, message: ERROR_COPY.TIMEOUT };
      }
      throw { code: 'NETWORK', retryable: true, message: ERROR_COPY.NETWORK };
    } finally {
      clearTimeout(timer);
    }
    if (!resp.ok) {
      throw { code: 'BAD_RESPONSE', retryable: true, message: 'Server hiccup (HTTP ' + resp.status + '). Retrying shortly.' };
    }
    let json;
    try { json = await resp.json(); }
    catch (e) { throw { code: 'BAD_RESPONSE', retryable: true, message: ERROR_COPY.BAD_RESPONSE }; }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw { code: 'BAD_RESPONSE', retryable: true, message: ERROR_COPY.BAD_RESPONSE };
    }
    if (json.status === 'error') {
      const code = typeof json.code === 'string' && json.code ? json.code : 'INTERNAL';
      const retryable = typeof json.retryable === 'boolean' ? json.retryable : RETRYABLE_CODES.indexOf(code) !== -1;
      throw {
        code: code, retryable: retryable,
        message: typeof json.message === 'string' ? json.message : ''
      };
    }
    if (json.status !== 'success' && json.status !== 'duplicate') {
      throw { code: 'BAD_RESPONSE', retryable: true, message: ERROR_COPY.BAD_RESPONSE };
    }
    return json;
  }

  function isEligibleForSync(item) {
    if (!item) return false;
    if (item.status === 'queued') return true;
    return item.status === 'failed' && !!(item.lastError && item.lastError.retryable === true);
  }

  function compareQueueOrder(a, b) {
    const ca = String(a.createdAt || ''), cb = String(b.createdAt || '');
    if (ca < cb) return -1;
    if (ca > cb) return 1;
    const ia = String(a.id || ''), ib = String(b.id || '');
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  }

  function buildPayloadForItem(item) {
    const op = item.pendingOp;
    if (op === 'capture') {
      if (!item.imageBase64 || !/^[0-9a-f]{64}$/.test(String(item.imageHash || ''))) return null;
      return {
        action: 'capture', token: settings.appToken,
        imageBase64: item.imageBase64, mimeType: 'image/jpeg', imageHash: item.imageHash
      };
    }
    if (op === 'manual') {
      const md = item.manualData || {};
      const fields = md.fields || item.extractedData || null;
      if (!fields) return null;
      const payload = {
        action: 'manual', token: settings.appToken,
        manualData: fields,
        confirmZeroTotal: md.confirmZeroTotal === true,
        confirmDuplicate: md.confirmDuplicate === true
      };
      if (item.imageHash && /^[0-9a-f]{64}$/.test(String(item.imageHash))) payload.imageHash = item.imageHash;
      return payload;
    }
    if (op === 'update') {
      const rid = item.updateReceiptId || item.serverReceiptId;
      const changes = item.updateChanges;
      if (!rid || !changes || typeof changes !== 'object' || !Object.keys(changes).length) return null;
      return { action: 'update', token: settings.appToken, receiptId: rid, changes: changes };
    }
    if (op === 'delete') {
      const rid = item.deleteReceiptId || item.targetReceiptId;
      if (!rid) return null;
      return { action: 'delete', token: settings.appToken, receiptId: rid };
    }
    return null;
  }

  async function noteSyncSuccess(now) {
    settings.lastSyncAt = now;
    try { await dbPut('settings', { key: 'lastSyncAt', value: now }); } catch (e) { /* ignore */ }
    if (!persistRequested) {
      persistRequested = true;
      try {
        if (navigator.storage && typeof navigator.storage.persist === 'function') {
          const p = navigator.storage.persist();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        }
      } catch (e) { /* ignore */ }
    }
  }

  async function upsertCacheRecord(rec) {
    if (!rec || !rec.receiptId) return;
    try { await dbPut('cache', rec); } catch (e) { /* ignore */ }
  }

  function existingCacheRow(receiptId) {
    return state.cache.find(function (r) { return r && r.receiptId === receiptId; }) || null;
  }

  async function applyVerifiedResult(item, res, now) {
    const rid = res.receiptId;
    const data = res.data || {};
    const fc = data.fieldConfidence || null;
    const rec = cacheRecordFromResponse(rid, data, 'verified', fc, existingCacheRow(rid), item.previewDataUrl || null, !!item.masked);
    try { await dbPut('cache', rec); } catch (e) { /* keep going: queue item will be removed below only if cache stored */ throw e; }
    try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
    await noteSyncSuccess(now);
    await refreshData();
    renderAll();
    toast('success', 'Receipt saved to your Sheet.');
    return 'ok';
  }

  async function applyReviewResult(item, res, now) {
    const rid = res.receiptId;
    const data = res.data || {};
    const fc = data.fieldConfidence || null;
    const related = res.relatedReceiptId || item.relatedReceiptId || null;
    const rec = cacheRecordFromResponse(rid, data, 'needs_review', fc, existingCacheRow(rid), item.previewDataUrl || null, !!item.masked);
    try { await dbPut('cache', rec); } catch (e) { throw e; }
    item.status = 'needs_review';
    item.pendingOp = null;
    item.serverReceiptId = rid;
    item.reviewStatus = 'needs_review';
    item.relatedReceiptId = related;
    item.extractedData = mergeFields(fieldsFromData(data), { Status: 'needs_review' });
    item.fieldConfidence = fc;
    item.imageBase64 = null;
    item.manualData = null;
    item.softKey = makeSoftKeyClient(item.extractedData) || item.softKey || '';
    item.attempts = 0;
    item.nextAttemptAt = null;
    item.lastError = null;
    item.updatedAt = now;
    try { await dbPut('queue', item); } catch (e) { /* ignore */ }
    await noteSyncSuccess(now);
    await refreshData();
    renderAll();
    const action = {
      actionLabel: 'Review', duration: 9000,
      onAction: function () { openQueueEditor(item.id); }
    };
    if (related) {
      toast('warning', 'Possible duplicate of ' + related + ' — keep it or discard it.', action);
    } else {
      toast('warning', 'Some fields need a quick review.', action);
    }
    return 'ok';
  }

  async function applyDuplicateResult(item, res, now) {
    const rid = res.receiptId;
    const data = res.data || null;
    if (rid && data && !existingCacheRow(rid)) {
      const st = String(data.Status || 'verified').toLowerCase() || 'verified';
      await upsertCacheRecord(cacheRecordFromResponse(rid, data, st, null, null, item.previewDataUrl || null, !!item.masked));
    }
    item.status = 'duplicate';
    item.pendingOp = null;
    item.serverReceiptId = null;
    item.duplicateOf = rid;
    item.relatedReceiptId = rid;
    item.reviewStatus = 'duplicate';
    item.lastError = null;
    item.nextAttemptAt = null;
    item.attempts = 0;
    item.imageBase64 = null;
    item.manualData = null;
    if (data) item.extractedData = mergeFields(fieldsFromData(data), { Status: String(data.Status || 'verified') });
    item.updatedAt = now;
    try { await dbPut('queue', item); } catch (e) { /* ignore */ }
    await noteSyncSuccess(now);
    await refreshData();
    renderAll();
    toast('info', 'Already saved as ' + rid + '.', {
      duration: 4200,
      actionLabel: 'View',
      onAction: function () { viewExistingReceipt({ duplicateOf: rid }); }
    });
    return 'ok';
  }

  async function applyUpdateResult(item, res, now) {
    const rid = res.receiptId || item.updateReceiptId || item.serverReceiptId;
    const data = res.data || {};
    let rec = null;
    if (rid && data && typeof data === 'object' && Object.keys(data).length) {
      rec = cacheRecordFromResponse(rid, data, res.reviewStatus || data.Status || 'verified', data.fieldConfidence || null, existingCacheRow(rid), item.previewDataUrl || null, !!item.masked);
      await upsertCacheRecord(rec);
    }
    try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
    await noteSyncSuccess(now);
    await refreshData();
    renderAll();
    const newStatus = String(res.reviewStatus || (data && data.Status) || '').toLowerCase();
    if (newStatus === 'duplicate') toast('info', 'Marked as duplicate — excluded from spending.', { duration: 3200 });
    else toast('success', 'Changes saved to your Sheet.', { duration: 3000 });
    return 'ok';
  }

  async function applyDeleteResult(item, res, now) {
    const rid = item.deleteReceiptId || item.targetReceiptId || res.receiptId;
    if (rid) { try { await dbDelete('cache', rid); } catch (e) { /* ignore */ } }
    try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
    await noteSyncSuccess(now);
    await refreshData();
    renderAll();
    toast('info', 'Receipt deleted from your Sheet.', { duration: 3000 });
    return 'ok';
  }

  async function applySuccess(item, res, now) {
    const op = item.pendingOp;
    if (op === 'capture' || op === 'manual') {
      if (res.status === 'duplicate') return await applyDuplicateResult(item, res, now);
      const status = String(res.reviewStatus || (res.data && res.data.Status) || '').toLowerCase();
      if (status === 'needs_review') return await applyReviewResult(item, res, now);
      if (!res.receiptId) throw new Error('Missing receiptId in response');
      return await applyVerifiedResult(item, res, now);
    }
    if (op === 'update') return await applyUpdateResult(item, res, now);
    if (op === 'delete') return await applyDeleteResult(item, res, now);
    try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
    await refreshData();
    renderAll();
    return 'ok';
  }

  async function applyFailure(item, err) {
    const e = normalizeError(err);
    const code = e.code;
    const retryable = e.retryable === true;
    const message = publicErrorFor(code, e.message, item);
    const now = nowIso();
    item.lastError = { code: code, retryable: retryable, message: message, at: now };
    item.updatedAt = now;
    let stop = false;

    if (code === 'AUTH_FAIL' || code === 'CONFIG_ERROR') {
      state.conn = {
        state: 'error', code: code, at: now,
        message: code === 'AUTH_FAIL' ? CONN_HELP.AUTH_FAIL : CONN_HELP.CONFIG_ERROR
      };
      if (code === 'AUTH_FAIL') stop = true;
    }

    if (retryable) {
      const attempts = (Number(item.attempts) || 0) + 1;
      item.attempts = attempts;
      const delaySec = BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1];
      item.status = attempts >= 3 ? 'failed' : 'queued';
      item.nextAttemptAt = new Date(Date.now() + delaySec * 1000).toISOString();
    } else {
      item.status = 'failed';
      item.nextAttemptAt = null;
      if (item.pendingOp === 'update' && item.backupReceipt && item.backupReceipt.receiptId) {
        try { await dbPut('cache', cloneCacheRow(item.backupReceipt)); } catch (e2) { /* ignore */ }
      }
    }

    try { await dbPut('queue', item); } catch (e2) { /* ignore */ }

    if (!retryable) {
      if (item.pendingOp === 'manual' && state.route === 'snap') toast('error', message);
      else if ((item.pendingOp === 'capture' || item.pendingOp === 'update' || item.pendingOp === 'delete') && state.route === 'snap') toast('error', message, { duration: 5000 });
      if (code === 'AUTH_FAIL' || code === 'CONFIG_ERROR') {
        toast('error', code === 'AUTH_FAIL' ? CONN_HELP.AUTH_FAIL : CONN_HELP.CONFIG_ERROR, { duration: 7000 });
      }
    }
    return stop ? 'stop' : 'failed';
  }

  async function handleUpdateNotFound(item, res) {
    const rid = item.updateReceiptId || item.serverReceiptId;
    if (rid) { try { await dbDelete('cache', rid); } catch (e) { /* ignore */ } }
    try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
    await refreshData();
    renderAll();
    toast('warning', ERROR_COPY.NOT_FOUND);
  }

  async function handleDeleteNotFound(item, res) {
    const rid = item.deleteReceiptId || item.targetReceiptId;
    if (rid) { try { await dbDelete('cache', rid); } catch (e) { /* ignore */ } }
    try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
    await refreshData();
    renderAll();
    toast('info', 'That receipt was already removed from your Sheet.', { duration: 3400 });
  }

  async function processQueueItem(item) {
    const now = nowIso();
    item.status = 'syncing';
    item.updatedAt = now;
    try { await dbPut('queue', item); } catch (e) { return 'stop'; }
    await refreshData();
    renderAll();

    const payload = buildPayloadForItem(item);
    if (!payload) {
      if (item.pendingOp === 'update' || item.pendingOp === 'delete') {
        // Nothing to send — clear the no-op locally.
        try { await dbDelete('queue', item.id); } catch (e) { /* ignore */ }
        await refreshData();
        renderAll();
        return 'ok';
      }
      return await applyFailure(item, {
        code: 'BAD_REQUEST', retryable: false,
        message: 'The details for this item are missing. Use Manual entry to type them in.'
      });
    }

    let res;
    try {
      res = await apiRequest(payload);
    } catch (err) {
      const e = normalizeError(err);
      if (e.code === 'NOT_FOUND' && item.pendingOp === 'update') { await handleUpdateNotFound(item); return 'ok'; }
      if (e.code === 'NOT_FOUND' && item.pendingOp === 'delete') { await handleDeleteNotFound(item); return 'ok'; }
      return await applyFailure(item, err);
    }

    try {
      return await applySuccess(item, res, nowIso());
    } catch (err) {
      const e = normalizeError(err);
      if (e.code === 'NOT_FOUND' && item.pendingOp === 'update') { await handleUpdateNotFound(item, res); return 'ok'; }
      if (e.code === 'NOT_FOUND' && item.pendingOp === 'delete') { await handleDeleteNotFound(item, res); return 'ok'; }
      return await applyFailure(item, err);
    }
  }

  function triggerDrain(delayMs) {
    if (drainState.inFlight) { drainState.rerun = true; return; }
    if (state.offline || !isConfigured()) { scheduleNextDrainCheck(); return; }
    if (drainState.timer) { clearTimeout(drainState.timer); drainState.timer = null; }
    const d = Math.max(0, Number(delayMs) || 0);
    if (d === 0) drain();
    else scheduleDrainTimer(d);
  }

  function scheduleDrainTimer(delayMs) {
    if (drainState.timer) { clearTimeout(drainState.timer); drainState.timer = null; }
    const d = Math.max(0, Math.min(Number(delayMs) || 0, 3600000));
    drainState.timer = setTimeout(function () {
      drainState.timer = null;
      drain();
    }, d + 40);
  }

  function scheduleNextDrainCheck() {
    if (drainState.inFlight) return;
    if (state.offline || !isConfigured()) return;
    const eligible = state.queue.filter(isEligibleForSync);
    if (!eligible.length) {
      if (drainState.timer) { clearTimeout(drainState.timer); drainState.timer = null; }
      return;
    }
    let soonest = Infinity;
    for (const it of eligible) {
      const t = it.nextAttemptAt ? Date.parse(it.nextAttemptAt) : NaN;
      const when = isFinite(t) ? t : 0;
      if (when < soonest) soonest = when;
    }
    if (!isFinite(soonest)) return;
    if (soonest <= Date.now() + 40) triggerDrain(0);
    else scheduleDrainTimer(soonest - Date.now());
  }

  async function drain() {
    if (drainState.inFlight) { drainState.rerun = true; return; }
    if (state.offline || !isConfigured()) return;
    drainState.inFlight = true;
    drainState.rerun = false;
    renderSyncIndicators();
    renderAll();
    try {
      for (let guard = 0; guard < 200; guard++) {
        if (state.offline || !isConfigured()) break;
        let all = null;
        try { all = await dbGetAll('queue'); } catch (e) { break; }
        const eligible = (all || []).filter(isEligibleForSync).sort(compareQueueOrder);
        if (!eligible.length) break;
        const next = eligible[0];
        const dueAt = next.nextAttemptAt ? Date.parse(next.nextAttemptAt) : NaN;
        if (isFinite(dueAt) && dueAt > Date.now()) break;
        const result = await processQueueItem(next);
        if (result === 'stop') break;
        await refreshData();
        renderAll();
      }
    } catch (e) {
      /* never let the drain loop throw into callers */
    } finally {
      drainState.inFlight = false;
      try { await refreshData(); } catch (e2) { /* ignore */ }
      renderAll();
      renderSyncIndicators();
      if (drainState.rerun) {
        drainState.rerun = false;
        if (!state.offline && isConfigured()) triggerDrain(0);
      } else {
        scheduleNextDrainCheck();
      }
    }
  }

  async function requeueAuthFailedItems(geminiReady) {
    let all = [];
    try { all = await dbGetAll('queue'); } catch (e) { return 0; }
    let n = 0;
    for (const it of all) {
      if (!it || it.status !== 'failed' || !it.lastError) continue;
      const code = it.lastError.code;
      if (code !== 'AUTH_FAIL' && code !== 'CONFIG_ERROR') continue;
      if (code === 'CONFIG_ERROR' && it.pendingOp === 'capture' && geminiReady === false) continue;
      it.status = 'queued';
      it.attempts = 0;
      it.nextAttemptAt = null;
      it.lastError = null;
      it.updatedAt = nowIso();
      try { await dbPut('queue', it); n++; } catch (e) { /* ignore */ }
    }
    if (n > 0) {
      await refreshData();
      renderAll();
    }
    return n;
  }

  function renderSyncIndicators() {
    const badge = $('snapBadge');
    if (badge) {
      const counts = countQueueStatus();
      const total = counts.queued + counts.syncing + counts.review + counts.failed + counts.duplicate;
      if (total > 0) {
        badge.hidden = false;
        badge.textContent = total > 9 ? '9+' : String(total);
        badge.className = 'tab-badge' + (counts.failed > 0 ? ' is-danger' : counts.review > 0 ? ' is-warning' : '');
      } else {
        badge.hidden = true;
        badge.textContent = '';
        badge.className = 'tab-badge';
      }
    }
    const dot = $('homeStatusDot'), text = $('homeStatusText'), btn = $('homeStatusBtn');
    if (dot && text && btn) {
      let cls = 'status-dot', label = 'Online';
      const q = queuedCount(), f = failedCount();
      if (state.offline) { cls += ' is-offline'; label = 'Offline'; }
      else if (drainState.inFlight) { cls += ' is-busy'; label = 'Syncing'; }
      else if (f > 0) { cls += ' is-error'; label = f === 1 ? '1 needs attention' : f + ' need attention'; }
      else if (q > 0) { label = q + ' queued'; }
      dot.className = cls;
      text.textContent = label;
      btn.setAttribute('aria-label', 'Sync status: ' + label + '. Open Vault and Sync.');
    }
  }

  async function retryItemNow(item, triggerEl) {
    if (!item) return;
    let cur = null;
    try { cur = await dbGet('queue', item.id); } catch (e) { cur = null; }
    if (!cur) { await refreshData(); renderAll(); return; }
    if (cur.status === 'syncing') return;
    cur.status = 'queued';
    cur.attempts = 0;
    cur.nextAttemptAt = null;
    cur.lastError = null;
    cur.updatedAt = nowIso();
    try { await dbPut('queue', cur); } catch (e) { toast('error', ERROR_COPY.STORAGE); return; }
    await refreshData();
    renderAll();
    if (state.offline) toast('info', 'You are offline. It will send when you are back online.');
    else if (!isConfigured()) toast('warning', 'Set your backend URL and token in Vault & Sync first.');
    else triggerDrain(0);
  }

  /* ------------------------------------------------------------ navigation */
  const ROUTES = ['home', 'snap', 'analytics', 'vault'];

  function navigate(route, opts) {
    if (ROUTES.indexOf(route) === -1) route = 'home';
    if (state.editor) closeEditor({ skipFocus: true });
    if (state.sheet) { closeSheet(true); releaseCaptureBusy(); }
    state.route = route;
    for (const sec of document.querySelectorAll('.screen')) {
      sec.hidden = sec.dataset.screen !== route;
    }
    for (const tab of document.querySelectorAll('.bottom-nav .tab')) {
      if (tab.dataset.tab === route) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    renderAll();
    if (!opts || !opts.keepScroll) {
      try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
    }
    if (!opts || !opts.noFocus) {
      const main = $('main');
      if (main) { try { main.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }
  }

  function renderAll() {
    renderSyncIndicators();
    if (state.route === 'home') renderHome();
    else if (state.route === 'snap') renderSnap();
    else if (state.route === 'analytics') renderAnalytics();
    else if (state.route === 'vault') renderVault();
  }


  /* ------------------------------------------------------- capture pipeline */
  const captureState = { busy: false };

  function setCaptureBusyUI(busy) {
    const ids = ['snapCameraBtn', 'snapGalleryBtn', 'snapManualBtn', 'homeScanBtn'];
    for (const id of ids) {
      const el = $(id);
      if (!el) continue;
      el.disabled = !!busy;
      if (busy) el.setAttribute('aria-busy', 'true');
      else el.removeAttribute('aria-busy');
    }
  }

  function releaseCaptureBusy() {
    captureState.busy = false;
    setCaptureBusyUI(false);
  }

  function triggerFilePicker(inputId, source) {
    const input = $(inputId);
    if (!input) return;
    if (captureState.busy) { toast('info', 'Still preparing the last photo…'); return; }
    input.dataset.source = source;
    input.value = '';
    try { input.click(); }
    catch (e) { toast('error', "Couldn't open the photo picker."); }
  }

  function findLocalDuplicateByHash(hash) {
    if (!hash) return null;
    for (const it of state.queue) {
      if (!it || it.status !== 'duplicate') continue;
      if (it.imageHash === hash) return it.duplicateOf || it.relatedReceiptId || null;
    }
    return null;
  }

  async function handlePickedFile(file, source) {
    if (!file) return;
    if (captureState.busy) { toast('info', 'Still preparing the last photo…'); return; }
    const type = String(file.type || '').toLowerCase();
    if (type && type.indexOf('image/') !== 0) {
      toast('error', "That file isn't an image. Choose a photo of a receipt.", { actionLabel: 'Manual entry', onAction: function () { openManualEditor(); }, duration: 8000 });
      return;
    }
    if (file.size > 30 * 1024 * 1024) {
      toast('error', 'That photo is very large. Try another photo, or enter it manually.', { actionLabel: 'Manual entry', onAction: function () { openManualEditor(); }, duration: 8000 });
      return;
    }
    captureState.busy = true;
    setCaptureBusyUI(true);
    const dismissLoading = toast('info', 'Preparing your photo…', { duration: 30000 });
    let blob = null;
    try {
      blob = await prepareImageBlob(file);
    } catch (e) {
      blob = null;
    }
    if (typeof dismissLoading === 'function') dismissLoading();
    if (!blob) {
      releaseCaptureBusy();
      toast('error', "Couldn't read that image. Try another photo, or enter it manually.", { actionLabel: 'Manual entry', onAction: function () { openManualEditor(); }, duration: 9000 });
      return;
    }
    if (settings.maskBeforeUpload) {
      openRedactionSheet(blob, source);
      return;
    }
    try {
      await finishCapture(blob, source, false);
    } finally {
      releaseCaptureBusy();
    }
  }

  function onFilePicked(ev) {
    const input = ev.currentTarget;
    const file = input.files && input.files[0];
    const source = input.dataset.source || (input.id === 'cameraInput' ? 'camera' : 'gallery');
    try { input.value = ''; } catch (e) { /* ignore */ }
    if (!file) return;
    handlePickedFile(file, source);
  }

  async function finishCapture(blob, source, wasMasked) {
    let prepared;
    try {
      prepared = await buildPreparedFromBlob(blob);
    } catch (e) {
      toast('error', "Couldn't prepare that image. Try another photo, or enter it manually.", { actionLabel: 'Manual entry', onAction: function () { openManualEditor(); }, duration: 9000 });
      return;
    }
    if (!prepared.base64 || !prepared.hash) {
      toast('error', "Couldn't prepare that image. Try another photo.");
      return;
    }
    if (prepared.base64.length > BASE64_MAX_CHARS) {
      toast('error', ERROR_COPY.PAYLOAD_TOO_LARGE, { actionLabel: 'Manual entry', onAction: function () { openManualEditor(); }, duration: 10000 });
      return;
    }
    const now = nowIso();
    const localDupOf = findLocalDuplicateByHash(prepared.hash);
    if (localDupOf) {
      const dupItem = {
        id: uid(), createdAt: now, updatedAt: now, source: source, status: 'duplicate', pendingOp: null,
        attempts: 0, nextAttemptAt: null, lastError: null, mimeType: 'image/jpeg',
        imageBase64: null, imageHash: prepared.hash, softKey: '', previewDataUrl: prepared.previewDataUrl,
        extractedData: null, fieldConfidence: null, serverReceiptId: null, reviewStatus: 'duplicate',
        relatedReceiptId: localDupOf, duplicateOf: localDupOf, manualData: null, label: '', masked: !!wasMasked
      };
      try { await dbPut('queue', dupItem); }
      catch (e) { toast('error', ERROR_COPY.STORAGE + ' Nothing was queued.'); return; }
      await refreshData();
      renderAll();
      toast('info', 'Already saved as ' + localDupOf + '.', {
        duration: 4200, actionLabel: 'View',
        onAction: function () { viewExistingReceipt({ duplicateOf: localDupOf }); }
      });
      scheduleNextDrainCheck();
      return;
    }
    const item = {
      id: uid(), createdAt: now, updatedAt: now, source: source, status: 'queued', pendingOp: 'capture',
      attempts: 0, nextAttemptAt: null, lastError: null, mimeType: 'image/jpeg',
      imageBase64: prepared.base64, imageHash: prepared.hash, softKey: '',
      previewDataUrl: prepared.previewDataUrl, extractedData: null, fieldConfidence: null,
      serverReceiptId: null, reviewStatus: null, relatedReceiptId: null, duplicateOf: null,
      manualData: null, label: '', masked: !!wasMasked
    };
    try { await dbPut('queue', item); }
    catch (e) { toast('error', ERROR_COPY.STORAGE + ' Nothing was queued.'); return; }
    await refreshData();
    renderAll();
    if (!isConfigured()) {
      toast('success', 'Saved to the queue. Connect your backend in Vault & Sync to read it.', { duration: 5000 });
    } else if (state.offline) {
      toast('success', 'Saved offline. It will sync when you are online.');
    } else {
      toast('success', 'Receipt queued for reading.', { duration: 2400 });
    }
    triggerDrain(0);
  }

  /* --------------------------------------------------- redaction (pre-upload) */
  function blobToArrayBuffer(blob) {
    if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error || new Error('Read failed')); };
      fr.readAsArrayBuffer(blob);
    });
  }

  function openRedactionSheet(blob, source) {
    let closedByApply = false;
    let decoded = null;
    let canvas = null, baseCanvas = null, ctx = null;
    const rects = [];
    let drag = null;
    let initialised = false;

    const hint = h('p', { class: 'redact-hint' },
      icon('lock'),
      h('span', { text: 'Drag across any phone number, address, or card number to cover it with a black box. Boxes are applied to the photo before it is queued and sent.' })
    );
    const stage = h('div', { class: 'redact-stage' });
    const countLine = h('p', { class: 'caption', attrs: { 'aria-live': 'polite' }, text: 'No areas marked yet.' });
    const undoBtn = h('button', { class: 'btn btn-secondary', type: 'button', disabled: true, on: { click: function () { if (!rects.length) return; rects.pop(); redraw(); } } }, icon('undo'), 'Undo last');
    const cancelBtn = h('button', { class: 'btn btn-ghost', type: 'button', on: { click: function () { closeSheet(false); } } }, 'Cancel');
    const applyBtn = h('button', { class: 'btn btn-primary', type: 'button', disabled: true, on: { click: applyRedaction } }, icon('check-circle'), 'Continue');

    function clamp01(n) { return Math.max(0, Math.min(1, n)); }

    function drawPlaceholder() {
      clear(stage);
      stage.appendChild(h('p', { class: 'redact-hint', text: 'Loading photo…' }));
    }

    function redraw() {
      if (!ctx || !canvas || !baseCanvas) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(baseCanvas, 0, 0);
      for (const r of rects) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(Math.round(r.x * canvas.width), Math.round(r.y * canvas.height), Math.ceil(r.w * canvas.width), Math.ceil(r.h * canvas.height));
      }
      if (drag) {
        const x = Math.min(drag.start.x, drag.cur.x), y = Math.min(drag.start.y, drag.cur.y);
        const w = Math.abs(drag.cur.x - drag.start.x), hh = Math.abs(drag.cur.y - drag.start.y);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fillRect(Math.round(x * canvas.width), Math.round(y * canvas.height), Math.ceil(w * canvas.width), Math.ceil(hh * canvas.height));
      }
      if (countLine) countLine.textContent = rects.length ? (rects.length === 1 ? '1 area will be covered.' : rects.length + ' areas will be covered.') : 'No areas marked yet.';
      if (undoBtn) undoBtn.disabled = rects.length === 0;
    }

    function normPoint(ev) {
      const rect = canvas.getBoundingClientRect();
      const x = rect.width > 0 ? (ev.clientX - rect.left) / rect.width : 0;
      const y = rect.height > 0 ? (ev.clientY - rect.top) / rect.height : 0;
      return { x: clamp01(x), y: clamp01(y) };
    }

    function onPointerDown(ev) {
      if (!canvas) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      drag = { start: normPoint(ev), cur: normPoint(ev), pointerId: ev.pointerId };
      redraw();
    }
    function onPointerMove(ev) {
      if (!drag || !canvas) return;
      if (ev.pointerId !== undefined && drag.pointerId !== undefined && ev.pointerId !== drag.pointerId) return;
      ev.preventDefault();
      drag.cur = normPoint(ev);
      redraw();
    }
    function finishDrag(ev) {
      if (!drag || !canvas) return;
      const x1 = Math.min(drag.start.x, drag.cur.x), y1 = Math.min(drag.start.y, drag.cur.y);
      const w = Math.abs(drag.cur.x - drag.start.x), hh = Math.abs(drag.cur.y - drag.start.y);
      drag = null;
      if (w >= 0.012 && hh >= 0.012) rects.push({ x: x1, y: y1, w: w, h: hh });
      try { if (ev && ev.pointerId !== undefined) canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      redraw();
    }

    function attachCanvas() {
      if (!canvas) return;
      clear(stage);
      stage.appendChild(canvas);
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', finishDrag);
      canvas.addEventListener('pointercancel', finishDrag);
      canvas.addEventListener('dragstart', function (ev) { ev.preventDefault(); });
      redraw();
    }

    async function init() {
      drawPlaceholder();
      try {
        decoded = await decodeImageFile(blob);
        const w = decoded.width, hh = decoded.height;
        baseCanvas = document.createElement('canvas');
        baseCanvas.width = w; baseCanvas.height = hh;
        const bctx = baseCanvas.getContext('2d');
        if (!bctx) throw new Error('Canvas is not available.');
        bctx.fillStyle = '#ffffff';
        bctx.fillRect(0, 0, w, hh);
        bctx.drawImage(decoded.source, 0, 0, w, hh);
        try { decoded.close(); } catch (e) { /* ignore */ }
        decoded = null;

        canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = hh;
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', 'Receipt photo. Drag across sensitive areas to cover them with black boxes.');
        ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas is not available.');
        initialised = true;
        if (state.sheet && stage.isConnected) { attachCanvas(); applyBtn.disabled = false; }
      } catch (e) {
        if (state.sheet && stage.isConnected) {
          clear(stage);
          stage.appendChild(h('p', { class: 'redact-hint', text: "Couldn't show the photo for masking. You can still continue without masking, or cancel and try another photo." }));
          applyBtn.disabled = false;
        }
      }
    }

    async function applyRedaction() {
      if (!initialised) {
        closedByApply = true;
        closeSheet(true);
        try { await finishCapture(blob, source, false); } catch (e) { /* ignore */ } finally { releaseCaptureBusy(); }
        return;
      }
      if (!rects.length) {
        closedByApply = true;
        closeSheet(true);
        try { await finishCapture(blob, source, false); } catch (e) { /* ignore */ } finally { releaseCaptureBusy(); }
        return;
      }
      applyBtn.disabled = true;
      try {
        redraw();
        const maskedBlob = await encodeCanvasJpeg(canvas, JPEG_QUALITY);
        closedByApply = true;
        closeSheet(true);
        try { await finishCapture(maskedBlob, source, true); } catch (e) { /* ignore */ } finally { releaseCaptureBusy(); }
      } catch (e) {
        applyBtn.disabled = false;
        toast('error', "Couldn't apply the masking. Try again or cancel.");
      }
    }

    const body = [hint, stage, countLine, h('div', { class: 'sheet-actions' }, undoBtn, applyBtn, cancelBtn)];
    openSheet({
      title: 'Hide sensitive areas',
      body: body,
      initialFocus: applyBtn,
      onClose: function () {
        if (!closedByApply) {
          if (decoded) { try { decoded.close(); } catch (e) { /* ignore */ } decoded = null; }
          releaseCaptureBusy();
        }
      }
    });
    init();
  }


  /* ------------------------------------------------------ exports & masking */
  function maskPhonesInText(text) {
    return String(text === null || text === undefined ? '' : text).replace(/\+?\d[\d\s().\-]{7,}\d/g, function (m) {
      const digits = m.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 16) return m;
      return '•••';
    });
  }

  const ADDRESS_KEYWORD_RE = /\b(house|flat|apartment|apt|road|rd|street|st|block|plot|sector|lane|ln|avenue|ave|building|bldg|floor|suite|village|p\.?o\.?\s*box|post\s+office|thana|district|postal|zip|holding|mouza)\b/i;

  function maskAddressInText(text) {
    const s = String(text === null || text === undefined ? '' : text);
    if (!s) return s;
    const parts = s.split(/(\s*[;\n]\s*)/);
    let changed = false;
    const out = parts.map(function (part) {
      if (part === '' || /^[\s;\n]*$/.test(part)) return part;
      if (ADDRESS_KEYWORD_RE.test(part)) { changed = true; return '[redacted address]'; }
      return part;
    }).join('');
    if (changed) return out;
    if (s.length <= 160 && ADDRESS_KEYWORD_RE.test(s) && /[\d,]/.test(s)) return '[redacted address]';
    return s;
  }

  function maskExportText(text) {
    return maskAddressInText(maskPhonesInText(text));
  }

  function exportRowFromCache(row, masked) {
    const f = rowFields(row);
    const out = {
      receiptId: row.receiptId || '',
      timestamp: row.timestamp || '',
      updatedAt: row.updatedAt || '',
      Date: f.Date || '',
      Shop_Name: f.Shop_Name || '',
      Category: f.Category || '',
      Currency: f.Currency || '',
      Subtotal: f.Subtotal === undefined ? null : f.Subtotal,
      Tax: f.Tax === undefined ? null : f.Tax,
      Total_Amount: f.Total_Amount === undefined ? null : f.Total_Amount,
      Payment_Method: f.Payment_Method || '',
      Items_Summary: f.Items_Summary || '',
      items: normalizeItemList(f.items).map(function (it) {
        return {
          name: masked ? maskExportText(it.name) : it.name,
          quantity: it.quantity, unit: it.unit, unitPrice: it.unitPrice, lineTotal: it.lineTotal
        };
      }),
      splits: normalizeSplitList(f.splits).map(function (sp) {
        return { category: sp.category, amount: sp.amount, items: masked ? maskExportText(sp.items || '') : (sp.items || '') };
      }),
      Confidence: f.Confidence === undefined ? null : f.Confidence,
      Status: rowStatus(row) || 'verified',
      Warranty_Until: f.Warranty_Until || null
    };
    if (masked) {
      out.Shop_Name = maskExportText(out.Shop_Name);
      out.Items_Summary = maskExportText(out.Items_Summary);
      out.Payment_Method = maskExportText(out.Payment_Method);
    }
    return out;
  }

  function monthDateRange(monthKey) {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2];
    const lastDay = new Date(y, mo, 0).getDate();
    return { start: m[1] + '-' + m[2] + '-01', end: m[1] + '-' + m[2] + '-' + pad2(lastDay) };
  }

  function exportRowsForRange(startIso, endIso) {
    return state.cache.filter(function (r) {
      if (!r) return false;
      const d = String(rowFields(r).Date || '').slice(0, 10);
      return isValidIsoDate(d) && d >= startIso && d <= endIso;
    }).sort(function (a, b) {
      const da = String(rowFields(a).Date || ''), db = String(rowFields(b).Date || '');
      if (da < db) return -1;
      if (da > db) return 1;
      return String(a.timestamp || '').localeCompare(String(b.timestamp || ''));
    });
  }

  function exportRowsForMonth(monthKey) {
    const rg = monthDateRange(monthKey);
    if (!rg) return [];
    return exportRowsForRange(rg.start, rg.end);
  }

  /** True when the row matches a category filter (split-aware). */
  function rowMatchesExportCategory(row, category) {
    if (!category || category === 'all') return true;
    return rowSplitParts(row).some(function (part) { return part.category === category && part.amount > 0; });
  }

  function exportRowsForSelection(rg, category) {
    return exportRowsForRange(rg.start, rg.end).filter(function (r) {
      return rowMatchesExportCategory(r, category);
    });
  }

  /** Reads the Export/Audit Packet form controls. Returns {ok, ...} or {ok:false, error}. */
  function readExportOptions() {
    const modeEl = $('exportPeriodMode');
    const mode = modeEl && modeEl.value === 'range' ? 'range' : 'month';
    const catEl = $('exportCategory');
    const category = catEl && catEl.value ? catEl.value : 'all';
    const imgEl = $('exportImagesToggle');
    const includeImages = !!(imgEl && imgEl.checked);
    if (mode === 'month') {
      const monthInput = $('exportMonth');
      const month = String((monthInput && monthInput.value) || '').trim();
      const rg = monthDateRange(month);
      if (!rg) return { ok: false, error: 'Choose a month to export.' };
      return {
        ok: true, mode: 'month', start: rg.start, end: rg.end, month: month,
        label: monthLabel(month), slug: month, category: category, includeImages: includeImages
      };
    }
    const start = String(($('exportStart') && $('exportStart').value) || '').trim();
    const end = String(($('exportEnd') && $('exportEnd').value) || '').trim();
    if (!isValidIsoDate(start) || !isValidIsoDate(end)) {
      return { ok: false, error: 'Choose a start date and an end date for the custom range.' };
    }
    if (start > end) return { ok: false, error: 'The start date must be on or before the end date.' };
    return {
      ok: true, mode: 'range', start: start, end: end, month: '',
      label: formatShortDate(start, true) + ' – ' + formatShortDate(end, true),
      slug: start + '_to_' + end, category: category, includeImages: includeImages
    };
  }

  function exportTimestamp(d) {
    const dt = d || new Date();
    return String(dt.getFullYear()) + pad2(dt.getMonth() + 1) + pad2(dt.getDate()) + '-' +
      pad2(dt.getHours()) + pad2(dt.getMinutes()) + pad2(dt.getSeconds());
  }

  function csvCell(value, isText) {
    if (value === null || value === undefined) return '';
    let s = String(value);
    if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /**
   * Totals for the Audit Packet. Split receipts attribute their split amounts
   * to the split categories while the parent total is counted once.
   * With a category filter, counted receipts/totals reflect only that category's share.
   */
  function buildAuditTotals(rows, category) {
    const base = effectiveCurrency() || '';
    const filter = category && category !== 'all' ? category : 'all';
    const byCat = new Map();
    let counted = 0, total = 0, duplicates = 0, otherCur = 0;
    for (const row of rows) {
      const st = rowStatus(row);
      if (st === 'duplicate') { duplicates++; continue; }
      const cur = String(rowFields(row).Currency || '').toUpperCase();
      if (!base || cur !== base) { otherCur++; continue; }
      if (filter === 'all') {
        const amt = rowTotal(row);
        if (!(amt > 0)) continue;
        counted++;
        total += amt;
        for (const part of rowSplitParts(row)) {
          if (!(part.amount > 0)) continue;
          byCat.set(part.category, round2((byCat.get(part.category) || 0) + part.amount));
        }
      } else {
        let share = 0;
        for (const part of rowSplitParts(row)) if (part.category === filter) share += part.amount;
        share = round2(share);
        if (!(share > 0)) continue;
        counted++;
        total += share;
        byCat.set(filter, round2((byCat.get(filter) || 0) + share));
      }
    }
    const byCategory = {};
    for (const c of CATEGORIES) {
      if (byCat.has(c)) { byCategory[c] = round2(byCat.get(c)); byCat.delete(c); }
    }
    for (const pair of byCat) byCategory[pair[0]] = round2(pair[1]);
    return {
      baseCurrency: base,
      categoryFilter: filter === 'all' ? null : filter,
      countedReceipts: counted,
      totalSpent: round2(total),
      byCategory: byCategory,
      excludedDuplicates: duplicates,
      excludedOtherCurrencies: otherCur
    };
  }

  /** Anomaly entries (recurring + overprice) for the packet's rows and category filter. */
  function buildAuditAnomalies(rows, category, masked) {
    const base = effectiveCurrency();
    const these = [];
    for (const row of rows) {
      if (!countedReceipt(row, base)) continue;
      const f = rowFields(row);
      const dateStr = String(f.Date || '').slice(0, 10);
      if (!isValidIsoDate(dateStr)) continue;
      let cat = canonicalCategory(f.Category);
      if (category && category !== 'all') {
        const parts = rowSplitParts(row);
        if (!parts.some(function (p) { return p.category === category; })) continue;
        cat = category;
      }
      const amt = Number(f.Total_Amount);
      these.push({
        row: row, fields: f, id: row.receiptId, date: dateStr,
        shop: String(f.Shop_Name || '').trim(), shopK: shopKey(f.Shop_Name),
        amount: isFinite(amt) ? amt : 0, category: cat, currency: base
      });
    }
    these.sort(function (x, y) {
      if (x.date !== y.date) return x.date < y.date ? -1 : 1;
      return String(x.id).localeCompare(String(y.id));
    });
    const txt = function (s) { return masked ? maskExportText(s) : s; };
    const recurring = detectRecurringLeaks(these).map(function (c) {
      return {
        kind: 'recurring', shop: txt(c.shop), shopKey: c.shopKey, cadence: c.cadence,
        expectedAmount: c.expectedAmount, priceDelta: c.priceDelta, pricePct: c.pricePct,
        currency: c.currency, count: c.count, lastDate: c.lastDate, nextDate: c.nextDate,
        receiptIds: c.receiptIds
      };
    });
    const overprice = detectOverpriceLeaks(these).map(function (c) {
      return {
        kind: 'overprice', shop: txt(c.shop), item: txt(c.name), unit: c.unit,
        latestPrice: c.latestPrice, usualPrice: c.usualPrice, pct: c.pct,
        currency: c.currency, date: c.spikeDate, receiptId: c.receiptId
      };
    });
    return recurring.concat(overprice);
  }

  /** Best-effort parent lookup for a duplicate row (backend rows only carry Status). */
  function findDuplicateParentId(row) {
    if (row.duplicateOf) return String(row.duplicateOf);
    if (row.relatedReceiptId) return String(row.relatedReceiptId);
    const f = rowFields(row);
    const date = String(f.Date || '').slice(0, 10);
    const shop = String(f.Shop_Name || '').trim().toLowerCase();
    const total = Number(f.Total_Amount);
    if (!date || !shop || !isFinite(total)) return '';
    for (const other of (state.cache || [])) {
      if (!other || other === row || other.receiptId === row.receiptId) continue;
      if (rowStatus(other) === 'duplicate') continue;
      const of = rowFields(other);
      if (String(of.Date || '').slice(0, 10) !== date) continue;
      if (String(of.Shop_Name || '').trim().toLowerCase() !== shop) continue;
      if (Math.abs(Number(of.Total_Amount) - total) > 0.005) continue;
      return String(other.receiptId || '');
    }
    return '';
  }

  function buildAuditFlags(rows, category, masked) {
    const needsReview = [], duplicates = [];
    for (const row of rows) {
      const st = rowStatus(row);
      const f = rowFields(row);
      const shop = masked ? maskExportText(f.Shop_Name || '') : String(f.Shop_Name || '');
      if (st === 'needs_review') {
        needsReview.push({
          receiptId: row.receiptId, date: f.Date || '', shop: shop,
          total: rowTotal(row), currency: f.Currency || ''
        });
      } else if (st === 'duplicate') {
        const parent = findDuplicateParentId(row);
        duplicates.push({
          receiptId: row.receiptId, date: f.Date || '', shop: shop,
          total: rowTotal(row), currency: f.Currency || '',
          duplicateOf: masked ? maskExportText(parent) : parent
        });
      }
    }
    return { needsReview: needsReview, duplicates: duplicates, anomalies: buildAuditAnomalies(rows, category, masked) };
  }

  /** Optional on-device receipt images (thumbnails). With masking ON, images that were not redacted before upload are omitted. */
  function collectAuditImages(rows, includeImages, masked) {
    const out = { records: [], included: 0, omittedUnmasked: 0, notOnDevice: 0 };
    if (!includeImages) return out;
    for (const row of rows) {
      const preview = row.imagePreview && /^data:image\/(jpeg|png|webp);base64,/i.test(String(row.imagePreview)) ? String(row.imagePreview) : null;
      if (!preview) { out.notOnDevice++; continue; }
      if (masked && !row.imageMasked) { out.omittedUnmasked++; continue; }
      out.records.push({
        receiptId: row.receiptId,
        mimeType: preview.slice(5, preview.indexOf(';')),
        maskedBeforeUpload: !!row.imageMasked,
        dataUrl: preview
      });
    }
    out.included = out.records.length;
    return out;
  }

  function buildAuditPacket(monthOrPeriod, rows, masked, extras) {
    extras = extras || {};
    let period;
    if (typeof monthOrPeriod === 'string') {
      const rg = monthDateRange(monthOrPeriod) || { start: '', end: '' };
      period = { mode: 'month', month: monthOrPeriod, start: rg.start, end: rg.end, label: monthLabel(monthOrPeriod), slug: monthOrPeriod };
    } else {
      period = monthOrPeriod || { mode: 'month', month: '', start: '', end: '', label: '', slug: '' };
    }
    const category = extras.category || 'all';
    const totals = buildAuditTotals(rows, category);
    const flags = extras.flags || buildAuditFlags(rows, category, masked);
    const images = extras.images || { records: [], included: 0, omittedUnmasked: 0, notOnDevice: 0 };
    const outRows = rows.map(function (r) { return exportRowFromCache(r, masked); });
    const packet = {
      app: 'ReceiptSnap',
      version: APP_VERSION,
      kind: 'audit-packet',
      period: {
        mode: period.mode, start: period.start, end: period.end, label: period.label
      },
      generatedAt: extras.generatedAt || nowIso(),
      masked: !!masked,
      baseCurrency: totals.baseCurrency,
      categoryFilter: totals.categoryFilter,
      note: 'Totals include only receipts in ' + (totals.baseCurrency || 'the base currency') + ' that are not marked duplicate. No currency conversion is applied. Other currencies stay in the receipts list. Split receipts count their total once and attribute split amounts to their categories.' + (totals.categoryFilter ? ' Category filter "' + totals.categoryFilter + '": totals count only that category\'s share (split-aware).' : ''),
      totals: {
        countedReceipts: totals.countedReceipts,
        totalSpent: totals.totalSpent,
        byCategory: totals.byCategory,
        excludedDuplicates: totals.excludedDuplicates,
        excludedOtherCurrencies: totals.excludedOtherCurrencies
      },
      flags: flags,
      images: images.records,
      imagesSummary: { included: images.included, omittedUnmasked: images.omittedUnmasked, notOnDevice: images.notOnDevice },
      receipts: outRows
    };
    if (period.mode === 'month' && period.month) packet.month = period.month;
    return packet;
  }

  /**
   * Builds the self-contained, human-readable Audit Packet report (HTML).
   * Everything is escaped; the embedded data block mirrors the JSON file.
   */
  function buildAuditReportHtml(packet, period) {
    const e = escHtml;
    const masked = !!packet.masked;
    const cur = packet.baseCurrency || '';
    const totals = packet.totals || {};
    const flags = packet.flags || { needsReview: [], duplicates: [], anomalies: [] };
    const css = [
      '*{box-sizing:border-box}',
      'body{margin:0;padding:24px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1c1730;background:#f6f4ff;font-size:13px;line-height:1.45}',
      '.page{max-width:1040px;margin:0 auto;background:#fff;border-radius:14px;padding:28px 30px;box-shadow:0 2px 14px rgba(40,20,120,.08)}',
      'h1{margin:0 0 4px;font-size:24px}h2{margin:26px 0 10px;font-size:17px;border-bottom:1px solid #e6e1f7;padding-bottom:5px}h3{margin:14px 0 6px;font-size:14px}',
      '.muted{color:#5b5578}.badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;background:#efeaff;color:#4a2fd6;margin-right:6px}.badge.warn{background:#fff4d6;color:#8a5a00}.badge.ok{background:#e4f7ec;color:#166534}',
      '.cover{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:16px 0}',
      '.stat{border:1px solid #e6e1f7;border-radius:10px;padding:12px 14px;background:#fbfaff}.stat .k{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#5b5578}.stat .v{font-size:20px;font-weight:700;margin-top:2px}',
      'table{width:100%;border-collapse:collapse;margin:8px 0 4px}th,td{border:1px solid #e6e1f7;padding:6px 8px;text-align:left;vertical-align:top;font-size:12px;overflow-wrap:anywhere}th{background:#f4f1ff;font-weight:700}td.num,th.num{text-align:right;white-space:nowrap}',
      '.toolbar{display:flex;justify-content:flex-end;gap:8px;margin-bottom:10px}button{font:inherit;padding:8px 14px;border-radius:9px;border:none;background:#5b3df5;color:#fff;font-weight:600;cursor:pointer}',
      '.flag{padding:8px 12px;border-radius:9px;margin:6px 0;border:1px solid #e6e1f7;background:#fbfaff}',
      '.images{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}.images figure{margin:0;border:1px solid #e6e1f7;border-radius:10px;padding:8px;background:#fbfaff}.images img{max-width:100%;height:auto;border-radius:6px;display:block}.images figcaption{font-size:11px;color:#5b5578;margin-top:4px;overflow-wrap:anywhere}',
      '.empty{color:#5b5578;font-style:italic;margin:4px 0}',
      '@media print{body{background:#fff;padding:0}.page{box-shadow:none;border-radius:0;padding:0;max-width:none}.toolbar{display:none}tr{page-break-inside:avoid}}'
    ].join('\n');

    const html = [];
    html.push('<!DOCTYPE html>');
    html.push('<html lang="en"><head><meta charset="utf-8">');
    html.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
    html.push('<title>ReceiptSnap Audit Packet — ' + e(period.label || '') + '</title>');
    html.push('<style>' + css + '</style></head><body><div class="page">');
    html.push('<div class="toolbar"><button id="printBtn" type="button">Print / Save as PDF</button></div>');
    html.push('<h1>ReceiptSnap Audit Packet</h1>');
    html.push('<p class="muted">Period: <strong>' + e(period.label || '') + '</strong> (' + e(period.start || '') + ' to ' + e(period.end || '') + ') · Generated ' + e(packet.generatedAt || '') + '</p>');
    html.push('<p>' + (masked ? '<span class="badge ok">Privacy-masked copy</span>' : '<span class="badge warn">Unmasked copy</span>') +
      '<span class="badge">ReceiptSnap v' + e(packet.version || '') + '</span>' +
      (packet.categoryFilter ? '<span class="badge">Category: ' + e(packet.categoryFilter) + '</span>' : '<span class="badge">All categories</span>') + '</p>');

    html.push('<h2>Summary</h2><div class="cover">');
    html.push('<div class="stat"><div class="k">Counted receipts</div><div class="v">' + e(totals.countedReceipts) + '</div></div>');
    html.push('<div class="stat"><div class="k">Total spent' + (cur ? ' (' + e(cur) + ')' : '') + '</div><div class="v">' + e(formatMoney(totals.totalSpent || 0, cur)) + '</div></div>');
    html.push('<div class="stat"><div class="k">Excluded duplicates</div><div class="v">' + e(totals.excludedDuplicates) + '</div></div>');
    html.push('<div class="stat"><div class="k">Other currencies</div><div class="v">' + e(totals.excludedOtherCurrencies) + '</div></div>');
    html.push('</div>');
    html.push('<p class="muted">' + e(packet.note || '') + '</p>');

    html.push('<h2>Totals by category</h2>');
    const catKeys = Object.keys(totals.byCategory || {});
    if (!catKeys.length) html.push('<p class="empty">No counted spending in this selection.</p>');
    else {
      html.push('<table><thead><tr><th>Category</th><th class="num">Amount</th></tr></thead><tbody>');
      for (const c of catKeys) html.push('<tr><td>' + e(c) + '</td><td class="num">' + e(formatMoney(totals.byCategory[c], cur)) + '</td></tr>');
      html.push('</tbody></table>');
    }

    html.push('<h2>Flagged items</h2><h3>Needs review (' + flags.needsReview.length + ')</h3>');
    if (!flags.needsReview.length) html.push('<p class="empty">None.</p>');
    else {
      html.push('<table><thead><tr><th>Receipt_ID</th><th>Date</th><th>Shop</th><th class="num">Total</th></tr></thead><tbody>');
      for (const n of flags.needsReview) html.push('<tr><td>' + e(n.receiptId) + '</td><td>' + e(n.date) + '</td><td>' + e(n.shop) + '</td><td class="num">' + e(formatMoney(n.total, n.currency)) + '</td></tr>');
      html.push('</tbody></table>');
    }
    html.push('<h3>Duplicates excluded (' + flags.duplicates.length + ')</h3>');
    if (!flags.duplicates.length) html.push('<p class="empty">None.</p>');
    else {
      html.push('<table><thead><tr><th>Receipt_ID</th><th>Date</th><th>Shop</th><th class="num">Total</th><th>Duplicate of</th></tr></thead><tbody>');
      for (const d of flags.duplicates) html.push('<tr><td>' + e(d.receiptId) + '</td><td>' + e(d.date) + '</td><td>' + e(d.shop) + '</td><td class="num">' + e(formatMoney(d.total, d.currency)) + '</td><td>' + e(d.duplicateOf || '—') + '</td></tr>');
      html.push('</tbody></table>');
    }
    html.push('<h3>Anomalies detected (' + flags.anomalies.length + ')</h3>');
    if (!flags.anomalies.length) html.push('<p class="empty">None.</p>');
    else {
      for (const a of flags.anomalies) {
        if (a.kind === 'recurring') {
          html.push('<div class="flag"><strong>Recurring charge:</strong> ' + e(a.shop) + ' — ' + e(formatMoney(a.expectedAmount, a.currency)) + ' / ' + e(a.cadence === 'weekly' ? 'week' : 'month') +
            ' · ' + e(a.count) + ' charges · last ' + e(a.lastDate) + ' · next expected ' + e(a.nextDate) + ' · receipts: ' + e((a.receiptIds || []).join(', ')) + '</div>');
        } else {
          html.push('<div class="flag"><strong>Price jump:</strong> ' + e(a.item) + ' at ' + e(a.shop) + ' — now ' + e(formatMoney(a.latestPrice, a.currency)) +
            ' vs usual ' + e(formatMoney(a.usualPrice, a.currency)) + ' (+' + e(a.pct) + '%) · ' + e(a.date) + ' · receipt ' + e(a.receiptId) + '</div>');
        }
      }
    }

    html.push('<h2>Receipts (' + (packet.receipts || []).length + ')</h2>');
    if (!(packet.receipts || []).length) html.push('<p class="empty">No receipts in this selection.</p>');
    else {
      html.push('<table><thead><tr><th>Receipt_ID</th><th>Recorded</th><th>Updated</th><th>Date</th><th>Shop</th><th>Category / Splits</th><th>Currency</th><th class="num">Subtotal</th><th class="num">Tax</th><th class="num">Total</th><th>Payment</th><th>Warranty until</th><th>Confidence</th><th>Status</th><th>Items</th></tr></thead><tbody>');
      for (const r of packet.receipts) {
        const catCell = e(r.Category) + (Array.isArray(r.splits) && r.splits.length
          ? ' — splits: ' + r.splits.map(function (sp) { return e(sp.category) + ' ' + e(formatMoney(sp.amount, r.Currency)); }).join('; ')
          : '');
        const itemLines = (r.items || []).map(function (it) { return e(it.name) + ' ×' + e(it.quantity) + (it.unit ? ' ' + e(it.unit) : '') + (it.unitPrice === null || it.unitPrice === undefined ? '' : ' @ ' + e(it.unitPrice)); }).join('; ');
        const itemsCell = [e(r.Items_Summary || ''), itemLines ? '<span class="muted">' + itemLines + '</span>' : ''].filter(Boolean).join('<br>') || '—';
        const stamp = function (v) { return String(v || '').replace('T', ' ').replace(/\.\d+Z$/, 'Z').slice(0, 20) || '—'; };
        html.push('<tr><td>' + e(r.receiptId) + '</td><td>' + e(stamp(r.timestamp)) + '</td><td>' + e(stamp(r.updatedAt)) + '</td><td>' + e(r.Date) + '</td><td>' + e(r.Shop_Name) + '</td><td>' + catCell + '</td><td>' + e(r.Currency) + '</td>' +
          '<td class="num">' + (r.Subtotal === null || r.Subtotal === undefined ? '—' : e(r.Subtotal)) + '</td>' +
          '<td class="num">' + (r.Tax === null || r.Tax === undefined ? '—' : e(r.Tax)) + '</td>' +
          '<td class="num">' + (r.Total_Amount === null || r.Total_Amount === undefined ? '—' : e(r.Total_Amount)) + '</td>' +
          '<td>' + e(r.Payment_Method || '—') + '</td><td>' + e(r.Warranty_Until || '—') + '</td>' +
          '<td class="num">' + (r.Confidence === null || r.Confidence === undefined ? '—' : e(r.Confidence)) + '</td>' +
          '<td>' + e(r.Status) + '</td><td>' + itemsCell + '</td></tr>');
      }
      html.push('</tbody></table>');
    }

    if (packet.imagesSummary && (packet.images && packet.images.length || packet.imagesSummary.included || packet.imagesSummary.omittedUnmasked || packet.imagesSummary.notOnDevice)) {
      html.push('<h2>Receipt images</h2>');
      html.push('<p class="muted">Included: ' + e(packet.imagesSummary.included) + ' · Omitted because they were not masked before upload: ' + e(packet.imagesSummary.omittedUnmasked) + ' · No on-device image: ' + e(packet.imagesSummary.notOnDevice) + '</p>');
      if (packet.images && packet.images.length) {
        html.push('<div class="images">');
        for (const im of packet.images) {
          html.push('<figure><img alt="Receipt image for ' + e(im.receiptId) + '" src="' + e(im.dataUrl) + '"><figcaption>' + e(im.receiptId) + (im.maskedBeforeUpload ? ' · redacted before upload' : '') + '</figcaption></figure>');
        }
        html.push('</div>');
      }
    }

    const embedded = JSON.stringify(packet).replace(/</g, '\\u003c');
    html.push('<script type="application/json" id="audit-data">' + embedded + '<\/script>');
    html.push('<script>(function(){var b=document.getElementById("printBtn");if(b){b.addEventListener("click",function(){try{window.print();}catch(e){}});}})();<\/script>');
    html.push('</div></body></html>');
    return html.join('\n');
  }

  function escHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function buildAuditCsv(rows, masked) {
    const headers = [
      'Receipt_ID', 'Timestamp', 'Updated_At', 'Date', 'Shop_Name', 'Category', 'Currency',
      'Subtotal', 'Tax', 'Total_Amount', 'Payment_Method', 'Items_Summary', 'Confidence', 'Status', 'Warranty_Until'
    ];
    const numericKeys = { Subtotal: true, Tax: true, Total_Amount: true, Confidence: true };
    const lines = [headers.join(',')];
    for (const row of rows) {
      const r = exportRowFromCache(row, masked);
      const vals = [
        r.receiptId, r.timestamp, r.updatedAt, r.Date, r.Shop_Name, r.Category, r.Currency,
        r.Subtotal, r.Tax, r.Total_Amount, r.Payment_Method, r.Items_Summary, r.Confidence, r.Status, r.Warranty_Until
      ];
      const keys = ['receiptId', 'timestamp', 'updatedAt', 'Date', 'Shop_Name', 'Category', 'Currency', 'Subtotal', 'Tax', 'Total_Amount', 'Payment_Method', 'Items_Summary', 'Confidence', 'Status', 'Warranty_Until'];
      lines.push(vals.map(function (v, i) { return csvCell(v, !numericKeys[keys[i]]); }).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, attrs: { download: filename }, style: { display: 'none' } });
    document.body.appendChild(a);
    try { a.click(); } catch (e) { /* ignore */ }
    setTimeout(function () {
      try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e) { /* ignore */ }
      try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
    }, 2500);
  }

  /** v1.5-compatible CSV / JSON export for the chosen month (category filter applies when set). */
  function doExport(kind) {
    const note = $('exportNote');
    const monthInput = $('exportMonth');
    const month = String((monthInput && monthInput.value) || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      setFormNote(note, 'Choose a month to export (select Month as the period).', 'error');
      return;
    }
    const masked = !!settings.maskOnExport;
    const catEl = $('exportCategory');
    const category = catEl && catEl.value ? catEl.value : 'all';
    const rows = exportRowsForSelection(monthDateRange(month), category);
    const catNote = category !== 'all' ? ' in ' + category : '';
    if (!rows.length) {
      setFormNote(note, 'No receipts cached for ' + monthLabel(month) + catNote + '. Sync receipts first, then export.', 'error');
      return;
    }
    const baseName = 'receiptsnap-audit-' + month + (category !== 'all' ? '-' + category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') : '') + (masked ? '-masked' : '');
    try {
      let filename, blob;
      if (kind === 'csv') {
        filename = baseName + '.csv';
        blob = new Blob(['\uFEFF' + buildAuditCsv(rows, masked)], { type: 'text/csv;charset=utf-8' });
      } else {
        filename = baseName + '.json';
        const packet = buildAuditPacket(month, rows, masked, { category: category });
        blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
      }
      downloadBlob(filename, blob);
      const n = rows.length;
      setFormNote(note, 'Exported ' + n + ' receipt' + (n === 1 ? '' : 's') + ' for ' + monthLabel(month) + catNote + ' as ' + kind.toUpperCase() + (masked ? ' (privacy-masked copy)' : '') + '.', 'success');
      toast('success', 'Export ready.', { duration: 2600 });
    } catch (e) {
      setFormNote(note, "Couldn't create the export on this device (storage may be full).", 'error');
    }
  }

  function blobByteLength(text) {
    try { return new TextEncoder().encode(text).length; } catch (e) { return text.length; }
  }

  /**
   * v2 Audit Packet: fully on-device. Produces a self-contained HTML report, a
   * JSON data file and a manifest with SHA-256 checksums. No network calls.
   */
  async function doExportPacket() {
    const note = $('exportNote');
    const opts = readExportOptions();
    if (!opts.ok) { setFormNote(note, opts.error, 'error'); return; }
    const masked = !!settings.maskOnExport;
    const rows = exportRowsForSelection({ start: opts.start, end: opts.end }, opts.category);
    const catNote = opts.category !== 'all' ? ' in ' + opts.category : '';
    if (!rows.length) {
      setFormNote(note, 'No receipts cached for ' + opts.label + catNote + '. Sync receipts first, then export.', 'error');
      return;
    }
    const btn = $('exportPacketBtn');
    if (btn) btn.disabled = true;
    try {
      const generatedAt = nowIso();
      const flags = buildAuditFlags(rows, opts.category, masked);
      const images = collectAuditImages(rows, opts.includeImages, masked);
      const period = { mode: opts.mode, month: opts.month, start: opts.start, end: opts.end, label: opts.label, slug: opts.slug };
      const packet = buildAuditPacket(period, rows, masked, { category: opts.category, flags: flags, images: images, generatedAt: generatedAt });
      const jsonText = JSON.stringify(packet, null, 2);
      const htmlText = buildAuditReportHtml(packet, period);
      const enc = new TextEncoder();
      const jsonBytes = enc.encode(jsonText);
      const htmlBytes = enc.encode(htmlText);
      const jsonSha = await sha256Hex(jsonBytes.buffer);
      const htmlSha = await sha256Hex(htmlBytes.buffer);
      const baseName = 'receiptsnap-audit-' + opts.slug + '-' + exportTimestamp(new Date()) + (masked ? '-masked' : '');
      const files = [
        { name: baseName + '.html', mime: 'text/html;charset=utf-8', text: htmlText, bytes: htmlBytes.length, sha256: htmlSha },
        { name: baseName + '.json', mime: 'application/json', text: jsonText, bytes: jsonBytes.length, sha256: jsonSha }
      ];
      const manifestName = baseName + '.manifest.json';
      const manifest = {
        app: 'ReceiptSnap', version: APP_VERSION, kind: 'audit-manifest',
        generatedAt: generatedAt,
        period: { mode: opts.mode, start: opts.start, end: opts.end, label: opts.label },
        categoryFilter: opts.category === 'all' ? null : opts.category,
        masked: masked,
        baseCurrency: packet.baseCurrency,
        images: { included: images.included, omittedUnmasked: images.omittedUnmasked, notOnDevice: images.notOnDevice },
        files: files.map(function (f) { return { name: f.name, mime: f.mime, bytes: f.bytes, sha256: f.sha256 }; })
      };
      const manifestText = JSON.stringify(manifest, null, 2);

      // Share sheets on mobile when the browser can share files; otherwise (and on cancel) download.
      let shared = false;
      try {
        if (typeof navigator.canShare === 'function' && typeof navigator.share === 'function' && typeof File === 'function') {
          const shareFiles = [
            new File([files[0].text], files[0].name, { type: files[0].mime }),
            new File([files[1].text], files[1].name, { type: files[1].mime }),
            new File([manifestText], manifestName, { type: 'application/json' })
          ];
          if (navigator.canShare({ files: shareFiles })) {
            await navigator.share({ files: shareFiles, title: 'ReceiptSnap Audit Packet' });
            shared = true;
          }
        }
      } catch (shareErr) { shared = false; }

      if (!shared) {
        downloadBlob(files[0].name, new Blob([files[0].text], { type: files[0].mime }));
        downloadBlob(files[1].name, new Blob([files[1].text], { type: files[1].mime }));
        downloadBlob(manifestName, new Blob([manifestText], { type: 'application/json' }));
      }
      const imgNote = opts.includeImages
        ? ' Images: ' + images.included + ' included' +
          (images.omittedUnmasked ? ', ' + images.omittedUnmasked + ' omitted (not masked before upload)' : '') +
          (images.notOnDevice ? ', ' + images.notOnDevice + ' not stored on this device' : '') + '.'
        : '';
      setFormNote(note, (shared ? 'Shared' : 'Generated') + ' Audit Packet for ' + opts.label + catNote + ': ' + rows.length + ' receipt' + (rows.length === 1 ? '' : 's') +
        ', HTML + JSON + checksum manifest' + (masked ? ' (privacy-masked copy)' : '') + '.' + imgNote, 'success');
      toast('success', shared ? 'Audit Packet shared.' : 'Audit Packet ready.', { duration: 2800 });
    } catch (e) {
      setFormNote(note, "Couldn't create the Audit Packet on this device (storage may be full).", 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------------------------------------------------- Warranty Vault */
  function warrantyProductText(entry) {
    const f = entry.fields || {};
    const items = normalizeItemList(f.items);
    if (items.length) {
      return items.map(function (it) {
        return it.name + (it.quantity > 1 ? ' ×' + it.quantity : '');
      }).join(', ').slice(0, 200);
    }
    const summary = String(f.Items_Summary || '').replace(/\s+/g, ' ').trim();
    if (summary) return summary.slice(0, 200);
    return canonicalCategory(f.Category) || 'Purchase';
  }

  /** Every non-duplicate receipt with a valid Warranty_Until, grouped Active / Expiring soon / Expired. */
  function warrantyEntries() {
    const today = todayIso();
    const out = [];
    for (const row of state.cache) {
      if (!row) continue;
      if (rowStatus(row) === 'duplicate') continue;
      const f = rowFields(row);
      const w = String(f.Warranty_Until || '');
      if (!isValidIsoDate(w)) continue;
      const days = daysBetweenIso(today, w);
      if (!isFinite(days)) continue;
      const group = days < 0 ? 'expired' : (days <= WARRANTY_EXPIRING_DAYS ? 'expiring' : 'active');
      out.push({ row: row, fields: f, receiptId: row.receiptId, shop: String(f.Shop_Name || 'Receipt'), warrantyUntil: w, days: days, group: group });
    }
    out.sort(function (a, b) {
      const rank = { expiring: 0, active: 1, expired: 2 };
      if (rank[a.group] !== rank[b.group]) return rank[a.group] - rank[b.group];
      if (a.warrantyUntil !== b.warrantyUntil) {
        if (a.group === 'expired') return a.warrantyUntil > b.warrantyUntil ? -1 : 1;
        return a.warrantyUntil < b.warrantyUntil ? -1 : 1;
      }
      return String(a.receiptId).localeCompare(String(b.receiptId));
    });
    return out;
  }

  function warrantyWhenText(entry) {
    const d = entry.days;
    if (d < 0) return 'Expired ' + Math.abs(d) + ' day' + (Math.abs(d) === 1 ? '' : 's') + ' ago';
    if (d === 0) return 'Ends today';
    return entry.group === 'expiring'
      ? 'Ends in ' + d + ' day' + (d === 1 ? '' : 's')
      : d + ' day' + (d === 1 ? '' : 's') + ' remaining';
  }

  /** In-app Home chip when a warranty ends within 30 days (inclusive). No push notifications. */
  function renderWarrantyChip() {
    const el = $('homeWarrantyChip');
    if (!el) return;
    clear(el);
    const due = warrantyEntries().filter(function (e) { return e.group === 'expiring'; });
    if (!due.length) { el.hidden = true; return; }
    el.hidden = false;
    const first = due[0];
    const label = due.length === 1
      ? (first.days === 0 ? 'Warranty ends today: ' + first.shop : 'Warranty ends in ' + first.days + ' day' + (first.days === 1 ? '' : 's') + ': ' + first.shop)
      : due.length + ' warranties end within ' + WARRANTY_EXPIRING_DAYS + ' days';
    el.appendChild(h('button', {
      class: 'warranty-chip', type: 'button',
      attrs: { 'aria-label': label + '. Open Warranty Vault.' },
      on: { click: function () { openWarrantyVault(); } }
    },
      h('span', { class: 'warranty-chip-icon' }, icon('shield')),
      h('span', { class: 'warranty-chip-text', text: label }),
      h('span', { class: 'warranty-chip-go', text: 'View' })
    ));
  }

  function icsEscape(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }
  function icsDateValue(iso) { return String(iso).replace(/-/g, ''); }
  function icsStampUtc(d) {
    return String(d.getUTCFullYear()) + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + 'T' +
      pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds()) + 'Z';
  }

  /** RFC 5545 calendar with one all-day event on each warranty end date. */
  function buildWarrantyIcs(entries, now) {
    const stamp = icsStampUtc(now || new Date());
    const lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ReceiptSnap//Warranty Vault//EN',
      'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:ReceiptSnap Warranties'
    ];
    for (const e of entries) {
      const end = e.warrantyUntil;
      const next = addDaysIso(end, 1);
      const product = warrantyProductText(e);
      const summary = 'Warranty ends: ' + e.shop + (product ? ' — ' + product : '');
      const desc = [
        'Receipt ' + e.receiptId, e.shop, product,
        'Purchased ' + String(e.fields.Date || ''), 'Warranty ends ' + end
      ].join('\n');
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + e.receiptId + '@receiptsnap');
      lines.push('DTSTAMP:' + stamp);
      lines.push('DTSTART;VALUE=DATE:' + icsDateValue(end));
      lines.push('DTEND;VALUE=DATE:' + icsDateValue(next));
      lines.push('SUMMARY:' + icsEscape(summary));
      lines.push('DESCRIPTION:' + icsEscape(desc));
      lines.push('TRANSP:TRANSPARENT');
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  function exportWarrantiesIcs() {
    const entries = warrantyEntries();
    if (!entries.length) { toast('info', 'No warranties to export yet. Add a warranty end date to a receipt first.'); return; }
    try {
      const ics = buildWarrantyIcs(entries, new Date());
      downloadBlob('receiptsnap-warranties-' + exportTimestamp(new Date()) + '.ics', new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
      toast('success', 'Calendar file ready (' + entries.length + ' warrant' + (entries.length === 1 ? 'y' : 'ies') + ').', { duration: 3200 });
    } catch (e) {
      toast('error', "Couldn't create the calendar file on this device.");
    }
  }

  function openWarrantyVault() {
    state.warrantyUi = { query: '', group: 'all' };
    const searchInput = h('input', {
      id: 'warrantySearch', type: 'search', autocomplete: 'off', placeholder: 'Search shop or product',
      attrs: { 'aria-label': 'Search warranties by shop or product' }
    });
    const groupsWrap = h('div', { class: 'pill-row', id: 'warrantyGroups', attrs: { role: 'group', 'aria-label': 'Filter warranties' } });
    const listWrap = h('div', { id: 'warrantyList', class: 'stack' });
    const icsBtn = h('button', {
      class: 'btn btn-secondary', type: 'button', id: 'warrantyIcsBtn',
      on: { click: exportWarrantiesIcs }
    }, icon('clock'), 'Export .ics');

    function renderList() {
      const all = warrantyEntries();
      const counts = { all: all.length, active: 0, expiring: 0, expired: 0 };
      for (const e of all) counts[e.group]++;
      const filters = [
        { key: 'all', label: 'All' }, { key: 'active', label: 'Active' },
        { key: 'expiring', label: 'Expiring soon' }, { key: 'expired', label: 'Expired' }
      ];
      clear(groupsWrap);
      for (const flt of filters) {
        groupsWrap.appendChild(h('button', {
          class: 'pill', type: 'button',
          attrs: { 'aria-pressed': state.warrantyUi.group === flt.key ? 'true' : 'false' },
          on: { click: function () { state.warrantyUi.group = flt.key; renderList(); } }
        }, flt.label, h('span', { class: 'pill-count', text: String(counts[flt.key]) })));
      }
      clear(listWrap);
      const q = state.warrantyUi.query.trim().toLowerCase();
      const matches = all.filter(function (e) {
        if (state.warrantyUi.group !== 'all' && e.group !== state.warrantyUi.group) return false;
        if (!q) return true;
        const hay = [e.shop, warrantyProductText(e), String(e.fields.Items_Summary || ''), String(e.receiptId || ''), canonicalCategory(e.fields.Category)].join(' ').toLowerCase();
        return hay.indexOf(q) !== -1;
      });
      if (!all.length) {
        listWrap.appendChild(emptyState('shield', 'No warranties saved yet. Add a warranty end date (Warranty_Until) when you review or edit a receipt.'));
        return;
      }
      if (!matches.length) {
        listWrap.appendChild(emptyState('search', 'No warranties match your search or filter.'));
        return;
      }
      for (const e of matches) {
        const f = e.fields;
        const product = warrantyProductText(e);
        const metaParts = [canonicalCategory(f.Category)];
        if (f.Total_Amount !== null && f.Total_Amount !== undefined && f.Total_Amount !== '' && isFinite(Number(f.Total_Amount))) {
          metaParts.push(formatMoney(f.Total_Amount, f.Currency));
        }
        metaParts.push('Receipt ' + e.receiptId);
        if (f.Payment_Method) metaParts.push(String(f.Payment_Method));
        const badgeLabel = e.group === 'expired' ? 'Expired' : e.group === 'expiring' ? 'Expiring soon' : 'Active';
        const badgeTone = e.group === 'expired' ? 'danger' : e.group === 'expiring' ? 'warning' : 'success';
        const openBtn = h('button', {
          class: 'btn btn-secondary btn-small', type: 'button',
          on: { click: function () { closeSheet(true); openReceiptEditorById(e.receiptId, null); } }
        }, 'Open receipt');
        listWrap.appendChild(h('div', { class: 'warranty-item warranty-' + e.group },
          h('div', { class: 'warranty-head' },
            h('strong', { text: e.shop }),
            h('span', { class: 'chip chip-' + badgeTone, text: badgeLabel })
          ),
          h('p', { class: 'warranty-product', text: product }),
          h('span', { class: 'warranty-line', text: 'Bought ' + formatShortDate(String(f.Date || ''), true) + ' · Warranty ends ' + formatShortDate(e.warrantyUntil, true) + ' · ' + warrantyWhenText(e) }),
          h('span', { class: 'warranty-line', text: metaParts.join(' · ') }),
          h('div', { class: 'warranty-actions' }, openBtn)
        ));
      }
    }
    searchInput.addEventListener('input', function () {
      state.warrantyUi.query = searchInput.value || '';
      renderList();
    });
    const body = [
      h('p', { text: 'Receipts with a warranty end date, grouped by Active, Expiring soon (within ' + WARRANTY_EXPIRING_DAYS + ' days) and Expired. Reminders appear on Home; export an .ics file to add them to your calendar.' }),
      h('div', { class: 'warranty-toolbar' }, searchInput, icsBtn),
      groupsWrap,
      listWrap
    ];
    openSheet({
      title: 'Warranty Vault', body: body, initialFocus: searchInput,
      onClose: function () { state.warrantyUi = { query: '', group: 'all' }; }
    });
    renderList();
  }


  /* ------------------------------------------------------- Voice notes (v2) */
  const VOICE_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/aac'];
  const VOICE_ALLOWED_MIMES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/aac', 'audio/flac'];
  const voiceState = {
    active: false, stream: null, recorder: null, chunks: [], startedAt: 0,
    timer: null, autoStop: null, cancelled: false, closed: true,
    targetId: null, returnFocus: null, keepEditor: false, ui: null
  };

  function voiceSupported() {
    return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function' && typeof window.MediaRecorder === 'function');
  }

  function pickVoiceMimeType() {
    if (typeof window.MediaRecorder !== 'function' || typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
    for (const t of VOICE_MIME_CANDIDATES) {
      try { if (window.MediaRecorder.isTypeSupported(t)) return t; } catch (e) { /* try next */ }
    }
    return '';
  }

  function voiceBaseMime(mime) {
    const base = String(mime || '').split(';')[0].trim().toLowerCase();
    if (base === 'audio/x-wav' || base === 'audio/wave' || base === 'audio/vnd.wave') return 'audio/wav';
    if (base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
    if (base === 'audio/mp3') return 'audio/mpeg';
    return base;
  }

  function setVoiceStatus(ui, text, tone) {
    if (!ui || !ui.statusEl) return;
    ui.statusEl.textContent = text || '';
    ui.statusEl.className = 'voice-status' + (tone ? ' is-' + tone : '');
  }

  function stopVoiceTimers() {
    if (voiceState.timer) { clearInterval(voiceState.timer); voiceState.timer = null; }
    if (voiceState.autoStop) { clearTimeout(voiceState.autoStop); voiceState.autoStop = null; }
  }

  function releaseVoiceStream() {
    if (voiceState.stream) {
      try { for (const tr of voiceState.stream.getTracks()) tr.stop(); } catch (e) { /* ignore */ }
    }
    voiceState.stream = null;
  }

  function setVoiceButtons(ui, mode) {
    if (!ui) return;
    if (ui.recBtn) {
      ui.recBtn.hidden = mode === 'recording' || mode === 'processing';
      ui.recBtn.disabled = mode === 'processing' || mode === 'disabled';
    }
    if (ui.stopBtn) {
      ui.stopBtn.hidden = mode !== 'recording';
      ui.stopBtn.disabled = mode !== 'recording';
    }
  }

  function abortVoiceSession() {
    voiceState.closed = true;
    voiceState.cancelled = true;
    stopVoiceTimers();
    const rec = voiceState.recorder;
    voiceState.recorder = null;
    voiceState.active = false;
    if (rec) { try { rec.stop(); } catch (e) { /* ignore */ } }
    releaseVoiceStream();
    voiceState.chunks = [];
  }

  function resetVoiceSession() {
    abortVoiceSession();
    voiceState.ui = null;
    voiceState.targetId = null;
    voiceState.returnFocus = null;
    voiceState.keepEditor = false;
  }

  function updateVoiceRecordingStatus() {
    const ui = voiceState.ui;
    if (!ui) return;
    const elapsed = Math.min(VOICE_MAX_SECONDS, Math.floor((Date.now() - voiceState.startedAt) / 1000));
    setVoiceStatus(ui, 'Recording… ' + elapsed + 's / ' + VOICE_MAX_SECONDS + 's — tap Stop when done.', 'rec');
  }

  function voiceFallbackManual() {
    const targetId = voiceState.targetId;
    const returnFocus = voiceState.returnFocus || null;
    const hadEditor = !!state.editor || voiceState.keepEditor;
    abortVoiceSession();
    closeSheet(true);
    resetVoiceSession();
    if (hadEditor) {
      if (!state.editor && targetId) { try { openReceiptEditorById(targetId, null); } catch (e) { /* ignore */ } }
      return;
    }
    if (targetId) openReceiptEditorById(targetId, null);
    else openManualEditor({ returnFocus: returnFocus });
  }

  function voiceUnavailable(message) {
    stopVoiceTimers();
    releaseVoiceStream();
    voiceState.active = false;
    const ui = voiceState.ui;
    if (ui) {
      setVoiceButtons(ui, 'idle');
      setVoiceStatus(ui, message, 'error');
      if (ui.manualBtn) {
        ui.manualBtn.classList.add('is-suggested');
        try { ui.manualBtn.focus(); } catch (e) { /* ignore */ }
      }
    }
    try {
      toast('warning', message, {
        actionLabel: 'Manual entry', duration: 7000,
        onAction: function () { voiceFallbackManual(); }
      });
    } catch (e) { /* ignore */ }
  }

  function voiceErrorMessage(err) {
    const code = err && err.code;
    const msg = err && typeof err.message === 'string' ? err.message.trim() : '';
    if (code === 'GEMINI_QUOTA') return 'AI quota reached for now. Try again later, or enter the details manually.';
    if (code === 'GEMINI_UNAVAILABLE') return 'The AI service is temporarily unavailable. Try again, or enter the details manually.';
    if (code === 'UNSUPPORTED_MIME') return msg || 'This audio format is not supported. Try again or enter the details manually.';
    if (code === 'NETWORK' || code === 'TIMEOUT') return 'Could not reach the backend. Check your connection, or enter the details manually.';
    if (code === 'AUTH_FAIL' || code === 'CONFIG_ERROR' || code === 'BAD_ACTION') {
      return (msg || 'Voice notes are not available right now.') + ' You can enter the details manually.';
    }
    return (msg || 'Could not read the voice note.') + ' Try again, or enter the details manually.';
  }

  function handleVoiceRecorderStop(recorder) {
    if (voiceState.recorder !== recorder) return; // stale callback from an aborted session
    stopVoiceTimers();
    releaseVoiceStream();
    voiceState.active = false;
    voiceState.recorder = null;
    const chunks = voiceState.chunks.slice();
    voiceState.chunks = [];
    const cancelled = voiceState.cancelled;
    const mime = voiceBaseMime((recorder && recorder.mimeType) || '');
    const ui = voiceState.ui;
    if (cancelled || voiceState.closed || !ui) return;
    const blob = new Blob(chunks, { type: mime || 'application/octet-stream' });
    processVoiceBlob(blob, mime, ui);
  }

  async function processVoiceBlob(blob, mime, ui) {
    if (!blob || !blob.size) {
      setVoiceButtons(ui, 'idle');
      setVoiceStatus(ui, 'That recording was empty. Try again, or enter the details manually.', 'error');
      if (ui.manualBtn) { ui.manualBtn.classList.add('is-suggested'); try { ui.manualBtn.focus(); } catch (e) { /* ignore */ } }
      return;
    }
    if (blob.size > VOICE_MAX_BYTES) {
      setVoiceButtons(ui, 'idle');
      setVoiceStatus(ui, 'That voice note is too long (' + (blob.size / (1024 * 1024)).toFixed(1) + ' MB). Keep it under ' + VOICE_MAX_SECONDS + ' seconds, or enter the details manually.', 'error');
      if (ui.manualBtn) { ui.manualBtn.classList.add('is-suggested'); try { ui.manualBtn.focus(); } catch (e) { /* ignore */ } }
      return;
    }
    const baseMime = voiceBaseMime(mime || blob.type || '');
    if (VOICE_ALLOWED_MIMES.indexOf(baseMime) === -1) {
      voiceUnavailable('This browser recorded an audio format the backend does not accept (' + (baseMime || 'unknown') + '). Enter the details manually instead.');
      return;
    }
    setVoiceButtons(ui, 'processing');
    setVoiceStatus(ui, 'Reading your voice note with AI…', 'info');
    const targetId = voiceState.targetId;
    try {
      const buf = await blob.arrayBuffer();
      const audioBase64 = bytesToBase64(new Uint8Array(buf));
      const payload = { action: 'voice', token: settings.appToken, audioBase64: audioBase64, audioMimeType: baseMime };
      if (targetId) payload.adjustTargetReceiptId = targetId;
      const res = await apiRequest(payload);
      const data = res && res.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw { code: 'BAD_RESPONSE', message: 'The voice note could not be read.' };
      }
      if (voiceState.closed) return;
      const returnFocus = voiceState.returnFocus;
      const keepEditor = voiceState.keepEditor;
      abortVoiceSession();
      closeSheet(true);
      resetVoiceSession();
      openVoiceResultEditor(data, res, { adjustTargetReceiptId: targetId, returnFocus: returnFocus, keepEditor: keepEditor });
    } catch (err) {
      if (voiceState.closed) return;
      const msg = voiceErrorMessage(err);
      setVoiceButtons(ui, 'idle');
      setVoiceStatus(ui, msg, 'error');
      if (ui.manualBtn) { ui.manualBtn.classList.add('is-suggested'); try { ui.manualBtn.focus(); } catch (e) { /* ignore */ } }
    }
  }

  async function startVoiceRecording() {
    const ui = voiceState.ui;
    if (!ui || voiceState.active) return;
    if (voiceState.closed) return;
    if (!voiceSupported()) { voiceUnavailable("Voice recording isn't available on this browser or connection. Enter the receipt manually instead."); return; }
    if (!isConfigured()) { voiceUnavailable('Connect your backend in Vault & Sync to use voice notes. You can enter the receipt manually instead.'); return; }
    voiceState.cancelled = false;
    ui.recBtn.disabled = true;
    setVoiceStatus(ui, 'Waiting for microphone permission…', 'info');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'PermissionDeniedError');
      voiceUnavailable(denied ? 'Microphone permission was denied. You can enter the receipt manually instead.' : 'Microphone unavailable. You can enter the receipt manually instead.');
      return;
    }
    if (voiceState.closed || !voiceState.ui) {
      try { for (const tr of stream.getTracks()) tr.stop(); } catch (e) { /* ignore */ }
      return;
    }
    voiceState.stream = stream;
    const mime = pickVoiceMimeType();
    let recorder;
    try {
      recorder = mime ? new window.MediaRecorder(stream, { mimeType: mime }) : new window.MediaRecorder(stream);
    } catch (e1) {
      try { recorder = new window.MediaRecorder(stream); }
      catch (e2) { releaseVoiceStream(); voiceUnavailable("Voice recording couldn't start on this device. Enter the receipt manually instead."); return; }
    }
    voiceState.recorder = recorder;
    voiceState.chunks = [];
    voiceState.startedAt = Date.now();
    recorder.ondataavailable = function (ev) {
      try { if (ev && ev.data && ev.data.size > 0) voiceState.chunks.push(ev.data); } catch (e) { /* ignore */ }
    };
    recorder.onerror = function () {
      stopVoiceTimers();
      releaseVoiceStream();
      voiceState.active = false;
      voiceState.recorder = null;
      if (!voiceState.closed && voiceState.ui) {
        setVoiceButtons(voiceState.ui, 'idle');
        voiceUnavailable('Voice recording ran into a problem. Enter the receipt manually instead.');
      }
    };
    recorder.onstop = function () { handleVoiceRecorderStop(recorder); };
    try {
      recorder.start(250);
    } catch (e3) {
      stopVoiceTimers();
      releaseVoiceStream();
      voiceState.recorder = null;
      voiceUnavailable("Voice recording couldn't start on this device. Enter the receipt manually instead.");
      return;
    }
    voiceState.active = true;
    setVoiceButtons(ui, 'recording');
    updateVoiceRecordingStatus();
    voiceState.timer = setInterval(updateVoiceRecordingStatus, 250);
    voiceState.autoStop = setTimeout(function () {
      if (voiceState.active && voiceState.recorder) stopVoiceRecording();
    }, VOICE_MAX_SECONDS * 1000);
  }

  function stopVoiceRecording() {
    if (!voiceState.active || !voiceState.recorder) return;
    stopVoiceTimers();
    voiceState.active = false;
    const ui = voiceState.ui;
    if (ui) {
      setVoiceButtons(ui, 'processing');
      setVoiceStatus(ui, 'Finishing recording…', 'info');
    }
    try { voiceState.recorder.stop(); } catch (e) {
      releaseVoiceStream();
      voiceState.recorder = null;
      if (ui && !voiceState.closed) { setVoiceButtons(ui, 'idle'); setVoiceStatus(ui, 'Could not stop the recording. Try again or enter the details manually.', 'error'); }
    }
  }

  function openVoiceSheet(opts) {
    opts = opts || {};
    resetVoiceSession();
    voiceState.closed = false;
    voiceState.cancelled = false;
    voiceState.targetId = opts.adjustTargetReceiptId ? String(opts.adjustTargetReceiptId) : null;
    voiceState.returnFocus = opts.returnFocus || null;
    voiceState.keepEditor = !!state.editor;

    const statusEl = h('p', { class: 'voice-status', id: 'voiceStatus', attrs: { 'aria-live': 'polite' } });
    const recBtn = h('button', {
      class: 'btn btn-primary', type: 'button', id: 'voiceRecordBtn',
      on: { click: function () { startVoiceRecording(); } }
    }, icon('mic'), 'Start recording');
    const stopBtn = h('button', {
      class: 'btn btn-secondary', type: 'button', id: 'voiceStopBtn', hidden: true,
      on: { click: function () { stopVoiceRecording(); } }
    }, 'Stop & use note');
    const manualBtn = h('button', {
      class: 'btn btn-ghost btn-block', type: 'button', id: 'voiceManualBtn',
      on: { click: function () { voiceFallbackManual(); } }
    }, 'Enter manually instead');
    const ui = { statusEl: statusEl, recBtn: recBtn, stopBtn: stopBtn, manualBtn: manualBtn };
    voiceState.ui = ui;

    const body = [
      h('p', { text: 'Describe the receipt in a few seconds — for example: “Paid 450 taka at Rahim Store today for groceries, cash.” ReceiptSnap reads it with AI and opens the editor for you to confirm. Nothing is saved until you tap Save, and the audio is never stored in your Sheet.' })
    ];
    if (voiceState.targetId) {
      body.push(h('p', { class: 'voice-target', text: 'Voice adjustment for receipt ' + voiceState.targetId + '. Say what should change — the editor opens with the adjusted fields for you to confirm.' }));
    }
    body.push(statusEl);
    body.push(h('div', { class: 'sheet-actions voice-actions' }, recBtn, stopBtn));
    body.push(manualBtn);
    body.push(h('p', { class: 'field-help', text: 'Up to ' + VOICE_MAX_SECONDS + ' seconds. The clip is sent to your Apps Script backend for Gemini audio understanding and is not saved.' }));

    let ready = true, readyMsg = 'Tap Start recording and describe the receipt.';
    if (!isConfigured()) {
      ready = false;
      readyMsg = 'Connect your backend in Vault & Sync to use voice notes. You can enter the receipt manually instead.';
    } else if (state.offline) {
      ready = false;
      readyMsg = "You're offline. Voice notes need a connection — enter the receipt manually, or try again when online.";
    } else if (!voiceSupported()) {
      ready = false;
      readyMsg = "Voice recording isn't available on this browser or connection. Enter the receipt manually instead.";
    }
    setVoiceStatus(ui, readyMsg, ready ? 'info' : 'error');
    if (!ready) {
      setVoiceButtons(ui, 'disabled');
      manualBtn.classList.add('is-suggested');
    }

    openSheet({
      title: voiceState.targetId ? 'Voice adjustment' : 'Voice note',
      body: body,
      initialFocus: ready ? recBtn : manualBtn,
      onClose: function () {
        resetVoiceSession();
      }
    });
  }

  function openVoiceResultEditor(data, res, opts) {
    opts = opts || {};
    const targetId = opts.adjustTargetReceiptId || '';
    const fc = (data && data.fieldConfidence && typeof data.fieldConfidence === 'object') ? data.fieldConfidence : null;
    const voiceSummary = String((data && data.voiceSummary) || '').trim();
    const rawConf = data ? data.Confidence : null;
    const confidence = (rawConf !== null && rawConf !== undefined && rawConf !== '' && isFinite(Number(rawConf))) ? Number(rawConf) : null;
    const note = 'Nothing is saved until you tap Save. ' + (targetId ? 'The Sheet is only updated after you confirm.' : 'Check the fields the AI heard before saving.');
    if (targetId) {
      const cacheRow = state.cache.find(function (r) { return r && r.receiptId === targetId; }) || null;
      if (!cacheRow) { toast('error', "That receipt isn't on this device anymore."); return; }
      const src = Object.assign({}, cacheRow.fields, data);
      if ((!Array.isArray(src.splits) || !src.splits.length) && Array.isArray(cacheRow.fields.splits) && cacheRow.fields.splits.length) {
        src.splits = cacheRow.fields.splits;
      }
      const fields = formValuesFromFields(src);
      if (!fields.Date) fields.Date = isValidIsoDate(String(cacheRow.fields.Date || '')) ? cacheRow.fields.Date : todayIso();
      if (!fields.Currency) fields.Currency = String(cacheRow.fields.Currency || settings.baseCurrency || '');
      showEditor({
        kind: 'cache', queueId: null, receiptId: targetId,
        fields: fields, baseline: canonicalFromAny(cacheRow.fields), fieldConfidence: fc,
        dupInfo: null, imageSrc: cacheRow.imagePreview || null,
        title: 'Voice adjustment', chip: chip('Voice · check fields', 'primary', 'mic'),
        saveLabel: 'Save changes', cancelLabel: 'Cancel',
        showConfidence: !!fc, scrollToIssue: false,
        voiceSummary: voiceSummary, voiceNote: note,
        returnFocus: (state.editor && state.editor.returnFocus) || opts.returnFocus || null, dirty: false
      });
      return;
    }
    const fields = formValuesFromFields(data);
    if (!fields.Date) fields.Date = todayIso();
    if (!fields.Currency) fields.Currency = settings.baseCurrency || '';
    showEditor({
      kind: 'manual-new', queueId: null, receiptId: null,
      fields: fields, baseline: null, fieldConfidence: fc,
      dupInfo: null, imageSrc: null,
      title: 'Confirm voice receipt', chip: chip('Voice · check fields', 'primary', 'mic'),
      saveLabel: 'Save receipt', cancelLabel: 'Cancel',
      showConfidence: !!fc, scrollToIssue: false,
      voiceSummary: voiceSummary, voiceNote: note,
      voiceConfidence: confidence,
      returnFocus: opts.returnFocus || null, dirty: false
    });
  }

  /* -------------------------------------------------- configuration & prefs */
  const BACKEND_URL_RE = /^https:\/\/script\.google\.com\/(?:a\/(?:macros\/)?[A-Za-z0-9.-]+\/)?macros\/s\/[A-Za-z0-9_-]+\/exec\/?(?:\?[^\s#]*)?$/;

  function showInputError(input, errEl, msg) {
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    if (errEl) {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    }
  }

  async function validateAndSaveConfig() {
    const urlInput = $('backendUrlInput'), urlErr = $('backendUrlError');
    const tokenInput = $('appTokenInput'), tokenErr = $('appTokenError');
    const url = String((urlInput && urlInput.value) || '').trim();
    const token = String((tokenInput && tokenInput.value) || '').trim();
    let ok = true, firstBad = null;
    if (!url) {
      showInputError(urlInput, urlErr, 'Enter your Apps Script Web App URL.');
      ok = false; firstBad = firstBad || urlInput;
    } else if (/\/dev\/?(\?.*)?$/.test(url)) {
      showInputError(urlInput, urlErr, "That's the test URL. Deploy the Web App and paste the URL that ends in /exec.");
      ok = false; firstBad = firstBad || urlInput;
    } else if (!BACKEND_URL_RE.test(url)) {
      showInputError(urlInput, urlErr, 'Enter the Web App URL that starts with https://script.google.com/ and ends in /exec.');
      ok = false; firstBad = firstBad || urlInput;
    } else {
      showInputError(urlInput, urlErr, '');
    }
    if (!token) {
      showInputError(tokenInput, tokenErr, 'Enter the app token (APP_TOKEN).');
      ok = false; firstBad = firstBad || tokenInput;
    } else {
      showInputError(tokenInput, tokenErr, '');
    }
    if (!ok) {
      if (firstBad) { try { firstBad.focus(); } catch (e) { /* ignore */ } }
      return null;
    }
    const changed = settings.backendUrl !== url || settings.appToken !== token;
    try {
      await saveSetting('backendUrl', url);
      await saveSetting('appToken', token);
    } catch (e) {
      setFormNote($('configNote'), "Couldn't save on this device (storage blocked or full).", 'error');
      return null;
    }
    if (urlInput) { urlInput.value = url; delete urlInput.dataset.dirty; }
    if (tokenInput) { tokenInput.value = token; delete tokenInput.dataset.dirty; }
    return { url: url, token: token, changed: changed };
  }

  async function handleConfigSubmit(ev) {
    if (ev) ev.preventDefault();
    const note = $('configNote');
    const saved = await validateAndSaveConfig();
    if (!saved) {
      setFormNote(note, 'Fix the highlighted fields, then save again.', 'error');
      return;
    }
    if (saved.changed) {
      state.conn = null;
      settings.lastStatus = null;
      try { await dbPut('settings', { key: 'lastStatus', value: null }); } catch (e) { /* ignore */ }
      setFormNote(note, 'Saved on this device. Tap Test connection to check it.', 'success');
    } else {
      setFormNote(note, 'Saved on this device.', 'success');
    }
    toast('success', 'Backend settings saved.', { duration: 2600 });
    renderAll();
    if (saved.changed && !state.offline) triggerDrain(0);
    else scheduleNextDrainCheck();
  }

  function updateTokenToggleUI() {
    const btn = $('toggleTokenBtn'), input = $('appTokenInput'), ic = $('toggleTokenIcon');
    if (!btn || !input) return;
    const shown = input.type === 'text';
    btn.setAttribute('aria-pressed', shown ? 'true' : 'false');
    btn.setAttribute('aria-label', shown ? 'Hide token' : 'Show token');
    setIcon(ic, shown ? 'eye-off' : 'eye');
  }

  async function testConnection() {
    if (state.testing) return;
    const note = $('configNote');
    const saved = await validateAndSaveConfig();
    if (!saved) {
      setFormNote(note, 'Fix the highlighted fields, then test again.', 'error');
      return;
    }
    if (state.offline) {
      setFormNote(note, "You're offline. Connect to the internet, then test again.", 'error');
      return;
    }
    state.testing = true;
    renderVault();
    setFormNote(note, 'Testing connection…', '');
    let success = false, geminiReady = true;
    try {
      const res = await apiRequest({ action: 'status', token: settings.appToken });
      const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
      const now = nowIso();
      state.conn = { state: 'connected', data: data, at: now, code: null, message: '' };
      settings.lastStatus = { data: data, checkedAt: now };
      try { await dbPut('settings', { key: 'lastStatus', value: settings.lastStatus }); } catch (e) { /* ignore */ }
      geminiReady = !(data.geminiConfigured === false || data.modelConfigured === false);
      success = true;
      if (geminiReady) setFormNote(note, 'Connected. Your Sheet and AI extraction are ready.', 'success');
      else setFormNote(note, 'Connected to your Sheet, but AI extraction is not fully configured yet (see status above).', '');
    } catch (err) {
      const e = normalizeError(err);
      state.conn = { state: 'error', code: e.code, at: nowIso(), message: connectionErrorText(e) };
      setFormNote(note, connectionErrorText(e), 'error');
    } finally {
      state.testing = false;
    }
    if (success) {
      await requeueAuthFailedItems(geminiReady);
      toast('success', geminiReady ? 'Connection OK.' : 'Connected — AI not configured yet.', { duration: 3200 });
      if (!state.offline) triggerDrain(0);
    }
    await refreshData();
    renderAll();
  }

  async function handlePrefsSubmit(ev) {
    if (ev) ev.preventDefault();
    const budgetInput = $('budgetInput'), budgetErr = $('budgetInputError');
    const curInput = $('currencyInput');
    const maskToggle = $('maskUploadToggle');
    const note = $('prefsNote');
    let ok = true, firstBad = null, curBad = false;
    const parsedBudget = parseAmountClient(budgetInput ? budgetInput.value : '');
    if (parsedBudget.blank) {
      showInputError(budgetInput, budgetErr, '');
    } else if (!parsedBudget.valid || !(parsedBudget.value > 0)) {
      showInputError(budgetInput, budgetErr, 'Enter a budget greater than 0, like 30000, or leave it blank to clear it.');
      ok = false; firstBad = firstBad || budgetInput;
    } else {
      showInputError(budgetInput, budgetErr, '');
    }
    const rawCur = String((curInput && curInput.value) || '').trim();
    const cur = normalizeCurrencyClient(rawCur);
    if (rawCur && !/^[A-Z]{3}$/.test(cur)) {
      curBad = true; ok = false; firstBad = firstBad || curInput;
      if (curInput) curInput.setAttribute('aria-invalid', 'true');
    } else if (curInput) {
      curInput.removeAttribute('aria-invalid');
    }
    if (!ok) {
      setFormNote(note, curBad && firstBad === curInput
        ? 'Base currency must be a 3-letter code, like BDT or USD, or leave it blank.'
        : 'Fix the highlighted preferences, then save again.', 'error');
      if (firstBad) { try { firstBad.focus(); } catch (e) { /* ignore */ } }
      return;
    }
    const newBudget = parsedBudget.blank ? 0 : parsedBudget.value;
    const newCur = rawCur ? cur : '';
    try {
      await saveSetting('monthlyBudget', newBudget);
      await saveSetting('baseCurrency', newCur);
      await saveSetting('maskBeforeUpload', !!(maskToggle && maskToggle.checked));
    } catch (e) {
      setFormNote(note, "Couldn't save on this device (storage blocked or full).", 'error');
      return;
    }
    if (budgetInput) { budgetInput.value = newBudget > 0 ? String(newBudget) : ''; delete budgetInput.dataset.dirty; }
    if (curInput) { curInput.value = newCur; delete curInput.dataset.dirty; }
    setFormNote(note, 'Preferences saved.', 'success');
    toast('success', 'Preferences saved.', { duration: 2400 });
    renderAll();
  }

  async function onToggleSettingChange(key, el, message) {
    try {
      await saveSetting(key, !!el.checked);
      toast('success', message, { duration: 2600 });
    } catch (e) {
      el.checked = !el.checked;
      toast('error', ERROR_COPY.STORAGE);
    }
  }

  /* ---------------------------------------------------- install & SW update */
  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) { /* ignore */ }
    return window.navigator.standalone === true;
  }

  function detectPlatform() {
    const ua = navigator.userAgent || '';
    const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
    if (/iPad|iPhone|iPod/.test(ua) || touchMac) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  async function promptInstall() {
    const ev = state.installPrompt;
    if (!ev) return;
    state.installPrompt = null;
    renderInstallGuide();
    try {
      ev.prompt();
      if (ev.userChoice && typeof ev.userChoice.then === 'function') await ev.userChoice;
    } catch (e) { /* ignore */ }
    renderInstallGuide();
  }

  let swUpdateToastShown = false;

  function notifySwUpdate(worker) {
    if (swUpdateToastShown) return;
    swUpdateToastShown = true;
    state.swWaiting = worker;
    toast('info', 'A new version of ReceiptSnap is ready.', {
      actionLabel: 'Refresh', duration: 15000,
      onAction: function () {
        try { worker.postMessage({ type: 'SKIP_WAITING' }); }
        catch (e) { try { window.location.reload(); } catch (e2) { /* ignore */ } }
      }
    });
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      state.swRegistration = reg;
      if (reg.waiting && navigator.serviceWorker.controller) notifySwUpdate(reg.waiting);
      reg.addEventListener('updatefound', function () {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) notifySwUpdate(nw);
        });
      });
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (refreshing) return;
        refreshing = true;
        try { window.location.reload(); } catch (e) { /* ignore */ }
      });
    } catch (e) { /* PWA install just won't be available */ }
  }

  /* ------------------------------------------------------------- app boot */
  function initStaticIcons() {
    setIcon($('homeScanIcon'), 'scan');
    setIcon($('snapCameraIcon'), 'camera');
    setIcon($('snapGalleryIcon'), 'image');
    setIcon($('snapManualIcon'), 'edit');
    setIcon($('snapVoiceIcon'), 'mic');
    setIcon($('testConnectionIcon'), 'refresh');
    setIcon($('exportJsonIcon'), 'download');
    setIcon($('exportCsvIcon'), 'download');
    setIcon($('exportPacketIcon'), 'file');
    setIcon($('editorVoiceIcon'), 'mic');
    setIcon($('editorBackIcon'), 'chevron-left');
    setIcon($('sheetCloseIcon'), 'close');
    setIcon($('toggleTokenIcon'), 'eye');
    for (const el of document.querySelectorAll('.tab-icon[data-icon]')) setIcon(el, el.dataset.icon);
  }

  async function recoverStaleSyncing() {
    let all = [];
    try { all = await dbGetAll('queue'); } catch (e) { return; }
    for (const it of all) {
      if (!it || it.status !== 'syncing') continue;
      if ((Number(it.attempts) || 0) >= 3 && it.lastError && it.lastError.retryable) it.status = 'failed';
      else it.status = 'queued';
      it.nextAttemptAt = null;
      it.updatedAt = nowIso();
      try { await dbPut('queue', it); } catch (e) { /* ignore */ }
    }
  }

  function bindEvents() {
    for (const tab of document.querySelectorAll('.bottom-nav .tab')) {
      tab.addEventListener('click', function () { navigate(tab.dataset.tab); });
    }
    const statusBtn = $('homeStatusBtn');
    if (statusBtn) statusBtn.addEventListener('click', function () { navigate('vault'); });
    const homeScanBtn = $('homeScanBtn');
    if (homeScanBtn) homeScanBtn.addEventListener('click', openSourceSheet);

    const camBtn = $('snapCameraBtn');
    if (camBtn) camBtn.addEventListener('click', function () { triggerFilePicker('cameraInput', 'camera'); });
    const galBtn = $('snapGalleryBtn');
    if (galBtn) galBtn.addEventListener('click', function () { triggerFilePicker('galleryInput', 'gallery'); });
    const manBtn = $('snapManualBtn');
    if (manBtn) manBtn.addEventListener('click', function () { openManualEditor(); });
    const voiceBtn = $('snapVoiceBtn');
    if (voiceBtn) voiceBtn.addEventListener('click', function () { openVoiceSheet({ returnFocus: voiceBtn }); });
    const editorVoiceBtn = $('editorVoiceBtn');
    if (editorVoiceBtn) editorVoiceBtn.addEventListener('click', function () {
      const ed = state.editor;
      if (!ed || !ed.receiptId) return;
      openVoiceSheet({ adjustTargetReceiptId: ed.receiptId, returnFocus: editorVoiceBtn });
    });
    const camInput = $('cameraInput');
    if (camInput) camInput.addEventListener('change', onFilePicked);
    const galInput = $('galleryInput');
    if (galInput) galInput.addEventListener('change', onFilePicked);

    for (const btn of document.querySelectorAll('.segmented-btn')) {
      btn.addEventListener('click', function () {
        const r = btn.dataset.range === 'weekly' ? 'weekly' : 'monthly';
        if (state.analytics.range === r) return;
        state.analytics.range = r;
        state.analytics.selectedKey = null;
        renderAnalytics();
      });
    }

    const editorForm = $('editorForm');
    if (editorForm) editorForm.addEventListener('submit', handleEditorSubmit);
    const editorBack = $('editorBackBtn');
    if (editorBack) editorBack.addEventListener('click', function () { closeEditor(); });
    const editorCancel = $('editorCancelBtn');
    if (editorCancel) editorCancel.addEventListener('click', function () { closeEditor(); });

    const scrim = $('sheetScrim');
    if (scrim) scrim.addEventListener('click', function () { closeSheet(false); });
    const sheetClose = $('sheetCloseBtn');
    if (sheetClose) sheetClose.addEventListener('click', function () { closeSheet(false); });

    const configForm = $('configForm');
    if (configForm) configForm.addEventListener('submit', handleConfigSubmit);
    const prefsForm = $('prefsForm');
    if (prefsForm) prefsForm.addEventListener('submit', handlePrefsSubmit);
    const testBtn = $('testConnectionBtn');
    if (testBtn) testBtn.addEventListener('click', function () { testConnection(); });
    const toggleBtn = $('toggleTokenBtn');
    if (toggleBtn) toggleBtn.addEventListener('click', function () {
      const input = $('appTokenInput');
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
      updateTokenToggleUI();
    });

    const warrantyBtn = $('warrantyVaultBtn');
    if (warrantyBtn) warrantyBtn.addEventListener('click', openWarrantyVault);
    const expJson = $('exportJsonBtn');
    if (expJson) expJson.addEventListener('click', function () { doExport('json'); });
    const expCsv = $('exportCsvBtn');
    if (expCsv) expCsv.addEventListener('click', function () { doExport('csv'); });
    const expPacket = $('exportPacketBtn');
    if (expPacket) expPacket.addEventListener('click', function () { doExportPacket(); });
    const modeEl = $('exportPeriodMode');
    if (modeEl) modeEl.addEventListener('change', function () {
      const monthField = $('exportMonthField');
      if (monthField) monthField.hidden = modeEl.value === 'range';
      const rangeFields = $('exportRangeFields');
      if (rangeFields) rangeFields.hidden = modeEl.value !== 'range';
      setFormNote($('exportNote'), '', '');
    });
    for (const id of ['exportStart', 'exportEnd', 'exportMonth']) {
      const el = $(id);
      if (!el) continue;
      el.addEventListener('input', function () {
        el.dataset.dirty = '1';
        if (id === 'exportMonth') {
          // Keep the custom range seeded from the month until the user edits the range itself.
          const rg = monthDateRange(el.value);
          const s = $('exportStart'), e = $('exportEnd');
          if (rg && s && s.dataset.dirty !== '1') s.value = rg.start;
          if (rg && e && e.dataset.dirty !== '1') e.value = rg.end;
        }
      });
    }
    const catSel = $('exportCategory');
    if (catSel) catSel.addEventListener('change', function () { setFormNote($('exportNote'), '', ''); });
    const imgToggle = $('exportImagesToggle');
    if (imgToggle) imgToggle.addEventListener('change', function () { imgToggle.dataset.touched = '1'; });

    const maskUp = $('maskUploadToggle');
    if (maskUp) maskUp.addEventListener('change', function () {
      onToggleSettingChange('maskBeforeUpload', maskUp, maskUp.checked ? 'Sensitive-area boxes will show before upload.' : 'Upload masking turned off.');
    });
    const maskEx = $('maskExportToggle');
    if (maskEx) maskEx.addEventListener('change', function () {
      onToggleSettingChange('maskOnExport', maskEx, maskEx.checked ? 'Exports will be privacy-masked.' : 'Export masking turned off.');
    });

    const urlInput = $('backendUrlInput');
    if (urlInput) urlInput.addEventListener('input', function () {
      urlInput.dataset.dirty = '1';
      showInputError(urlInput, $('backendUrlError'), '');
    });
    const tokenInput = $('appTokenInput');
    if (tokenInput) tokenInput.addEventListener('input', function () {
      tokenInput.dataset.dirty = '1';
      showInputError(tokenInput, $('appTokenError'), '');
    });
    const budgetInput = $('budgetInput');
    if (budgetInput) budgetInput.addEventListener('input', function () {
      budgetInput.dataset.dirty = '1';
      showInputError(budgetInput, $('budgetInputError'), '');
    });
    const curInput = $('currencyInput');
    if (curInput) curInput.addEventListener('input', function () {
      curInput.dataset.dirty = '1';
      curInput.removeAttribute('aria-invalid');
    });
    const monthInput = $('exportMonth');
    if (monthInput) monthInput.addEventListener('input', function () { monthInput.dataset.dirty = '1'; });

    const installBtn = $('installAppBtn');
    if (installBtn) installBtn.addEventListener('click', promptInstall);

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' || ev.key === 'Esc') {
        if (state.sheet) { ev.preventDefault(); closeSheet(false); }
        else if (state.editor) { ev.preventDefault(); closeEditor(); }
      }
    });

    window.addEventListener('online', function () {
      state.offline = navigator.onLine === false;
      renderAll();
      if (!state.offline) {
        toast('success', 'Back online.', { duration: 2200 });
        if (isConfigured()) triggerDrain(0);
      }
    });
    window.addEventListener('offline', function () {
      state.offline = true;
      renderAll();
      toast('info', "You're offline. Captures are saved on this device and will sync later.", { duration: 3600 });
    });

    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      state.installPrompt = ev;
      renderInstallGuide();
    });
    window.addEventListener('appinstalled', function () {
      state.installPrompt = null;
      renderInstallGuide();
      toast('success', 'ReceiptSnap was installed.', { duration: 3000 });
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      state.offline = navigator.onLine === false;
      refreshData().then(function () {
        renderAll();
        scheduleNextDrainCheck();
      });
    });

    setInterval(function () {
      if (document.hidden || state.editor || state.sheet) return;
      renderAll();
    }, 60000);
  }

  async function boot() {
    state.offline = navigator.onLine === false;
    initStaticIcons();
    await loadSettingsFromDb();
    await refreshData();
    await recoverStaleSyncing();
    await refreshData();
    const monthInput = $('exportMonth');
    if (monthInput && !monthInput.value) monthInput.value = currentMonthKey();
    bindEvents();
    navigate('home', { noFocus: true });
    if (!state.offline && isConfigured()) scheduleNextDrainCheck();
    registerServiceWorker();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
