// FENI HOME SERVICE — live server
// Zero dependency: Node.js built-ins only (http / fs / path / crypto).
// Run:  node server.js        (no npm install, no paid service)
//
// Two storage modes:
//   * local (default) — all data in db.json next to this file.
//   * firebase — if env FHS_FIREBASE_URL is set, reads/writes are proxied
//     to that Firebase Realtime Database REST URL instead.
//     NEVER point tests at the real Firebase URL — test in local mode only.
//
// Three API shapes:
//   * /api/public/config + /api/auth/* + /api/technician/* + /api/admin/*
//     — the video app's exact API (v1.4, WebView, app.js), see
//     server-analysis/APP-PROTOCOL.md. This is what the phone app calls.
//   * /api/...  — the v7 data-model REST API (bookings, customers, ...)
//     used by the /admin panel.
//   * /*.json   — Firebase-compatible REST (GET/PUT/PATCH/POST/DELETE
//                 /bookings.json, /bookings/<id>.json, /.json, ...)
// All user-facing messages are in Bangla. Passwords are SHA-256 hashed;
// plain passwords and hashes are NEVER returned in any response.

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = __dirname;
const PORT = parseInt(process.env.FHS_PORT || process.env.PORT || '3000', 10);
const DB_FILE = process.env.FHS_DB_FILE || path.join(DIR, 'db.json');
const SECRET_FILE = process.env.FHS_SECRET_FILE || path.join(DIR, 'server-secret.txt');
const FIREBASE_URL = (process.env.FHS_FIREBASE_URL || '').replace(/\/+$/, '');
const MODE = FIREBASE_URL ? 'firebase' : 'local';
// Admin password: FHS_ADMIN_PASSWORD (Render dashboard env) overrides the
// default. It is only used when no password hash is stored yet — the first
// admin login seeds the stored hash from it; changing the password later in
// the admin panel wins afterwards. Never commit a real password here.
const DEFAULT_ADMIN_PASSWORD = process.env.FHS_ADMIN_PASSWORD || 'admin123';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sha256(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function clone(o) {
  return o === undefined ? undefined : JSON.parse(JSON.stringify(o));
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function nowISO() {
  return new Date().toISOString();
}

function dateStamp(d) {
  const y = String(d.getFullYear()).slice(2);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + m + day;
}

function pushKey() {
  return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const PHONE_RE = /^01[3-9]\d{8}$/;

// Booking statuses — exactly as in the app (app.js: FHS.STATUS).
const STATUSES = ['নতুন বুকিং', 'মিস্ত্রি নিয়োগ হয়েছে', 'কাজ চলছে', 'কাজ সম্পন্ন', 'বাতিল'];

// Collections from the app's store.js (COLLECTIONS).
const COLLECTIONS = [
  'users', 'customers', 'technicians', 'services', 'bookings',
  'bookingHistory', 'offers', 'materials', 'payments',
  'paymentVerifications', 'commissions', 'refunds', 'complaints',
  'notifications', 'settings', 'auditLogs', 'meta', 'joiners', 'notices', 'areas'
];

// 11 services — exactly as in the app's config.js.
const SERVICES = [
  { id: 'plumbing',   name: 'প্লাম্বিং ও স্যানিটারি',              icon: '🔧', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'pump',       name: 'পানির পাম্প ও পাইপ মেরামত',          icon: '💧', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'electrical', name: 'ইলেকট্রিক্যাল ইনস্টলেশন ও মেরামত',  icon: '⚡', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'wiring',     name: 'বাড়ির ওয়্যারিং',                    icon: '🔌', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 300, needsInspection: true,  active: true },
  { id: 'fiber',      name: 'ফাইবার অপটিক ও ইন্টারনেট ইনস্টলেশন', icon: '🌐', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'thai',       name: 'থাই গ্লাস দরজা-জানালা',              icon: '🪟', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 300, needsInspection: true,  active: true },
  { id: 'steel',      name: 'স্টেইনলেস স্টিল গেট ও গ্রিল',        icon: '🚪', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'ac',         name: 'এয়ার কন্ডিশনার সার্ভিস',            icon: '❄️', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'painting',   name: 'পেইন্টিং',                          icon: '🎨', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'tiles',      name: 'টাইলস ও বাড়ি মেরামত',               icon: '🧱', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true },
  { id: 'other',      name: 'অন্যান্য হোম সার্ভিস',               icon: '🏠', basePrice: 0, priceNote: 'পরিদর্শনের পর নির্ধারণ', inspectionFee: 0,   needsInspection: false, active: true }
];

const COVERAGE = {
  districts: ['ফেনী'],
  upazilas: ['ফেনী সদর', 'ফুলগাজী', 'পরশুরাম', 'ছাগলনাইয়া', 'দাগনভূঞা', 'সোনাগাজী'],
  areas: ['মুনশিরহাট', 'আনন্দপুর', 'আমজাদ হাট']
};

// ---------------------------------------------------------------------------
// Server secret (HMAC key for login tokens). Kept in server-secret.txt,
// never in code, never logged, never sent to any client.
// ---------------------------------------------------------------------------

function getSecret() {
  // Stable secret from env (Render: FHS_SECRET, generateValue) so login
  // tokens survive restarts/redeploys. Falls back to the local file.
  if (process.env.FHS_SECRET && process.env.FHS_SECRET.trim().length >= 32) return process.env.FHS_SECRET.trim();
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch (e) { /* file does not exist yet */ }
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, s + '\n', { mode: 0o600 });
  return s;
}
const SECRET = getSecret();

// ---------------------------------------------------------------------------
// Tokens: base64url(payload).base64url(HMAC-SHA256(payload, SECRET))
// Payload: { role: 'admin'|'tech'|'customer', id, exp }. Valid 24 hours.
// ---------------------------------------------------------------------------

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signToken(payload) {
  const body = b64url(JSON.stringify(payload));
  const sig = b64url(crypto.createHmac('sha256', SECRET).update(body).digest());
  return body + '.' + sig;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expect = b64url(crypto.createHmac('sha256', SECRET).update(parts[0]).digest());
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64').toString('utf8'));
    if (!payload.role || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function authPayload(req) {
  const h = req.headers.authorization || req.headers['x-admin-token'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : h;
  return verifyToken(token);
}

// ---------------------------------------------------------------------------
// Storage — one async interface, two backends (local file / Firebase REST)
// ---------------------------------------------------------------------------

function defaultDb() {
  const services = {};
  SERVICES.forEach(function (s) { services[s.id] = clone(s); });
  return {
    bookings: {}, customers: {}, technicians: {}, users: {},
    services: services,
    settings: {
      commission: { type: 'percent', value: 10 },
      commissionBlockThreshold: 500,
      contact: { phone: '', whatsapp: '' },
      hotline: '',
      paymentMethods: {
        bkash: { enabled: false, number: '' },
        nagad: { enabled: false, number: '' },
        rocket: { enabled: false, number: '' },
        card: { enabled: false },
        banking: { enabled: false }
      },
      features: { onlinePayment: false, negotiation: true, inspectionFee: true, refunds: true },
      notices: [{ text: 'FENI HOME SERVICE-এ স্বাগতম! ফেনী জেলায় সব ধরনের বাড়ির সার্ভিস এখন এক অ্যাপে।', at: '2026-12-16' }],
      entryAd: {
        title: 'স্বাগতম!',
        text: 'FENI HOME SERVICE-এ স্বাগতম! আপনার বাড়ির সব সেবা — প্লাম্বিং, ইলেকট্রিক, এসি সার্ভিস ও আরও অনেক কিছু — এখন এক অ্যাপে। এখনই বুকিং করুন।',
        image: '',
        publishedAt: nowISO()
      },
      adminPasswordHash: sha256(DEFAULT_ADMIN_PASSWORD)
    },
    commissions: {}, complaints: {}, notifications: {}, joiners: {},
    bookingHistory: {}, offers: {}, materials: {}, payments: {}, refunds: {},
    paymentVerifications: {}, auditLogs: {}, meta: { counters: {} }
  };
}

// --- local-file backend ---
let localDb = null;
function loadLocal() {
  if (localDb) return localDb;
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    localDb = isObject(parsed) ? parsed : defaultDb();
  } catch (e) {
    localDb = defaultDb();
    saveLocal();
  }
  return localDb;
}
function saveLocal() {
  fs.writeFileSync(DB_FILE, JSON.stringify(localDb, null, 2), 'utf8');
}

function getNested(obj, key) {
  if (key === null || key === '') return obj;
  const parts = key.split('/');
  let cur = obj;
  for (const p of parts) {
    if (cur === undefined || cur === null) return undefined;
    cur = cur[p];
  }
  return cur;
}
function setNested(obj, key, val) {
  const parts = key.split('/');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isObject(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
}
function deleteNested(obj, key) {
  const parts = key.split('/');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isObject(cur[parts[i]])) return;
    cur = cur[parts[i]];
  }
  delete cur[parts[parts.length - 1]];
}
function splitPath(p) {
  const clean = String(p || '').replace(/^\/+|\/+$/g, '');
  const i = clean.indexOf('/');
  if (i === -1) return { collection: clean, key: null };
  return { collection: clean.slice(0, i), key: clean.slice(i + 1) };
}

// --- Firebase REST backend ---
async function fbFetch(path, method, body) {
  const url = FIREBASE_URL + '/' + String(path).replace(/^\/+/, '') + '.json';
  const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error('সার্ভারের সাথে সংযোগ করা যায়নি।');
  return res.json();
}

// --- unified store ---
const Store = {
  async get(path) {
    if (!path) return undefined;
    if (MODE === 'firebase') {
      const data = await fbFetch(path, 'GET');
      return data === null ? undefined : data;
    }
    const db = loadLocal();
    const p = splitPath(path);
    const node = db[p.collection];
    if (node === undefined) return undefined;
    return clone(p.key === null ? node : getNested(node, p.key));
  },

  async set(path, val) {
    if (MODE === 'firebase') { await fbFetch(path, 'PUT', val); return; }
    const db = loadLocal();
    const p = splitPath(path);
    if (p.key === null) db[p.collection] = clone(val);
    else {
      if (!isObject(db[p.collection])) db[p.collection] = {};
      setNested(db[p.collection], p.key, clone(val));
    }
    saveLocal();
  },

  async update(path, patch) {
    if (!isObject(patch)) throw new Error('আপডেটের তথ্য সঠিক নয়।');
    if (MODE === 'firebase') { await fbFetch(path, 'PATCH', patch); return; }
    const db = loadLocal();
    const p = splitPath(path);
    if (p.key === null) {
      db[p.collection] = Object.assign({}, db[p.collection] || {}, clone(patch));
    } else {
      if (!isObject(db[p.collection])) db[p.collection] = {};
      const cur = getNested(db[p.collection], p.key) || {};
      setNested(db[p.collection], p.key, Object.assign({}, cur, clone(patch)));
    }
    saveLocal();
  },

  async push(path, val) {
    if (MODE === 'firebase') {
      const data = await fbFetch(path, 'POST', val);
      if (!data || !data.name) throw new Error('তথ্য সংরক্ষণ করা যায়নি।');
      return data.name;
    }
    const db = loadLocal();
    const p = splitPath(path);
    const key = pushKey();
    if (!isObject(db[p.collection])) db[p.collection] = {};
    if (p.key === null) db[p.collection][key] = clone(val);
    else {
      let node = getNested(db[p.collection], p.key);
      if (!isObject(node)) { node = {}; setNested(db[p.collection], p.key, node); }
      node[key] = clone(val);
    }
    saveLocal();
    return key;
  },

  async remove(path) {
    if (MODE === 'firebase') { await fbFetch(path, 'DELETE'); return; }
    const db = loadLocal();
    const p = splitPath(path);
    if (p.key === null) delete db[p.collection];
    else if (isObject(db[p.collection])) deleteNested(db[p.collection], p.key);
    saveLocal();
  },

  async list(path) {
    const node = await this.get(path);
    if (!isObject(node)) return [];
    return Object.keys(node).map(function (id) {
      const rec = isObject(node[id]) ? clone(node[id]) : { value: node[id] };
      rec.id = id;
      return rec;
    });
  },

  // Whole DB (local only — used by the status page and GET /.json).
  async whole() {
    if (MODE === 'firebase') {
      const data = await fbFetch('', 'GET');
      return isObject(data) ? data : {};
    }
    return clone(loadLocal());
  }
};

// ---------------------------------------------------------------------------
// Sanitising — password hashes NEVER leave the server.
// ---------------------------------------------------------------------------

function publicTech(t) {
  if (!isObject(t)) return t;
  const c = clone(t);
  delete c.passwordHash;
  return c;
}
function publicCustomer(c) {
  if (!isObject(c)) return c;
  const x = clone(c);
  delete x.passwordHash;
  return x;
}
function publicSettings(s) {
  if (!isObject(s)) return s;
  const x = clone(s);
  delete x.adminPasswordHash;
  return x;
}
// Strip hashes from any node read through the Firebase-compatible layer.
function stripHashesDeep(v) {
  if (Array.isArray(v)) return v.map(stripHashesDeep);
  if (isObject(v)) {
    const out = {};
    Object.keys(v).forEach(function (k) {
      if (k === 'passwordHash' || k === 'adminPasswordHash') return;
      out[k] = stripHashesDeep(v[k]);
    });
    return out;
  }
  return v;
}
function sanitizeFirebaseNode(node, firstSegment) {
  if (node === undefined || node === null) return node;
  if (!firstSegment) return stripHashesDeep(node); // GET /.json — whole DB
  if (firstSegment === 'settings' && isObject(node)) {
    const x = clone(node);
    delete x.adminPasswordHash;
    return x;
  }
  if (firstSegment === 'technicians' && isObject(node)) {
    const out = {};
    Object.keys(node).forEach(function (k) { out[k] = publicTech(node[k]); });
    return out;
  }
  if (firstSegment === 'customers' && isObject(node)) {
    const out = {};
    Object.keys(node).forEach(function (k) { out[k] = publicCustomer(node[k]); });
    return out;
  }
  return clone(node);
}
// Drop adminPasswordHash from anything written to settings via Firebase layer.
function stripAdminHashDeep(v) {
  if (Array.isArray(v)) return v.map(stripAdminHashDeep);
  if (isObject(v)) {
    const out = {};
    Object.keys(v).forEach(function (k) {
      if (k === 'adminPasswordHash') return;
      out[k] = stripAdminHashDeep(v[k]);
    });
    return out;
  }
  return v;
}

// ---------------------------------------------------------------------------
// Business logic (mirrors the app's store.js)
// ---------------------------------------------------------------------------

async function nextBookingId() {
  const stamp = dateStamp(new Date());
  const key = 'meta/counters/FHS-' + stamp;
  const n = await Store.get(key);
  const next = (typeof n === 'number' ? n : 0) + 1;
  await Store.set(key, next);
  return 'FHS-' + stamp + '-' + String(next).padStart(4, '0');
}

async function canBook(phone) {
  if (!PHONE_RE.test(String(phone || ''))) return { ok: false, reason: 'ফোন নম্বরটি সঠিক নয়।' };
  const oneHourAgo = Date.now() - 60 * 60 * 1000;
  const bookings = await Store.list('bookings');
  const recent = bookings.filter(function (b) {
    if (b.phone !== phone || !b.createdAt) return false;
    const t = Date.parse(b.createdAt);
    return !isNaN(t) && t >= oneHourAgo;
  });
  if (recent.length >= 3) {
    return { ok: false, reason: 'এক ঘণ্টায় সর্বোচ্চ ৩টি বুকিং করা যায়। কিছুক্ষণ পরে আবার চেষ্টা করুন।' };
  }
  return { ok: true };
}

async function notify(target, title, body, kind) {
  try {
    await Store.push('notifications', {
      target: { role: target.role, ref: target.ref || 'all' },
      title: title, body: body || '', kind: kind || 'info', read: false, at: nowISO()
    });
  } catch (e) { /* notification failure must never undo the main action */ }
}

async function recordJoiner(data) {
  await Store.push('joiners', {
    name: String(data.name), phone: String(data.phone), role: data.role, at: nowISO()
  });
}

async function getAdminHash() {
  const stored = await Store.get('settings/adminPasswordHash');
  if (stored) return stored;
  const h = sha256(DEFAULT_ADMIN_PASSWORD);
  await Store.set('settings/adminPasswordHash', h);
  return h;
}

async function getSettingsPublic() {
  const stored = await Store.get('settings');
  const base = {
    commission: { type: 'percent', value: 10 },
    commissionBlockThreshold: 500,
    contact: { phone: '', whatsapp: '' },
    hotline: '',
    paymentMethods: {
      bkash: { enabled: false, number: '' },
      nagad: { enabled: false, number: '' },
      rocket: { enabled: false, number: '' },
      card: { enabled: false },
      banking: { enabled: false }
    },
    features: { onlinePayment: false, negotiation: true, inspectionFee: true, refunds: true },
    notices: [{ text: 'FENI HOME SERVICE-এ স্বাগতম! ফেনী জেলায় সব ধরনের বাড়ির সার্ভিস এখন এক অ্যাপে।', at: '2026-12-16' }],
    entryAd: { title: 'স্বাগতম!', text: '', image: '', publishedAt: null },
    coverage: clone(COVERAGE)
  };
  if (!isObject(stored)) return base;
  const merged = clone(base);
  Object.keys(stored).forEach(function (k) {
    if (k === 'adminPasswordHash') return;
    if (isObject(stored[k]) && isObject(merged[k])) merged[k] = Object.assign({}, merged[k], stored[k]);
    else merged[k] = clone(stored[k]);
  });
  return merged;
}

// ---------------------------------------------------------------------------
// Video-app protocol helpers (see server-analysis/APP-PROTOCOL.md).
// The video app (v1.4, WebView) speaks snake_case and expects the shapes
// below; the v7-model API above stays untouched for the admin panel.
// ---------------------------------------------------------------------------

async function serviceById(id) {
  if (!id) return null;
  const s = await Store.get('services/' + id);
  if (s) return Object.assign({ id: id }, s);
  const d = SERVICES.find(function (x) { return x.id === id; });
  return d ? clone(d) : null;
}

// Service in the app's shape.
function appServiceShape(s) {
  if (!isObject(s)) return s;
  return {
    id: s.id, name: s.name, icon: s.icon || '🛠️',
    price: Number(s.basePrice !== undefined ? s.basePrice : s.price) || 0,
    inspection_required: (s.needsInspection || s.inspection_required) ? 1 : 0,
    inspection_fee: Number(s.inspectionFee !== undefined ? s.inspectionFee : s.inspection_fee) || 0,
    description: s.priceNote || s.description || '',
    active: s.active !== false
  };
}

// Coverage areas, seeded from COVERAGE on first use (upazilas + areas).
// If the database cannot be read/written (e.g. Firebase rules), fall back to
// the built-in list so the public config never fails because of areas.
function builtinAreas() {
  return COVERAGE.upazilas.map(function (n, i) { return { id: 'upazila-' + i, name: n, kind: 'upazila', active: true }; })
    .concat(COVERAGE.areas.map(function (n, i) { return { id: 'area-' + i, name: n, kind: 'area', active: true }; }));
}
async function getAreas() {
  try {
    let list = await Store.list('areas');
    if (!list.length) {
      const seed = builtinAreas().map(function (a) { return { name: a.name, kind: a.kind, active: true }; });
      for (const a of seed) await Store.push('areas', a);
      list = await Store.list('areas');
    }
    if (list.length) return list;
  } catch (e) { /* fall through to the built-in list */ }
  return builtinAreas();
}

// Totals for a booking: only customer-approved materials count.
function computeTotals(b, materials) {
  const approved = (materials || []).filter(function (m) { return m.customer_approved || m.customerApproved; });
  const materialTotal = approved.reduce(function (s, m) { return s + (Number(m.total) || 0); }, 0);
  const labor = Number(b.agreedPrice || b.laborPrice) || 0;
  const inspFee = b.inspectionWaived ? 0 : (Number(b.inspectionFee) || 0);
  return { materialTotal: materialTotal, labor: labor, totalPayable: labor + materialTotal + inspFee };
}

// Booking in the exact shape the video app renders (snake_case).
async function appBooking(b) {
  if (!isObject(b)) return b;
  const s = await serviceById(b.serviceId);
  const tech = b.technicianId ? await Store.get('technicians/' + b.technicianId) : null;
  const allOffers = await Store.list('offers');
  const offers = allOffers.filter(function (o) { return o.bookingId === b.id; }).map(function (o) {
    return { id: o.id, actor_type: o.actorType, amount: o.amount, status: o.status };
  });
  const allMaterials = await Store.list('materials');
  const materials = allMaterials.filter(function (m) { return m.bookingId === b.id; }).map(function (m) {
    return {
      id: m.id, name: m.name, quantity: m.quantity, unit_price: m.unitPrice, total: m.total,
      customer_approved: !!(m.customerApproved || m.customer_approved),
      supplier: m.supplier || '', supplied_by: m.suppliedBy || m.supplied_by || ''
    };
  });
  const allPayments = await Store.list('payments');
  const payments = allPayments.filter(function (p) { return p.bookingId === b.id; }).map(function (p) {
    return { id: p.id, reference: p.reference, amount: p.amount, status: p.status, method: p.method };
  });
  const totals = computeTotals(b, materials);
  return {
    id: b.id, service_name: b.serviceName || (s && s.name) || '', status: b.status,
    customer_name: b.customerName || b.name || '', phone: b.phone,
    address: b.address || '', area: b.area || '', upazila: b.upazila || '', district: b.district || '',
    description: b.description || '', visit_date: b.visitDate || b.date || '',
    technician: tech ? {
      name: tech.name, phone: tech.phone,
      skills: Array.isArray(tech.skills) ? tech.skills.join(', ') : (tech.skills || ''),
      experience: tech.experience || ''
    } : null,
    final_labor_price: totals.labor || null,
    material_total: totals.materialTotal,
    inspection_fee: Number(b.inspectionFee) || 0,
    inspection_waived: !!b.inspectionWaived,
    total_payable: totals.totalPayable,
    offers: offers, materials: materials, payments: payments,
    history: (Array.isArray(b.history) ? b.history : []).map(function (h) {
      return { status: h.status, note: h.note || '', created_at: h.at || h.created_at || '' };
    })
  };
}

// Commission: labour only, once per booking, when marked 'কাজ সম্পন্ন'.
async function createCommissionIfDue(booking) {
  if (!booking || booking.status !== 'কাজ সম্পন্ন' || !booking.technicianId) return null;
  const labor = Number(booking.agreedPrice || booking.laborPrice) || 0;
  if (labor <= 0) return null;
  const all = await Store.list('commissions');
  if (all.some(function (c) { return c.bookingId === booking.id; })) return null;
  const settings = await getSettingsPublic();
  const cfg = settings.commission || { type: 'percent', value: 10 };
  const rate = Number(cfg.value) || 0;
  const amount = cfg.type === 'percent' ? (labor * rate / 100) : rate;
  const rec = {
    bookingId: booking.id, techId: booking.technicianId, laborAmount: labor,
    rate: rate, type: cfg.type || 'percent', amount: Math.round(amount),
    paidAmount: 0, status: 'due', createdAt: nowISO()
  };
  const id = await Store.push('commissions', rec);
  rec.id = id;
  return rec;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, obj) {
  // The video app reads data.message on errors (app.js: api()), while the
  // admin panel reads data.error — send both so neither breaks.
  if (obj && typeof obj === 'object' && !Array.isArray(obj) && obj.error && !obj.message) obj.message = obj.error;
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(html);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      // Bookings can carry up to 3 photos (1.5 MB each, base64) — allow 10 MB.
      if (size > 10 * 1024 * 1024) { reject(new Error('তথ্য অনেক বড়।')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(new Error('তথ্যের ফরম্যাট সঠিক নয়।')); }
    });
    req.on('error', reject);
  });
}

function needAdmin(req, res) {
  const p = authPayload(req);
  if (!p || p.role !== 'admin') {
    sendJson(res, 401, { ok: false, error: 'অ্যাডমিন লগইন করুন। এই কাজটি শুধু অ্যাডমিন করতে পারেন।' });
    return null;
  }
  return p;
}

function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// /api handlers
// ---------------------------------------------------------------------------

async function handleApi(req, res, seg, query) {
  const method = req.method;

  // -- public config (video app) ---------------------------------------------
  // This is the app's connection check: GET /api/public/config on launch.
  if (seg[0] === 'public' && seg[1] === 'config' && method === 'GET') {
    const settings = await getSettingsPublic();
    const services = await Store.list('services');
    const svcList = services.length ? services : SERVICES.map(function (s) { const c = clone(s); c.id = s.id; return c; });
    const areas = await getAreas();
    const methods = [];
    const pm = settings.paymentMethods || {};
    if (pm.bkash && pm.bkash.enabled) methods.push('বিকাশ');
    if (pm.nagad && pm.nagad.enabled) methods.push('নগদ');
    if (pm.rocket && pm.rocket.enabled) methods.push('রকেট');
    if (pm.card && pm.card.enabled) methods.push('কার্ড');
    if (pm.banking && pm.banking.enabled) methods.push('ইন্টারনেট ব্যাংকিং');
    return sendJson(res, 200, {
      services: svcList.filter(function (s) { return s.active !== false; }).map(appServiceShape),
      areas: areas.filter(function (a) { return a.active !== false; }).map(function (a) { return { id: a.id, name: a.name }; }),
      settings: {
        notice: ((settings.notices || [])[0] || {}).text || '',
        banner_text: settings.bannerText || 'বাসার কাজের জন্য বিশ্বস্ত মিস্ত্রি এখন আপনার এলাকায়',
        contact_phone: (settings.contact && settings.contact.phone) || settings.hotline || ''
      },
      payment: {
        online_configured: !!(settings.features && settings.features.onlinePayment),
        methods: methods
      }
    });
  }

  // -- status page data ------------------------------------------------------
  if (seg[0] === 'health' && method === 'GET') {
    const db = MODE === 'firebase' ? null : loadLocal();
    const counts = db ? {
      bookings: Object.keys(db.bookings || {}).length,
      customers: Object.keys(db.customers || {}).length,
      technicians: Object.keys(db.technicians || {}).length,
      complaints: Object.keys(db.complaints || {}).length
    } : null;
    return sendJson(res, 200, { ok: true, app: 'FENI HOME SERVICE', mode: MODE, time: nowISO(), counts: counts });
  }

  // -- services (public) -----------------------------------------------------
  if (seg[0] === 'services' && method === 'GET') {
    const list = await Store.list('services');
    const services = list.length ? list : SERVICES.map(function (s) { const c = clone(s); c.id = s.id; return c; });
    return sendJson(res, 200, { ok: true, services: services });
  }

  // -- settings: public read, admin-only write -------------------------------
  if (seg[0] === 'settings') {
    if (method === 'GET') {
      return sendJson(res, 200, { ok: true, settings: await getSettingsPublic() });
    }
    if (method === 'PUT') {
      if (!needAdmin(req, res)) return;
      const patch = await readBody(req);
      if (!isObject(patch)) return sendJson(res, 400, { ok: false, error: 'সেটিংসের তথ্য সঠিক নয়।' });
      if (patch.commission && patch.commission.value !== undefined) {
        const v = patch.commission.value;
        if (typeof v !== 'number' || v < 0) return sendJson(res, 400, { ok: false, error: 'কমিশনের পরিমাণ সঠিক নয়।' });
      }
      if (patch.hotline !== undefined && typeof patch.hotline !== 'string') {
        return sendJson(res, 400, { ok: false, error: 'হটলাইন নম্বর সঠিক নয়।' });
      }
      if (patch.entryAd) {
        if (patch.entryAd.title !== undefined && !String(patch.entryAd.title).trim()) {
          return sendJson(res, 400, { ok: false, error: 'বিজ্ঞাপনের শিরোনাম লিখুন।' });
        }
        if (patch.entryAd.text !== undefined && !String(patch.entryAd.text).trim()) {
          return sendJson(res, 400, { ok: false, error: 'বিজ্ঞাপনের লেখা লিখুন।' });
        }
        patch.entryAd = Object.assign({}, patch.entryAd, { publishedAt: nowISO() });
      }
      const stored = (await Store.get('settings')) || {};
      delete patch.adminPasswordHash;
      const merged = clone(stored);
      Object.keys(patch).forEach(function (k) {
        if (isObject(patch[k]) && isObject(merged[k])) merged[k] = Object.assign({}, merged[k], patch[k]);
        else merged[k] = clone(patch[k]);
      });
      await Store.set('settings', merged);
      try { await Store.push('auditLogs', { actor: 'admin', action: 'settings_updated', details: 'সেটিংস পরিবর্তন করা হয়েছে।', at: nowISO() }); } catch (e) {}
      return sendJson(res, 200, { ok: true, settings: publicSettings(merged) });
    }
  }

  // -- bookings --------------------------------------------------------------
  if (seg[0] === 'bookings') {
    // List all — admin only.
    if (seg.length === 1 && method === 'GET') {
      if (!needAdmin(req, res)) return;
      const all = await Store.list('bookings');
      all.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      return sendJson(res, 200, { ok: true, bookings: all });
    }
    // Create — anyone (customer / guest).
    if (seg.length === 1 && method === 'POST') {
      const data = await readBody(req);
      const phone = String(data.phone || '').trim();
      const name = String(data.customerName || data.name || '').trim();
      // The video app sends snake_case: service_id, visit_date, payment_preference, inspection_consent.
      const serviceId = String(data.serviceId || data.service_id || data.service || '').trim();
      if (!name) return sendJson(res, 400, { ok: false, error: 'আপনার নাম দিন।' });
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (!serviceId) return sendJson(res, 400, { ok: false, error: 'সার্ভিস বেছে নিন।' });
      if (!data.address || !String(data.address).trim()) return sendJson(res, 400, { ok: false, error: 'ঠিকানা দিন।' });
      if (data.amount !== undefined && data.amount !== null && (typeof data.amount !== 'number' || data.amount < 0)) {
        return sendJson(res, 400, { ok: false, error: 'টাকার পরিমাণ সঠিক নয়।' });
      }
      const check = await canBook(phone);
      if (!check.ok) return sendJson(res, 429, { ok: false, error: check.reason });
      const svc = await serviceById(serviceId);
      const serviceName = String(data.serviceName || (svc && svc.name) || '');
      const inspectionFee = (typeof data.inspectionFee === 'number')
        ? data.inspectionFee
        : (svc && (svc.needsInspection || svc.inspection_required)
          ? (Number(svc.inspectionFee !== undefined ? svc.inspectionFee : svc.inspection_fee) || 0) : 0);
      const id = await nextBookingId();
      const at = nowISO();
      const booking = {
        id: id, customerName: name, name: name, phone: phone,
        serviceId: serviceId, serviceName: serviceName,
        address: String(data.address).trim(),
        district: data.district || '', upazila: data.upazila || '',
        union: data.union || data.area || '', area: data.area || data.union || '',
        description: data.description || data.note || '', note: data.note || data.description || '',
        photos: Array.isArray(data.photos) ? data.photos : [],
        visitDate: data.visitDate || data.visit_date || data.date || '', date: data.date || data.visitDate || data.visit_date || '',
        timeSlot: data.timeSlot || '', paymentChoice: data.paymentChoice || data.payment_preference || 'cash',
        amount: (typeof data.amount === 'number' ? data.amount : 0),
        inspectionFee: inspectionFee,
        inspectionConsent: !!(data.inspectionConsent || data.inspection_consent), inspectionDone: false, inspectionWaived: false,
        status: 'নতুন বুকিং', technicianId: '', technicianName: '',
        laborPrice: null, agreedPrice: null, materialTotal: 0, totalPayable: null,
        createdAt: at, updatedAt: at,
        history: [{ status: 'নতুন বুকিং', at: at, by: 'গ্রাহক', note: '' }]
      };
      await Store.set('bookings/' + id, booking);
      // Upsert the customer record, keyed by phone (same as the app).
      const existing = await Store.get('customers/' + phone);
      const rec = existing || { id: phone, phone: phone, bookingCount: 0 };
      rec.name = name; rec.address = booking.address;
      if (booking.upazila) rec.upazila = booking.upazila;
      if (booking.area) rec.area = booking.area;
      rec.lastBookingAt = booking.createdAt; rec.lastBookingId = booking.id;
      rec.bookingCount = (rec.bookingCount || 0) + 1;
      await Store.set('customers/' + phone, rec);
      await notify({ role: 'admin', ref: 'all' }, 'নতুন বুকিং',
        'নতুন বুকিং এসেছে: ' + id + ' — ' + (booking.serviceName || serviceId), 'booking');
      return sendJson(res, 201, { ok: true, booking: await appBooking(booking), message: 'বুকিং সম্পন্ন হয়েছে! বুকিং আইডি: ' + id });
    }
    // Track a booking by id + phone — the video app's track screen.
    if (seg.length === 2 && seg[1] === 'track' && method === 'GET') {
      const id = String(query.get('id') || '').trim();
      const phone = String(query.get('phone') || '').trim();
      const b = id ? await Store.get('bookings/' + id) : null;
      if (!b || b.phone !== phone) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      return sendJson(res, 200, { booking: await appBooking(b) });
    }
    // Single booking.
    if (seg.length === 2 && method === 'GET') {
      const b = await Store.get('bookings/' + seg[1]);
      if (!b) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const phoneQ = query.get('phone');
      if (phoneQ && b.phone !== String(phoneQ).trim()) {
        return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      }
      return sendJson(res, 200, { ok: true, booking: b });
    }
    // Admin: change status (and/or assign technician, set prices).
    if (seg.length === 3 && seg[2] === 'status' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const status = body.status;
      if (STATUSES.indexOf(status) === -1) return sendJson(res, 400, { ok: false, error: 'স্ট্যাটাসটি সঠিক নয়।' });
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const patch = { status: status, updatedAt: nowISO() };
      if (body.technicianId !== undefined) {
        const tech = await Store.get('technicians/' + body.technicianId);
        if (!tech) return sendJson(res, 400, { ok: false, error: 'মিস্ত্রি পাওয়া যায়নি।' });
        if (tech.status !== 'approved' || tech.createdBy !== 'admin') {
          return sendJson(res, 400, { ok: false, error: 'এই মিস্ত্রিকে নিয়োগ দেওয়া যাবে না — অ্যাকাউন্টটি সক্রিয় নয়।' });
        }
        patch.technicianId = tech.id; patch.technicianName = tech.name;
      }
      if (body.laborPrice !== undefined) patch.laborPrice = body.laborPrice;
      if (body.agreedPrice !== undefined) patch.agreedPrice = body.agreedPrice;
      if (status === 'মিস্ত্রি নিয়োগ হয়েছে' && !patch.technicianId && !booking.technicianId) {
        return sendJson(res, 400, { ok: false, error: 'মিস্ত্রি বাছুন।' });
      }
      const updated = Object.assign({}, booking, patch);
      await Store.set('bookings/' + seg[1], updated);
      const entry = { status: status, at: nowISO(), by: 'অ্যাডমিন', note: body.note || '' };
      updated.history = Array.isArray(updated.history) ? updated.history : [];
      updated.history.push(entry);
      await Store.set('bookings/' + seg[1], updated);
      await Store.push('bookingHistory', { bookingId: seg[1], status: status, note: body.note || '', by: 'অ্যাডমিন', at: entry.at });
      // Commission: only when admin marks 'কাজ সম্পন্ন', labour only, once.
      await createCommissionIfDue(updated);
      await notify({ role: 'customer', ref: updated.phone }, 'বুকিং আপডেট',
        'আপনার বুকিং ' + seg[1] + ' এর অবস্থা এখন: ' + status, 'booking');
      if (updated.technicianId) {
        await notify({ role: 'tech', ref: updated.technicianId }, 'বুকিং আপডেট',
          'বুকিং ' + seg[1] + ' এর অবস্থা এখন: ' + status, 'booking');
      }
      return sendJson(res, 200, { ok: true, booking: updated });
    }
    // Admin: general booking update (assign tech / set prices without status change).
    if (seg.length === 2 && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const patch = { updatedAt: nowISO() };
      if (body.technicianId !== undefined) {
        const tech = await Store.get('technicians/' + body.technicianId);
        if (!tech) return sendJson(res, 400, { ok: false, error: 'মিস্ত্রি পাওয়া যায়নি।' });
        if (tech.status !== 'approved' || tech.createdBy !== 'admin') {
          return sendJson(res, 400, { ok: false, error: 'এই মিস্ত্রিকে নিয়োগ দেওয়া যাবে না — অ্যাকাউন্টটি সক্রিয় নয়।' });
        }
        patch.technicianId = tech.id; patch.technicianName = tech.name;
      }
      ['laborPrice', 'agreedPrice', 'materialTotal', 'totalPayable'].forEach(function (k) {
        if (body[k] !== undefined) patch[k] = body[k];
      });
      const updated = Object.assign({}, booking, patch);
      await Store.set('bookings/' + seg[1], updated);
      return sendJson(res, 200, { ok: true, booking: updated });
    }

    // Offer / counter-offer on a booking (video app).
    if (seg.length === 3 && seg[2] === 'offers' && method === 'POST') {
      const data = await readBody(req);
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const amount = Number(data.amount);
      if (!amount || amount <= 0) return sendJson(res, 400, { ok: false, error: 'দরের টাকা সঠিক নয়।' });
      const auth = authPayload(req);
      let actorType = null;
      if (auth && auth.role === 'tech') {
        if (booking.technicianId !== auth.id) return sendJson(res, 403, { ok: false, error: 'এই বুকিং আপনার নয়।' });
        actorType = 'technician';
      } else if (data.phone && String(data.phone).trim() === booking.phone) {
        actorType = 'customer';
      } else {
        return sendJson(res, 401, { ok: false, error: 'দর পাঠাতে লগইন বা মোবাইল নম্বর লাগবে।' });
      }
      const offer = {
        bookingId: booking.id, actorType: actorType, amount: amount,
        status: 'pending', createdAt: nowISO()
      };
      const id = await Store.push('offers', offer);
      offer.id = id;
      const other = actorType === 'customer'
        ? { role: 'tech', ref: booking.technicianId || 'all' }
        : { role: 'customer', ref: booking.phone };
      await notify(other, 'নতুন দর প্রস্তাব', 'বুকিং ' + booking.id + ' — নতুন দর: ' + amount + ' টাকা।', 'offer');
      return sendJson(res, 201, { ok: true, message: 'দর পাঠানো হয়েছে।', offer: { id: offer.id, actor_type: actorType, amount: amount, status: 'pending' } });
    }

    // Accept an offer (the other party's pending offer only).
    if (seg.length === 5 && seg[2] === 'offers' && seg[4] === 'respond' && method === 'POST') {
      const data = await readBody(req);
      if (data.action !== 'accept') return sendJson(res, 400, { ok: false, error: 'শুধু গ্রহণ করা যায়।' });
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const offer = await Store.get('offers/' + seg[3]);
      if (!offer || offer.bookingId !== booking.id) return sendJson(res, 404, { ok: false, error: 'দর খুঁজে পাওয়া যায়নি।' });
      const auth = authPayload(req);
      let actor = null;
      if (auth && auth.role === 'tech') {
        if (booking.technicianId !== auth.id) return sendJson(res, 403, { ok: false, error: 'এই বুকিং আপনার নয়।' });
        actor = 'technician';
      } else if (data.phone && String(data.phone).trim() === booking.phone) {
        actor = 'customer';
      } else {
        return sendJson(res, 401, { ok: false, error: 'দর গ্রহণ করতে লগইন বা মোবাইল নম্বর লাগবে।' });
      }
      if (offer.status !== 'pending') return sendJson(res, 400, { ok: false, error: 'এই দর আর অপেক্ষমাণ নেই।' });
      if (offer.actorType === actor) return sendJson(res, 400, { ok: false, error: 'নিজের দর নিজে গ্রহণ করা যায় না।' });
      offer.status = 'accepted';
      await Store.set('offers/' + seg[3], offer);
      const others = await Store.list('offers');
      for (const o of others) {
        if (o.bookingId === booking.id && o.id !== seg[3] && o.status === 'pending') {
          o.status = 'rejected';
          await Store.set('offers/' + o.id, o);
        }
      }
      const updated = Object.assign({}, booking, { agreedPrice: offer.amount, updatedAt: nowISO() });
      updated.history = Array.isArray(updated.history) ? updated.history : [];
      updated.history.push({ status: booking.status, at: nowISO(), by: actor === 'customer' ? 'গ্রাহক' : 'মিস্ত্রি', note: 'দর গৃহীত: ' + offer.amount + ' টাকা' });
      await Store.set('bookings/' + seg[1], updated);
      return sendJson(res, 200, { ok: true, message: 'দর গৃহীত হয়েছে — শ্রমমূল্য ' + offer.amount + ' টাকা।', booking: await appBooking(updated) });
    }

    // Customer confirms they paid cash to the technician.
    if (seg.length === 3 && seg[2] === 'cash-confirm' && method === 'POST') {
      const data = await readBody(req);
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      if (!data.phone || String(data.phone).trim() !== booking.phone) {
        return sendJson(res, 401, { ok: false, error: 'মোবাইল নম্বর মেলেনি।' });
      }
      const existing = (await Store.list('payments')).find(function (p) {
        return p.bookingId === booking.id && p.method === 'cash' && (p.status === 'awaiting_verification' || p.status === 'success');
      });
      if (existing) return sendJson(res, 200, { ok: true, message: 'নগদ পেমেন্টের তথ্য আগেই জমা হয়েছে — অ্যাডমিন যাচাই করবেন।' });
      const view = await appBooking(booking);
      const rec = {
        reference: 'CASH-' + booking.id, bookingId: booking.id, amount: view.total_payable,
        method: 'cash', status: 'awaiting_verification', purpose: 'booking',
        provider_txn_id: '', createdAt: nowISO()
      };
      const id = await Store.push('payments', rec);
      rec.id = id;
      await notify({ role: 'admin', ref: 'all' }, 'নগদ পেমেন্টের নিশ্চিতকরণ',
        'বুকিং ' + booking.id + ' — গ্রাহক নগদ ' + view.total_payable + ' টাকা দেওয়ার কথা জানিয়েছেন।', 'payment');
      return sendJson(res, 201, { ok: true, message: 'নগদ পেমেন্টের তথ্য জমা হয়েছে — অ্যাডমিন যাচাই করবেন।', payment: { id: rec.id, reference: rec.reference, amount: rec.amount, status: rec.status } });
    }

    // Complaint on a booking (video app).
    if (seg.length === 3 && seg[2] === 'complaints' && method === 'POST') {
      const data = await readBody(req);
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const phone = String(data.phone || '').trim();
      const text = String(data.message || data.text || '').trim();
      if (phone !== booking.phone) return sendJson(res, 401, { ok: false, error: 'মোবাইল নম্বর মেলেনি।' });
      if (!text) return sendJson(res, 400, { ok: false, error: 'অভিযোগের কথা লিখুন।' });
      const rec = {
        bookingId: booking.id, phone: phone, name: booking.customerName || '',
        type: String(data.type || ''), message: text, text: text,
        status: 'নতুন', createdAt: nowISO()
      };
      const id = await Store.push('complaints', rec);
      rec.id = id;
      await notify({ role: 'admin', ref: 'all' }, 'নতুন অভিযোগ', 'বুকিং ' + booking.id + ' — নতুন অভিযোগ এসেছে।', 'complaint');
      return sendJson(res, 201, { ok: true, message: 'অভিযোগ পাঠানো হয়েছে।', complaint: rec });
    }

    // Refund request on a booking (video app).
    if (seg.length === 3 && seg[2] === 'refunds' && method === 'POST') {
      const data = await readBody(req);
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const phone = String(data.phone || '').trim();
      const amount = Number(data.amount);
      const reason = String(data.reason || '').trim();
      if (phone !== booking.phone) return sendJson(res, 401, { ok: false, error: 'মোবাইল নম্বর মেলেনি।' });
      if (!amount || amount <= 0) return sendJson(res, 400, { ok: false, error: 'ফেরতের টাকা সঠিক নয়।' });
      if (!reason) return sendJson(res, 400, { ok: false, error: 'ফেরতের কারণ লিখুন।' });
      const rec = {
        bookingId: booking.id, phone: phone, amount: amount, reason: reason,
        status: 'pending', createdAt: nowISO()
      };
      const id = await Store.push('refunds', rec);
      rec.id = id;
      await notify({ role: 'admin', ref: 'all' }, 'টাকা ফেরতের আবেদন',
        'বুকিং ' + booking.id + ' — ' + amount + ' টাকা ফেরতের আবেদন এসেছে।', 'refund');
      return sendJson(res, 201, { ok: true, message: 'টাকা ফেরতের আবেদন পাঠানো হয়েছে।', refund: rec });
    }

    // Technician adds a material (counts only after customer approval).
    if (seg.length === 3 && seg[2] === 'materials' && method === 'POST') {
      const auth = authPayload(req);
      if (!auth || auth.role !== 'tech') return sendJson(res, 401, { ok: false, error: 'মিস্ত্রি লগইন করুন।' });
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      if (booking.technicianId !== auth.id) return sendJson(res, 403, { ok: false, error: 'এই বুকিং আপনার নয়।' });
      const data = await readBody(req);
      const name = String(data.name || '').trim();
      const quantity = Number(data.quantity);
      const unitPrice = Number(data.unit_price !== undefined ? data.unit_price : data.unitPrice);
      if (!name) return sendJson(res, 400, { ok: false, error: 'মালামালের নাম দিন।' });
      if (!quantity || quantity <= 0) return sendJson(res, 400, { ok: false, error: 'পরিমাণ সঠিক নয়।' });
      if (unitPrice === undefined || isNaN(unitPrice) || unitPrice < 0) return sendJson(res, 400, { ok: false, error: 'একক দাম সঠিক নয়।' });
      const rec = {
        bookingId: booking.id, name: name, quantity: quantity, unitPrice: unitPrice,
        total: quantity * unitPrice, supplier: String(data.supplier || ''),
        suppliedBy: String(data.supplied_by || data.suppliedBy || 'মিস্ত্রি'),
        customerApproved: false, createdAt: nowISO()
      };
      const id = await Store.push('materials', rec);
      rec.id = id;
      return sendJson(res, 201, { ok: true, message: 'মালামাল যোগ করা হয়েছে — গ্রাহক অনুমোদন দিলে হিসাবে আসবে।', material: {
        id: rec.id, name: rec.name, quantity: rec.quantity, unit_price: rec.unitPrice,
        total: rec.total, customer_approved: false
      } });
    }

    // Customer approves a material cost.
    if (seg.length === 5 && seg[2] === 'materials' && seg[4] === 'approve' && method === 'POST') {
      const data = await readBody(req);
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      if (!data.phone || String(data.phone).trim() !== booking.phone) {
        return sendJson(res, 401, { ok: false, error: 'মোবাইল নম্বর মেলেনি।' });
      }
      const mat = await Store.get('materials/' + seg[3]);
      if (!mat || mat.bookingId !== booking.id) return sendJson(res, 404, { ok: false, error: 'মালামাল খুঁজে পাওয়া যায়নি।' });
      mat.customerApproved = true;
      await Store.set('materials/' + seg[3], mat);
      return sendJson(res, 200, { ok: true, message: 'মালামালের খরচ অনুমোদন করা হয়েছে।' });
    }

    // Technician reports cash received from the customer.
    if (seg.length === 3 && seg[2] === 'cash-report' && method === 'POST') {
      const auth = authPayload(req);
      if (!auth || auth.role !== 'tech') return sendJson(res, 401, { ok: false, error: 'মিস্ত্রি লগইন করুন।' });
      const booking = await Store.get('bookings/' + seg[1]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      if (booking.technicianId !== auth.id) return sendJson(res, 403, { ok: false, error: 'এই বুকিং আপনার নয়।' });
      const data = await readBody(req);
      const amount = Number(data.amount);
      if (!amount || amount <= 0) return sendJson(res, 400, { ok: false, error: 'টাকার পরিমাণ সঠিক নয়।' });
      const rec = {
        reference: 'CASH-TECH-' + booking.id, bookingId: booking.id, amount: amount,
        method: 'cash', status: 'awaiting_verification', purpose: 'booking',
        provider_txn_id: '', techId: auth.id, createdAt: nowISO()
      };
      const id = await Store.push('payments', rec);
      rec.id = id;
      await notify({ role: 'admin', ref: 'all' }, 'মিস্ত্রি নগদ পেমেন্ট জানিয়েছেন',
        'বুকিং ' + booking.id + ' — মিস্ত্রি ' + amount + ' টাকা নগদ পেয়েছেন বলে জানিয়েছেন।', 'payment');
      return sendJson(res, 201, { ok: true, message: 'নগদ পেমেন্টের তথ্য জমা হয়েছে — অ্যাডমিন যাচাই করবেন।', payment: { id: rec.id, reference: rec.reference, amount: rec.amount, status: rec.status } });
    }
  }

  // -- customers -------------------------------------------------------------
  if (seg[0] === 'customers') {
    if (seg.length === 1 && method === 'GET') {
      if (!needAdmin(req, res)) return;
      const all = await Store.list('customers');
      return sendJson(res, 200, { ok: true, customers: all.map(publicCustomer) });
    }
    if (seg.length === 2 && seg[1] === 'register' && method === 'POST') {
      const data = await readBody(req);
      const name = String(data.name || '').trim();
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!name) return sendJson(res, 400, { ok: false, error: 'আপনার নাম দিন।' });
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (password.length < 6) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
      const existing = await Store.get('customers/' + phone);
      if (existing && existing.passwordHash) {
        return sendJson(res, 400, { ok: false, error: 'এই নম্বর দিয়ে ইতিমধ্যে নিবন্ধন করা হয়েছে।' });
      }
      const rec = existing || { id: phone, phone: phone, bookingCount: 0 };
      rec.name = name; rec.passwordHash = sha256(password); rec.registeredAt = nowISO();
      await Store.set('customers/' + phone, rec);
      await Store.set('users/' + phone, { id: phone, phone: phone, role: 'customer', createdAt: rec.registeredAt });
      try { await recordJoiner({ name: name, phone: phone, role: 'customer' }); } catch (e) {}
      await notify({ role: 'admin', ref: 'all' }, 'নতুন গ্রাহক যোগ দিয়েছেন',
        name + ' (' + phone + ') নতুন গ্রাহক হিসেবে নিবন্ধন করেছেন।', 'joiner');
      const token = signToken({ role: 'customer', id: phone, exp: Date.now() + 24 * 60 * 60 * 1000 });
      return sendJson(res, 201, { ok: true, token: token, customer: publicCustomer(rec) });
    }
    if (seg.length === 2 && seg[1] === 'login' && method === 'POST') {
      const data = await readBody(req);
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (!password) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড দিন।' });
      const rec = await Store.get('customers/' + phone);
      if (!rec || !rec.passwordHash) return sendJson(res, 401, { ok: false, error: 'এই নম্বরে কোনো অ্যাকাউন্ট পাওয়া যায়নি।' });
      if (sha256(password) !== rec.passwordHash) return sendJson(res, 401, { ok: false, error: 'পাসওয়ার্ড ভুল হয়েছে।' });
      const token = signToken({ role: 'customer', id: phone, exp: Date.now() + 24 * 60 * 60 * 1000 });
      return sendJson(res, 200, { ok: true, token: token, customer: publicCustomer(rec) });
    }
  }

  // -- technicians -----------------------------------------------------------
  if (seg[0] === 'technicians') {
    // Public list (sanitised) — admin sees all, others see approved + pending counts only by status filter.
    if (seg.length === 1 && method === 'GET') {
      const all = await Store.list('technicians');
      const statusQ = query.get('status');
      const filtered = statusQ ? all.filter(function (t) { return t.status === statusQ; }) : all;
      return sendJson(res, 200, { ok: true, technicians: filtered.map(publicTech) });
    }
    // Apply as a technician — creates a PENDING application (admin approves).
    if (seg.length === 1 && method === 'POST') {
      const data = await readBody(req);
      const name = String(data.name || '').trim();
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!name) return sendJson(res, 400, { ok: false, error: 'মিস্ত্রির নাম দিন।' });
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (password.length < 6) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
      if (data.experience !== undefined && data.experience !== null && (typeof data.experience !== 'number' || data.experience < 0)) {
        return sendJson(res, 400, { ok: false, error: 'অভিজ্ঞতার বছর সঠিক নয়।' });
      }
      const all = await Store.list('technicians');
      if (all.some(function (t) { return t.phone === phone; })) {
        return sendJson(res, 400, { ok: false, error: 'এই নম্বর দিয়ে ইতিমধ্যে একজন মিস্ত্রি আছেন।' });
      }
      const cats = Array.isArray(data.categories) ? data.categories : (Array.isArray(data.services) ? data.services : []);
      const tech = {
        name: name, phone: phone, passwordHash: sha256(password),
        categories: cats, services: cats,
        skills: Array.isArray(data.skills) ? data.skills : [],
        photo: data.photo || '', samples: Array.isArray(data.samples) ? data.samples : [],
        verification: data.verification || '', upazila: data.upazila || '',
        area: data.area || data.union || '', address: data.address || '',
        experience: (typeof data.experience === 'number' ? data.experience : 0),
        status: 'pending', createdBy: 'apply', createdAt: nowISO()
      };
      const id = await Store.push('technicians', tech);
      tech.id = id;
      await Store.set('technicians/' + id, tech);
      await notify({ role: 'admin', ref: 'all' }, 'নতুন মিস্ত্রির আবেদন',
        name + ' (' + phone + ') মিস্ত্রি হিসেবে আবেদন করেছেন।', 'joiner');
      return sendJson(res, 201, { ok: true, id: id, technician: publicTech(tech), message: 'আবেদন জমা হয়েছে — অ্যাডমিন অনুমোদন দিলে লগইন করতে পারবেন।' });
    }
    // Technician login — only approved + admin-created accounts.
    if (seg.length === 2 && seg[1] === 'login' && method === 'POST') {
      const data = await readBody(req);
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (!password) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড দিন।' });
      const all = await Store.list('technicians');
      const tech = all.find(function (t) { return t.phone === phone; });
      if (!tech) return sendJson(res, 401, { ok: false, error: 'এই নম্বরে কোনো টেকনিশিয়ান পাওয়া যায়নি।' });
      if (sha256(password) !== tech.passwordHash) return sendJson(res, 401, { ok: false, error: 'পাসওয়ার্ড ভুল হয়েছে।' });
      if (tech.createdBy !== 'admin') return sendJson(res, 403, { ok: false, error: 'এই অ্যাকাউন্টটি অ্যাডমিনের মাধ্যমে তৈরি নয় — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
      if (tech.status === 'pending') return sendJson(res, 403, { ok: false, error: 'আপনার আবেদন এখনো অনুমোদনের অপেক্ষায় আছে।' });
      if (tech.status === 'rejected') return sendJson(res, 403, { ok: false, error: 'আপনার আবেদন প্রত্যাখ্যাত হয়েছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
      if (tech.status === 'deactivated') return sendJson(res, 403, { ok: false, error: 'আপনার অ্যাকাউন্ট নিষ্ক্রিয় করা হয়েছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
      if (tech.status === 'suspended') return sendJson(res, 403, { ok: false, error: 'আপনার অ্যাকাউন্ট সাময়িকভাবে বন্ধ আছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
      if (tech.status === 'removed') return sendJson(res, 403, { ok: false, error: 'আপনার অ্যাকাউন্টটি সরিয়ে দেওয়া হয়েছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
      if (tech.status !== 'approved') return sendJson(res, 403, { ok: false, error: 'আপনার আবেদন এখনো অনুমোদনের অপেক্ষায় আছে।' });
      const token = signToken({ role: 'tech', id: tech.id, exp: Date.now() + 24 * 60 * 60 * 1000 });
      return sendJson(res, 200, { ok: true, token: token, technician: publicTech(tech) });
    }
    // Admin: approve / reject / deactivate / remove / re-approve.
    if (seg.length === 2 && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const action = body.action;
      const tech = await Store.get('technicians/' + seg[1]);
      if (!tech) return sendJson(res, 404, { ok: false, error: 'মিস্ত্রি পাওয়া যায়নি।' });
      const map = { approve: 'approved', reject: 'rejected', deactivate: 'deactivated', remove: 'removed', reapprove: 'approved' };
      if (!map[action]) return sendJson(res, 400, { ok: false, error: 'সঠিক কাজ বাছুন — approve, reject, deactivate, remove।' });
      tech.status = map[action];
      if (action === 'approve' || action === 'reapprove') tech.createdBy = 'admin'; // approving adopts the account
      await Store.set('technicians/' + seg[1], tech);
      if (action === 'approve' || action === 'reapprove') {
        await Store.set('users/' + tech.phone, { id: tech.phone, phone: tech.phone, role: 'technician', techId: tech.id, createdAt: tech.createdAt });
        try { await recordJoiner({ name: tech.name, phone: tech.phone, role: 'technician' }); } catch (e) {}
        await notify({ role: 'tech', ref: tech.id }, 'আবেদন অনুমোদিত হয়েছে', 'আপনার মিস্ত্রির আবেদন অনুমোদিত হয়েছে — এখন লগইন করতে পারবেন।', 'joiner');
      }
      return sendJson(res, 200, { ok: true, technician: publicTech(tech) });
    }
  }

  // -- auth (video app: one login for admin + technician) --------------------
  if (seg[0] === 'auth') {
    if (seg.length === 2 && seg[1] === 'login' && method === 'POST') {
      const data = await readBody(req);
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (!password) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড দিন।' });
      const all = await Store.list('technicians');
      const tech = all.find(function (t) { return t.phone === phone; });
      if (tech) {
        if (sha256(password) !== tech.passwordHash) return sendJson(res, 401, { ok: false, error: 'মোবাইল নম্বর বা পাসওয়ার্ড ভুল হয়েছে।' });
        if (tech.createdBy !== 'admin') return sendJson(res, 403, { ok: false, error: 'এই অ্যাকাউন্টটি অ্যাডমিনের মাধ্যমে তৈরি নয় — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
        if (tech.status === 'pending') return sendJson(res, 403, { ok: false, error: 'আপনার আবেদন এখনো অনুমোদনের অপেক্ষায় আছে।' });
        if (tech.status === 'rejected') return sendJson(res, 403, { ok: false, error: 'আপনার আবেদন প্রত্যাখ্যাত হয়েছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
        if (tech.status === 'suspended' || tech.status === 'deactivated') return sendJson(res, 403, { ok: false, error: 'আপনার অ্যাকাউন্ট সাময়িকভাবে বন্ধ আছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
        if (tech.status === 'removed') return sendJson(res, 403, { ok: false, error: 'আপনার অ্যাকাউন্টটি সরিয়ে দেওয়া হয়েছে — অ্যাডমিনের সাথে যোগাযোগ করুন।' });
        if (tech.status !== 'approved') return sendJson(res, 403, { ok: false, error: 'আপনার আবেদন এখনো অনুমোদনের অপেক্ষায় আছে।' });
        const token = signToken({ role: 'tech', id: tech.id, exp: Date.now() + 24 * 60 * 60 * 1000 });
        return sendJson(res, 200, { token: token, user: { id: tech.id, name: tech.name, phone: tech.phone, role: 'technician' }, message: 'লগইন সফল হয়েছে।' });
      }
      const hash = await getAdminHash();
      if (sha256(password) !== hash) return sendJson(res, 401, { ok: false, error: 'মোবাইল নম্বর বা পাসওয়ার্ড ভুল হয়েছে।' });
      const token = signToken({ role: 'admin', id: 'admin', exp: Date.now() + 24 * 60 * 60 * 1000 });
      return sendJson(res, 200, { token: token, user: { id: 'admin', name: 'অ্যাডমিন', phone: phone, role: 'admin' }, message: 'লগইন সফল হয়েছে।' });
    }
    if (seg.length === 2 && seg[1] === 'register-technician' && method === 'POST') {
      const data = await readBody(req);
      const name = String(data.name || '').trim();
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!name) return sendJson(res, 400, { ok: false, error: 'আপনার নাম দিন।' });
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (password.length < 8) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে।' });
      if (!data.address || !String(data.address).trim()) return sendJson(res, 400, { ok: false, error: 'ঠিকানা দিন।' });
      if (!data.skills || !String(data.skills).trim()) return sendJson(res, 400, { ok: false, error: 'দক্ষতা লিখুন।' });
      const all = await Store.list('technicians');
      if (all.some(function (t) { return t.phone === phone; })) {
        return sendJson(res, 400, { ok: false, error: 'এই নম্বর দিয়ে ইতিমধ্যে একজন মিস্ত্রি আছেন।' });
      }
      const cats = Array.isArray(data.categories) ? data.categories : [];
      const tech = {
        name: name, phone: phone, passwordHash: sha256(password),
        categories: cats, services: cats,
        skills: String(data.skills), photo: data.photo || null,
        work_samples: Array.isArray(data.work_samples) ? data.work_samples : [],
        verification: String(data.verification_info || ''),
        address: String(data.address), upazila: '', area: '',
        experience: String(data.experience || ''),
        status: 'pending', createdBy: 'apply', createdAt: nowISO()
      };
      const id = await Store.push('technicians', tech);
      tech.id = id;
      await Store.set('technicians/' + id, tech);
      await notify({ role: 'admin', ref: 'all' }, 'নতুন মিস্ত্রির আবেদন',
        name + ' (' + phone + ') মিস্ত্রি হিসেবে আবেদন করেছেন।', 'joiner');
      return sendJson(res, 201, { ok: true, message: 'আবেদন পাঠানো হয়েছে — অ্যাডমিন অনুমোদন দিলে লগইন করতে পারবেন।', technician: publicTech(tech) });
    }
    if (seg.length === 2 && seg[1] === 'logout' && method === 'POST') {
      return sendJson(res, 200, { ok: true, message: 'লগআউট করা হয়েছে।' });
    }
  }

  // -- technician (video app) --------------------------------------------------
  if (seg[0] === 'technician') {
    if (seg.length === 2 && seg[1] === 'dashboard' && method === 'GET') {
      const auth = authPayload(req);
      if (!auth || auth.role !== 'tech') return sendJson(res, 401, { ok: false, error: 'মিস্ত্রি লগইন করুন।' });
      const tech = await Store.get('technicians/' + auth.id);
      if (!tech) return sendJson(res, 404, { ok: false, error: 'মিস্ত্রি পাওয়া যায়নি।' });
      const bookings = (await Store.list('bookings'))
        .filter(function (b) { return b.technicianId === auth.id; })
        .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      const commissions = (await Store.list('commissions'))
        .filter(function (c) { return c.techId === auth.id; })
        .map(function (c) {
          return { id: c.id, booking_id: c.bookingId, labor_amount: c.laborAmount, amount: c.amount, paid_amount: Number(c.paidAmount) || 0, status: c.status };
        });
      const due = commissions.filter(function (c) { return c.status === 'due'; })
        .reduce(function (s, c) { return s + (Number(c.amount) - Number(c.paid_amount)); }, 0);
      const notes = (await Store.list('notifications'))
        .filter(function (n) { return n.target && n.target.role === 'tech' && (n.target.ref === auth.id || n.target.ref === 'all'); })
        .sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); })
        .slice(0, 20)
        .map(function (n) { return { title: n.title, body: n.body }; });
      const view = [];
      for (const b of bookings) view.push(await appBooking(b));
      return sendJson(res, 200, { bookings: view, commission_due: due, commissions: commissions, notifications: notes });
    }
    if (seg.length === 4 && seg[1] === 'bookings' && seg[3] === 'status' && method === 'POST') {
      const auth = authPayload(req);
      if (!auth || auth.role !== 'tech') return sendJson(res, 401, { ok: false, error: 'মিস্ত্রি লগইন করুন।' });
      const booking = await Store.get('bookings/' + seg[2]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      if (booking.technicianId !== auth.id) return sendJson(res, 403, { ok: false, error: 'এই বুকিং আপনার নয়।' });
      const data = await readBody(req);
      const status = data.status;
      if (STATUSES.indexOf(status) === -1) return sendJson(res, 400, { ok: false, error: 'স্ট্যাটাসটি সঠিক নয়।' });
      const updated = Object.assign({}, booking, { status: status, updatedAt: nowISO() });
      updated.history = Array.isArray(updated.history) ? updated.history : [];
      updated.history.push({ status: status, at: nowISO(), by: 'মিস্ত্রি', note: '' });
      await Store.set('bookings/' + seg[2], updated);
      await Store.push('bookingHistory', { bookingId: seg[2], status: status, note: '', by: 'মিস্ত্রি', at: nowISO() });
      await createCommissionIfDue(updated);
      await notify({ role: 'customer', ref: updated.phone }, 'বুকিং আপডেট',
        'আপনার বুকিং ' + seg[2] + ' এর অবস্থা এখন: ' + status, 'booking');
      return sendJson(res, 200, { ok: true, message: 'বুকিংয়ের অবস্থা বদলানো হয়েছে।', booking: await appBooking(updated) });
    }
    if (seg.length === 2 && seg[1] === 'commission-payment' && method === 'POST') {
      const auth = authPayload(req);
      if (!auth || auth.role !== 'tech') return sendJson(res, 401, { ok: false, error: 'মিস্ত্রি লগইন করুন।' });
      const data = await readBody(req);
      const amount = Number(data.amount);
      if (!amount || amount <= 0) return sendJson(res, 400, { ok: false, error: 'টাকার পরিমাণ সঠিক নয়।' });
      const rec = {
        reference: 'COMM-' + auth.id + '-' + Date.now(), bookingId: '', amount: amount,
        method: String(data.method || 'bkash'), status: 'awaiting_verification', purpose: 'commission',
        provider_txn_id: String(data.transaction_id || ''), techId: auth.id, createdAt: nowISO()
      };
      const id = await Store.push('payments', rec);
      rec.id = id;
      await notify({ role: 'admin', ref: 'all' }, 'কমিশন পরিশোধের আবেদন',
        'মিস্ত্রি ' + amount + ' টাকা কমিশন পরিশোধের যাচাইয়ের আবেদন করেছেন।', 'payment');
      return sendJson(res, 201, { ok: true, message: 'যাচাইয়ের আবেদন পাঠানো হয়েছে — অ্যাডমিন হিসাব মিলিয়ে নিশ্চিত করবেন।', payment: { id: rec.id, reference: rec.reference, amount: rec.amount, status: rec.status } });
    }
  }

  // -- payments (video app) ---------------------------------------------------
  if (seg[0] === 'payments') {
    if (seg.length === 3 && seg[1] === 'online' && seg[2] === 'initiate' && method === 'POST') {
      return sendJson(res, 400, { ok: false, error: 'অনলাইন পেমেন্ট এখনো সক্রিয় হয়নি। অনুমোদিত মার্চেন্ট অ্যাকাউন্ট যুক্ত হলে এখানে দেখানো হবে।' });
    }
  }

  // -- admin -----------------------------------------------------------------
  if (seg[0] === 'admin') {
    if (seg.length === 2 && seg[1] === 'login' && method === 'POST') {
      const data = await readBody(req);
      const password = String(data.password || '');
      if (!password) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড দিন।' });
      const hash = await getAdminHash();
      if (sha256(password) !== hash) return sendJson(res, 401, { ok: false, error: 'পাসওয়ার্ড ভুল হয়েছে।' });
      const token = signToken({ role: 'admin', id: 'admin', exp: Date.now() + 24 * 60 * 60 * 1000 });
      return sendJson(res, 200, { ok: true, token: token });
    }
    if (seg.length === 2 && seg[1] === 'change-password' && method === 'POST') {
      if (!needAdmin(req, res)) return;
      const data = await readBody(req);
      const oldPw = String(data.oldPassword || '');
      const newPw = String(data.newPassword || '');
      if (!oldPw) return sendJson(res, 400, { ok: false, error: 'বর্তমান পাসওয়ার্ড দিন।' });
      if (newPw.length < 6) return sendJson(res, 400, { ok: false, error: 'নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
      const hash = await getAdminHash();
      if (sha256(oldPw) !== hash) return sendJson(res, 401, { ok: false, error: 'বর্তমান পাসওয়ার্ড ভুল হয়েছে।' });
      await Store.set('settings/adminPasswordHash', sha256(newPw));
      return sendJson(res, 200, { ok: true, message: 'অ্যাডমিন পাসওয়ার্ড পরিবর্তন করা হয়েছে।' });
    }
    // Admin adds a technician directly — already approved (v6 model).
    if (seg.length === 2 && seg[1] === 'technicians' && method === 'POST') {
      if (!needAdmin(req, res)) return;
      const data = await readBody(req);
      const name = String(data.name || '').trim();
      const phone = String(data.phone || '').trim();
      const password = String(data.password || '');
      if (!name) return sendJson(res, 400, { ok: false, error: 'মিস্ত্রির নাম দিন।' });
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (password.length < 6) return sendJson(res, 400, { ok: false, error: 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
      const all = await Store.list('technicians');
      if (all.some(function (t) { return t.phone === phone; })) {
        return sendJson(res, 400, { ok: false, error: 'এই নম্বর দিয়ে ইতিমধ্যে একজন মিস্ত্রি আছেন।' });
      }
      const cats = Array.isArray(data.categories) ? data.categories : (Array.isArray(data.services) ? data.services : []);
      const tech = {
        name: name, phone: phone, passwordHash: sha256(password),
        categories: cats, services: cats,
        skills: Array.isArray(data.skills) ? data.skills : [],
        photo: data.photo || '', samples: Array.isArray(data.samples) ? data.samples : [],
        verification: data.verification || '', upazila: data.upazila || '',
        area: data.area || data.union || '', address: data.address || '',
        experience: (typeof data.experience === 'number' ? data.experience : 0),
        status: 'approved', createdBy: 'admin', createdAt: nowISO()
      };
      const id = await Store.push('technicians', tech);
      tech.id = id;
      await Store.set('technicians/' + id, tech);
      await Store.set('users/' + phone, { id: phone, phone: phone, role: 'technician', techId: id, createdAt: tech.createdAt });
      try { await recordJoiner({ name: name, phone: phone, role: 'technician' }); } catch (e) {}
      return sendJson(res, 201, { ok: true, id: id, technician: publicTech(tech) });
    }

    // Admin dashboard (video app).
    if (seg.length === 2 && seg[1] === 'dashboard' && method === 'GET') {
      if (!needAdmin(req, res)) return;
      const bookings = await Store.list('bookings');
      bookings.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      const techs = await Store.list('technicians');
      const customers = await Store.list('customers');
      const payments = await Store.list('payments');
      const refunds = await Store.list('refunds');
      const complaints = await Store.list('complaints');
      const commissions = await Store.list('commissions');
      const audit = await Store.list('auditLogs');
      const settings = await getSettingsPublic();
      const view = [];
      for (const b of bookings) view.push(await appBooking(b));
      const sum = function (arr, f) { return arr.reduce(function (s, x) { return s + (Number(f(x)) || 0); }, 0); };
      const stats = {
        bookings: bookings.length,
        new_bookings: bookings.filter(function (b) { return b.status === 'নতুন বুকিং'; }).length,
        technicians: techs.length,
        pending_technicians: techs.filter(function (t) { return t.status === 'pending'; }).length,
        customers: customers.length,
        total_payment: sum(payments, function (p) { return p.amount; }),
        online_payment: sum(payments.filter(function (p) { return p.method !== 'cash'; }), function (p) { return p.amount; }),
        cash_payment: sum(payments.filter(function (p) { return p.method === 'cash'; }), function (p) { return p.amount; }),
        successful: payments.filter(function (p) { return p.status === 'success'; }).length,
        failed: payments.filter(function (p) { return p.status === 'failed'; }).length,
        awaiting: payments.filter(function (p) { return p.status === 'awaiting_verification'; }).length,
        refunded: sum(refunds.filter(function (r) { return r.status === 'approved' || r.status === 'processed'; }), function (r) { return r.amount; }),
        commission: sum(commissions, function (c) { return c.amount; }),
        commission_due: sum(commissions.filter(function (c) { return c.status === 'due'; }), function (c) { return (Number(c.amount) || 0) - (Number(c.paidAmount) || 0); })
      };
      const areas = await getAreas();
      return sendJson(res, 200, {
        stats: stats,
        bookings: view,
        technicians: techs.map(publicTech),
        payments: payments.map(function (p) {
          return { id: p.id, reference: p.reference, amount: p.amount, method: p.method, status: p.status, booking_id: p.bookingId || '', purpose: p.purpose || 'booking', provider_txn_id: p.provider_txn_id || p.providerTxnId || '' };
        }),
        services: (await Store.list('services')).map(appServiceShape),
        areas: areas.map(function (a) { return { id: a.id, name: a.name, active: !!a.active }; }),
        settings: {
          commission_type: (settings.commission || {}).type || 'percent',
          commission_value: (settings.commission || {}).value || 0,
          contact_phone: (settings.contact && settings.contact.phone) || '',
          notice: ((settings.notices || [])[0] || {}).text || '',
          banner_text: settings.bannerText || '',
          logo_url: settings.logoUrl || '',
          banner_url: settings.bannerUrl || ''
        },
        refunds: refunds.map(function (r) { return { id: r.id, booking_id: r.bookingId || '', amount: r.amount, reason: r.reason || '', status: r.status }; }),
        complaints: complaints.map(function (c) { return { id: c.id, booking_id: c.bookingId || '', type: c.type || '', message: c.message || c.text || '', status: c.status }; }),
        customers: customers.map(function (c) { return { name: c.name, phone: c.phone }; }),
        audit: audit.map(function (a) { return { action: a.action, details: a.details || '', created_at: a.at || a.createdAt || '' }; })
      });
    }

    // Admin: update a booking (assign tech / status / inspection) — video app.
    if (seg.length === 3 && seg[1] === 'bookings' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const booking = await Store.get('bookings/' + seg[2]);
      if (!booking) return sendJson(res, 404, { ok: false, error: 'বুকিং খুঁজে পাওয়া যায়নি।' });
      const patch = { updatedAt: nowISO() };
      if (body.technician_id !== undefined && body.technician_id !== '') {
        const tech = await Store.get('technicians/' + body.technician_id);
        if (!tech) return sendJson(res, 400, { ok: false, error: 'মিস্ত্রি পাওয়া যায়নি।' });
        if (tech.status !== 'approved' || tech.createdBy !== 'admin') {
          return sendJson(res, 400, { ok: false, error: 'এই মিস্ত্রিকে নিয়োগ দেওয়া যাবে না — অ্যাকাউন্টটি সক্রিয় নয়।' });
        }
        patch.technicianId = tech.id; patch.technicianName = tech.name;
      }
      if (body.status !== undefined) {
        if (STATUSES.indexOf(body.status) === -1) return sendJson(res, 400, { ok: false, error: 'স্ট্যাটাসটি সঠিক নয়।' });
        patch.status = body.status;
      }
      if (body.inspection_done !== undefined) patch.inspectionDone = !!body.inspection_done;
      if (body.inspection_waived !== undefined) patch.inspectionWaived = !!body.inspection_waived;
      const updated = Object.assign({}, booking, patch);
      if (body.status !== undefined) {
        updated.history = Array.isArray(updated.history) ? updated.history : [];
        updated.history.push({ status: body.status, at: nowISO(), by: 'অ্যাডমিন', note: '' });
        await Store.push('bookingHistory', { bookingId: seg[2], status: body.status, note: '', by: 'অ্যাডমিন', at: nowISO() });
      }
      await Store.set('bookings/' + seg[2], updated);
      await createCommissionIfDue(updated);
      return sendJson(res, 200, { ok: true, message: 'বুকিং আপডেট করা হয়েছে।', booking: await appBooking(updated) });
    }

    // Admin: approve / reject / suspend a technician — video app.
    if (seg.length === 3 && seg[1] === 'technicians' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const tech = await Store.get('technicians/' + seg[2]);
      if (!tech) return sendJson(res, 404, { ok: false, error: 'মিস্ত্রি পাওয়া যায়নি।' });
      const map = { approved: 'approved', rejected: 'rejected', suspended: 'suspended' };
      if (!map[body.status]) return sendJson(res, 400, { ok: false, error: 'স্ট্যাটাসটি সঠিক নয়।' });
      tech.status = map[body.status];
      if (body.status === 'approved') {
        tech.createdBy = 'admin';
        await Store.set('users/' + tech.phone, { id: tech.phone, phone: tech.phone, role: 'technician', techId: tech.id, createdAt: tech.createdAt });
        try { await recordJoiner({ name: tech.name, phone: tech.phone, role: 'technician' }); } catch (e) {}
        await notify({ role: 'tech', ref: tech.id }, 'আবেদন অনুমোদিত হয়েছে', 'আপনার মিস্ত্রির আবেদন অনুমোদিত হয়েছে — এখন লগইন করতে পারবেন।', 'joiner');
      }
      await Store.set('technicians/' + seg[2], tech);
      return sendJson(res, 200, { ok: true, message: 'মিস্ত্রির অবস্থা বদলানো হয়েছে।', technician: publicTech(tech) });
    }

    // Admin: verify a payment against the merchant statement — video app.
    if (seg.length === 4 && seg[1] === 'payments' && seg[3] === 'verify' && method === 'POST') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const pay = await Store.get('payments/' + seg[2]);
      if (!pay) return sendJson(res, 404, { ok: false, error: 'পেমেন্ট খুঁজে পাওয়া যায়নি।' });
      if (body.result !== 'approve' && body.result !== 'reject') {
        return sendJson(res, 400, { ok: false, error: 'ফলাফল সঠিক নয়।' });
      }
      pay.status = body.result === 'approve' ? 'success' : 'failed';
      pay.verifiedNote = String(body.note || '');
      await Store.set('payments/' + seg[2], pay);
      if (body.result === 'approve' && pay.purpose === 'commission' && pay.techId) {
        let left = Number(pay.amount) || 0;
        const comms = (await Store.list('commissions'))
          .filter(function (c) { return c.techId === pay.techId && c.status === 'due'; })
          .sort(function (a, b) { return String(a.createdAt || '').localeCompare(String(b.createdAt || '')); });
        for (const c of comms) {
          if (left <= 0) break;
          const due = (Number(c.amount) || 0) - (Number(c.paidAmount) || 0);
          const take = Math.min(due, left);
          c.paidAmount = (Number(c.paidAmount) || 0) + take;
          if (c.paidAmount >= (Number(c.amount) || 0)) c.status = 'paid';
          left -= take;
          await Store.set('commissions/' + c.id, c);
        }
      }
      return sendJson(res, 200, { ok: true, message: body.result === 'approve' ? 'পেমেন্ট অনুমোদন করা হয়েছে।' : 'পেমেন্ট প্রত্যাখ্যান করা হয়েছে।' });
    }

    // Admin: services CRUD — video app.
    if (seg.length === 2 && seg[1] === 'services' && method === 'POST') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { ok: false, error: 'সেবার নাম দিন।' });
      const rec = {
        id: 'svc-' + pushKey(), name: name, icon: '🛠️',
        basePrice: Number(body.price) || 0, priceNote: String(body.description || ''),
        inspectionFee: 0, needsInspection: false, active: true
      };
      await Store.set('services/' + rec.id, rec);
      return sendJson(res, 201, { ok: true, message: 'সেবা যোগ করা হয়েছে।', service: appServiceShape(rec) });
    }
    if (seg.length === 3 && seg[1] === 'services' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const svc = await Store.get('services/' + seg[2]);
      if (!svc) return sendJson(res, 404, { ok: false, error: 'সেবা পাওয়া যায়নি।' });
      if (body.name !== undefined) svc.name = String(body.name);
      if (body.price !== undefined) svc.basePrice = Number(body.price) || 0;
      if (body.description !== undefined) svc.priceNote = String(body.description);
      if (body.inspection_fee !== undefined) svc.inspectionFee = Number(body.inspection_fee) || 0;
      if (body.active !== undefined) svc.active = !!body.active;
      if (body.inspection_required !== undefined) svc.needsInspection = !!body.inspection_required;
      await Store.set('services/' + seg[2], svc);
      return sendJson(res, 200, { ok: true, message: 'সেবা সংরক্ষণ করা হয়েছে।', service: appServiceShape(Object.assign({ id: seg[2] }, svc)) });
    }
    if (seg.length === 3 && seg[1] === 'services' && method === 'DELETE') {
      if (!needAdmin(req, res)) return;
      const svc = await Store.get('services/' + seg[2]);
      if (!svc) return sendJson(res, 404, { ok: false, error: 'সেবা পাওয়া যায়নি।' });
      await Store.remove('services/' + seg[2]);
      return sendJson(res, 200, { ok: true, message: 'সেবাটি মুছে ফেলা হয়েছে।' });
    }

    // Admin: coverage areas — video app.
    if (seg.length === 2 && seg[1] === 'areas' && method === 'POST') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { ok: false, error: 'এলাকার নাম দিন।' });
      const rec = { name: name, kind: 'area', active: true };
      const id = await Store.push('areas', rec);
      rec.id = id;
      return sendJson(res, 201, { ok: true, message: 'এলাকা যোগ করা হয়েছে।', area: { id: rec.id, name: rec.name, active: true } });
    }
    if (seg.length === 3 && seg[1] === 'areas' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const area = await Store.get('areas/' + seg[2]);
      if (!area) return sendJson(res, 404, { ok: false, error: 'এলাকা পাওয়া যায়নি।' });
      if (body.active !== undefined) area.active = !!body.active;
      if (body.name !== undefined) area.name = String(body.name);
      await Store.set('areas/' + seg[2], area);
      return sendJson(res, 200, { ok: true, message: 'এলাকা আপডেট করা হয়েছে।', area: { id: seg[2], name: area.name, active: !!area.active } });
    }

    // Admin: settings — video app (snake_case form).
    if (seg.length === 2 && seg[1] === 'settings' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const stored = (await Store.get('settings')) || {};
      const merged = clone(stored);
      if (body.commission_type !== undefined) {
        if (!merged.commission) merged.commission = { type: 'percent', value: 10 };
        if (body.commission_type === 'percent' || body.commission_type === 'fixed') merged.commission.type = body.commission_type;
      }
      if (body.commission_value !== undefined) {
        if (!merged.commission) merged.commission = { type: 'percent', value: 10 };
        merged.commission.value = Number(body.commission_value) || 0;
      }
      if (body.contact_phone !== undefined) {
        if (!merged.contact) merged.contact = { phone: '', whatsapp: '' };
        merged.contact.phone = String(body.contact_phone);
      }
      if (body.notice !== undefined) merged.notices = [{ text: String(body.notice), at: nowISO() }];
      if (body.banner_text !== undefined) merged.bannerText = String(body.banner_text);
      if (body.logo_url !== undefined) merged.logoUrl = String(body.logo_url);
      if (body.banner_url !== undefined) merged.bannerUrl = String(body.banner_url);
      await Store.set('settings', merged);
      return sendJson(res, 200, { ok: true, message: 'সেটিংস সংরক্ষণ করা হয়েছে।', settings: publicSettings(merged) });
    }

    // Admin: refund status — video app.
    if (seg.length === 3 && seg[1] === 'refunds' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const rec = await Store.get('refunds/' + seg[2]);
      if (!rec) return sendJson(res, 404, { ok: false, error: 'আবেদন খুঁজে পাওয়া যায়নি।' });
      if (['approved', 'processed', 'rejected'].indexOf(body.status) === -1) {
        return sendJson(res, 400, { ok: false, error: 'স্ট্যাটাসটি সঠিক নয়।' });
      }
      rec.status = body.status;
      await Store.set('refunds/' + seg[2], rec);
      return sendJson(res, 200, { ok: true, message: 'ফেরতের আবেদন আপডেট করা হয়েছে।' });
    }

    // Admin: complaint resolved — video app.
    if (seg.length === 3 && seg[1] === 'complaints' && method === 'PATCH') {
      if (!needAdmin(req, res)) return;
      const body = await readBody(req);
      const rec = await Store.get('complaints/' + seg[2]);
      if (!rec) return sendJson(res, 404, { ok: false, error: 'অভিযোগ খুঁজে পাওয়া যায়নি।' });
      rec.status = String(body.status || 'resolved');
      await Store.set('complaints/' + seg[2], rec);
      return sendJson(res, 200, { ok: true, message: 'অভিযোগ সমাধান হয়েছে বলে চিহ্নিত করা হয়েছে।' });
    }
  }

  // -- complaints ------------------------------------------------------------
  if (seg[0] === 'complaints') {
    if (method === 'POST') {
      const data = await readBody(req);
      const phone = String(data.phone || '').trim();
      const text = String(data.text || data.reason || data.message || '').trim();
      if (!PHONE_RE.test(phone)) return sendJson(res, 400, { ok: false, error: 'ফোন নম্বরটি সঠিক নয়।' });
      if (!text) return sendJson(res, 400, { ok: false, error: 'অভিযোগের কথা লিখুন।' });
      const rec = {
        bookingId: data.bookingId || '', phone: phone,
        name: String(data.name || '').trim(), text: text,
        status: 'নতুন', createdAt: nowISO()
      };
      const id = await Store.push('complaints', rec);
      rec.id = id;
      await notify({ role: 'admin', ref: 'all' }, 'নতুন অভিযোগ', 'বুকিং ' + (rec.bookingId || '') + ' — নতুন অভিযোগ এসেছে।', 'complaint');
      return sendJson(res, 201, { ok: true, complaint: rec });
    }
    if (method === 'GET') {
      const phoneQ = query.get('phone');
      if (phoneQ) {
        const all = await Store.list('complaints');
        return sendJson(res, 200, { ok: true, complaints: all.filter(function (c) { return c.phone === phoneQ; }) });
      }
      if (!needAdmin(req, res)) return;
      const all = await Store.list('complaints');
      all.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      return sendJson(res, 200, { ok: true, complaints: all });
    }
  }

  // -- commissions (admin only) ----------------------------------------------
  if (seg[0] === 'commissions' && method === 'GET') {
    if (!needAdmin(req, res)) return;
    const all = await Store.list('commissions');
    const techQ = query.get('techId');
    const filtered = techQ ? all.filter(function (c) { return c.techId === techQ; }) : all;
    filtered.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
    const totalDue = filtered.filter(function (c) { return c.status === 'due'; })
      .reduce(function (s, c) { return s + (Number(c.amount) || 0); }, 0);
    return sendJson(res, 200, { ok: true, commissions: filtered, totalDue: totalDue });
  }

  // -- joiners (admin only) ----------------------------------------------------
  if (seg[0] === 'joiners' && method === 'GET') {
    if (!needAdmin(req, res)) return;
    const all = await Store.list('joiners');
    all.sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); });
    return sendJson(res, 200, { ok: true, joiners: all });
  }

  return sendJson(res, 404, { ok: false, error: 'এই ঠিকানাটি পাওয়া যায়নি।' });
}

// ---------------------------------------------------------------------------
// Firebase-compatible REST layer: /<collection>.json, /<collection>/<id>.json
// ---------------------------------------------------------------------------

async function handleFirebase(req, res, pathname) {
  const method = req.method;
  const clean = pathname.replace(/\.json$/, '').replace(/^\/+|\/+$/g, '');
  const parts = clean ? clean.split('/') : [];
  const first = parts[0] || '';

  if (parts.length > 0 && COLLECTIONS.indexOf(first) === -1) {
    return sendJson(res, 404, { ok: false, error: 'সংগ্রহ খুঁজে পাওয়া যায়নি।' });
  }

  try {
    if (method === 'GET') {
      const node = parts.length === 0 ? await Store.whole() : await Store.get(clean);
      if (node === undefined) return sendJson(res, 200, null);
      return sendJson(res, 200, sanitizeFirebaseNode(node, first));
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      const val = first === 'settings' ? stripAdminHashDeep(body) : body;
      if (parts.length === 0) return sendJson(res, 400, { ok: false, error: 'পুরো ডাটাবেজ বদলানো যাবে না।' });
      await Store.set(clean, val);
      const node = await Store.get(clean);
      return sendJson(res, 200, sanitizeFirebaseNode(node === undefined ? val : node, first));
    }
    if (method === 'PATCH') {
      const body = await readBody(req);
      if (!isObject(body)) return sendJson(res, 400, { ok: false, error: 'আপডেটের তথ্য সঠিক নয়।' });
      const val = first === 'settings' ? stripAdminHashDeep(body) : body;
      await Store.update(clean, val);
      const node = await Store.get(clean);
      return sendJson(res, 200, sanitizeFirebaseNode(node, first));
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const key = await Store.push(clean, body);
      return sendJson(res, 200, { name: key });
    }
    if (method === 'DELETE') {
      await Store.remove(clean);
      return sendJson(res, 200, null);
    }
    return sendJson(res, 405, { ok: false, error: 'এই পদ্ধতি এখানে চলবে না।' });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: e.message || 'সার্ভারে সমস্যা হয়েছে।' });
  }
}

// ---------------------------------------------------------------------------
// Root status page (GET /) — identifies this server clearly, so that
// pasting its URL into the app's "সার্ভারের ঠিকানা" box can connect.
// ---------------------------------------------------------------------------

async function statusPage() {
  let counts = { bookings: 0, customers: 0, technicians: 0, complaints: 0 };
  let pendingTechs = 0;
  try {
    if (MODE === 'local') {
      const db = loadLocal();
      counts.bookings = Object.keys(db.bookings || {}).length;
      counts.customers = Object.keys(db.customers || {}).length;
      counts.technicians = Object.keys(db.technicians || {}).length;
      counts.complaints = Object.keys(db.complaints || {}).length;
      pendingTechs = Object.values(db.technicians || {}).filter(function (t) { return t.status === 'pending'; }).length;
    } else {
      const b = await Store.list('bookings');
      const c = await Store.list('customers');
      const t = await Store.list('technicians');
      const cp = await Store.list('complaints');
      counts = { bookings: b.length, customers: c.length, technicians: t.length, complaints: cp.length };
      pendingTechs = t.filter(function (x) { return x.status === 'pending'; }).length;
    }
  } catch (e) { /* show zeros rather than failing the page */ }

  const modeText = MODE === 'firebase' ? 'Firebase (অনলাইন ডাটাবেজ)' : 'লোকাল ফাইল (db.json)';
  return '<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>FENI HOME SERVICE — সার্ভার</title>' +
    '<style>*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"Noto Sans Bengali",sans-serif;margin:0;background:#f2f7f3;color:#14261a;font-size:16px;line-height:1.55}' +
    'header{background:linear-gradient(135deg,#0b5e2e,#0b7a3d);color:#fff;padding:18px 16px}' +
    'header .in{max-width:720px;margin:0 auto}h1{margin:0;font-size:22px}' +
    'header p{margin:6px 0 0;font-size:14px;opacity:.92}' +
    '.ok{display:inline-block;background:#ffffff22;border:1.5px solid #ffffff88;color:#fff;padding:5px 14px;border-radius:20px;font-weight:700;font-size:14px;margin-top:10px}' +
    'main{max-width:720px;margin:0 auto;padding:16px 16px 40px}' +
    '.card{background:#fff;border:1px solid #dfe9e2;border-radius:16px;padding:16px;margin:14px 0;box-shadow:0 2px 10px rgba(11,94,46,.06)}' +
    '.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:14px 0}' +
    '.stat{background:#e6f7ec;border-radius:14px;padding:14px;text-align:center}' +
    '.stat b{display:block;font-size:28px;color:#0b5e2e}' +
    '.stat span{font-size:13px;color:#5c6e61}' +
    '.btn{display:inline-block;min-height:48px;line-height:48px;padding:0 22px;border-radius:12px;font-weight:700;text-decoration:none;margin:4px 6px 4px 0}' +
    '.btn-green{background:#0b7a3d;color:#fff}.btn-line{border:1.5px solid #0b7a3d;color:#0b5e2e;background:#fff}' +
    'code{background:#f2f2f2;padding:2px 6px;border-radius:6px}ul{line-height:1.9}' +
    'a{color:#0b5e2e}.muted{color:#5c6e61;font-size:14px}</style></head><body>' +
    '<header><div class="in"><h1>🏠 FENI HOME SERVICE</h1>' +
    '<p>এটা FENI HOME SERVICE অ্যাপের সার্ভার। অ্যাপের <b>“সার্ভারের ঠিকানা”</b> ঘরে এই সার্ভারের ঠিকানাটা বসালে অ্যাপ এখানে সংযোগ করবে।</p>' +
    '<span class="ok">● সার্ভার চালু আছে</span></div></header><main>' +
    '<div class="stats">' +
    '<div class="stat"><b>' + counts.bookings + '</b><span>বুকিং</span></div>' +
    '<div class="stat"><b>' + counts.customers + '</b><span>গ্রাহক</span></div>' +
    '<div class="stat"><b>' + counts.technicians + '</b><span>মিস্ত্রি (' + pendingTechs + 'টি আবেদন অপেক্ষায়)</span></div>' +
    '<div class="stat"><b>' + counts.complaints + '</b><span>অভিযোগ</span></div>' +
    '</div>' +
    '<div class="card"><b>মোড:</b> ' + esc(modeText) + '<br><br>' +
    '<a class="btn btn-green" href="/admin">অ্যাডমিন ড্যাশবোর্ড</a>' +
    '<a class="btn btn-line" href="/health">সার্ভার ঠিক আছে কি না</a>' +
    '<p class="muted">অ্যাডমিন ড্যাশবোর্ড শুধু অ্যাডমিন পাসওয়ার্ড দিয়ে খুলবে।</p></div>' +
    '<div class="card"><b>এই সার্ভারে যা যা আছে:</b><ul>' +
    '<li><code>GET /health</code> — সার্ভার ঠিক আছে কি না</li>' +
    '<li><code>GET /api/public/config</code> — অ্যাপের সংযোগ যাচাই (অ্যাপ প্রথমে এটাই খোঁজে)</li>' +
    '<li><code>GET /api/services</code> — ১১টি সার্ভিসের তালিকা</li>' +
    '<li><code>GET / POST /api/bookings</code> — বুকিং দেখা / নতুন বুকিং</li>' +
    '<li><code>GET /api/bookings/track?id=&amp;phone=</code> — বুকিংয়ের অবস্থা দেখা</li>' +
    '<li><code>POST /api/bookings/:id/offers</code> — দর প্রস্তাব / পাল্টা দর</li>' +
    '<li><code>POST /api/auth/login</code> — মিস্ত্রি ও অ্যাডমিন লগইন</li>' +
    '<li><code>POST /api/auth/register-technician</code> — মিস্ত্রির আবেদন</li>' +
    '<li><code>GET /api/technician/dashboard</code> — মিস্ত্রির কাজ ও কমিশন</li>' +
    '<li><code>GET /api/admin/dashboard</code> — অ্যাডমিনের সব তথ্য (অ্যাপের ভেতরে)</li>' +
    '<li><code>PATCH /api/bookings/:id/status</code> — অ্যাডমিন: বুকিংয়ের অবস্থা বদলানো</li>' +
    '<li><code>POST /api/customers/register</code> / <code>POST /api/customers/login</code> — গ্রাহক</li>' +
    '<li><code>GET / POST /api/technicians</code> — মিস্ত্রির আবেদন</li>' +
    '<li><code>POST /api/technicians/login</code> — মিস্ত্রি লগইন</li>' +
    '<li><code>PATCH /api/technicians/:id</code> — অ্যাডমিন: আবেদন গ্রহণ / বাতিল</li>' +
    '<li><code>GET / PUT /api/settings</code> — হটলাইন, যোগাযোগ, বিজ্ঞাপন, কমিশন</li>' +
    '<li><code>GET / POST /api/complaints</code> — অভিযোগ</li>' +
    '<li><code>GET /api/commissions</code> — কমিশন (অ্যাডমিন)</li>' +
    '<li><code>POST /api/admin/login</code> — অ্যাডমিন লগইন</li>' +
    '<li><code>GET /bookings.json</code>, <code>GET /customers.json</code> … — Firebase-আকারের ঠিকানা (যেমন <code>/bookings/&lt;id&gt;.json</code>)</li>' +
    '</ul></div>' +
    '<p>সব কন্ট্রোল শুধু অ্যাডমিনের (Rokan) হাতে — অ্যাডমিন ছাড়া কেউ বুকিংয়ের অবস্থা বদলাতে, মিস্ত্রি অনুমোদন দিতে বা সেটিংস বদলাতে পারে না।</p>' +
    '</main></body></html>';
}

// ---------------------------------------------------------------------------
// Main router
// ---------------------------------------------------------------------------

const server = http.createServer(function (req, res) {
  (async function () {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      const query = url.searchParams;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
        });
        return res.end();
      }

      // Admin dashboard page.
      if (pathname === '/admin' || pathname === '/admin.html') {
        try {
          const html = fs.readFileSync(path.join(DIR, 'admin.html'), 'utf8');
          return sendHtml(res, 200, html);
        } catch (e) {
          return sendHtml(res, 500, '<h1>অ্যাডমিন পাতাটি পাওয়া যায়নি।</h1>');
        }
      }

      // Root status page.
      if (pathname === '/' && req.method === 'GET') {
        return sendHtml(res, 200, await statusPage());
      }

      // Health check (top level, not under /api).
      if (pathname === '/health' && req.method === 'GET') {
        return handleApi(req, res, ['health'], query);
      }

      // v7-model REST API.
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const seg = pathname.split('/').filter(Boolean).slice(1);
        return handleApi(req, res, seg, query);
      }

      // Firebase-compatible REST layer.
      if (pathname.endsWith('.json')) {
        return handleFirebase(req, res, pathname);
      }

      return sendJson(res, 404, { ok: false, error: 'এই ঠিকানাটি পাওয়া যায়নি।' });
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: e.message || 'সার্ভারে সমস্যা হয়েছে।' });
    }
  })().catch(function (e) {
    // A handler rejected without await (e.g. `return handleApi(...)`): without
    // this the process would die on an unhandled rejection. Answer 500
    // instead and keep the server alive.
    try { if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e && e.message) || 'সার্ভারে সমস্যা হয়েছে।' }); } catch (_) { /* ignore */ }
  });
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('FENI HOME SERVICE server running');
  console.log('Mode: ' + MODE + (MODE === 'firebase' ? ' (' + FIREBASE_URL + ')' : ' (db.json)'));
  console.log('Open: http://localhost:' + PORT + '/   Admin: http://localhost:' + PORT + '/admin');
  console.log('Paste into the app server-address box: http://<PC-IP>:' + PORT + '  (no trailing slash)');
});
