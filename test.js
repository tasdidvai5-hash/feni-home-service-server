// FENI HOME SERVICE server — local test runner (local-file mode ONLY).
// Never sets FHS_FIREBASE_URL, so the real Firebase database is untouched.
// Usage: node test.js
// Spawns server.js on port 18081 with a throwaway db/secret in /tmp, runs
// every endpoint check, prints PASS/FAIL lines, exits 0 only if all pass.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 18081;
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fhs-server-test-'));
const DB = path.join(TMP, 'db.json');
const SECRET = path.join(TMP, 'secret.txt');

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; failures.push(name); console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

async function req(p, method, body, token) {
  const opt = { method: method || 'GET', headers: { 'Content-Type': 'application/json' } };
  if (token) opt.headers['Authorization'] = 'Bearer ' + token;
  if (body !== undefined) opt.body = JSON.stringify(body);
  const res = await fetch(BASE + p, opt);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* HTML page */ }
  return { status: res.status, json: json, text: text };
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await req('/health');
      if (r.status === 200 && r.json && r.json.ok) return true;
    } catch (e) {}
    await sleep(250);
  }
  return false;
}

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, {
      FHS_PORT: String(PORT), FHS_DB_FILE: DB, FHS_SECRET_FILE: SECRET
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', function (d) { serverLog += d.toString(); });
  child.stderr.on('data', function (d) { serverLog += d.toString(); });

  try {
    check('server starts and /health answers', await waitHealth(), serverLog.slice(-500));

    // Root page identifies the server.
    const root = await req('/');
    check('GET / identifies FENI HOME SERVICE server', root.status === 200 && root.text.includes('FENI HOME SERVICE') && root.text.includes('সার্ভার চালু আছে'));
    check('GET / lists endpoints', root.text.includes('/api/bookings') && root.text.includes('/admin'));

    const health = await req('/health');
    check('health mode is local (real Firebase untouched)', health.json && health.json.mode === 'local');
    check('health reports counts object', health.json && health.json.counts && typeof health.json.counts.bookings === 'number');

    // Services.
    const svc = await req('/api/services');
    check('GET /api/services returns 11 services', svc.json && svc.json.services && svc.json.services.length === 11, JSON.stringify(svc.json).slice(0, 200));
    check('services include plumbing + ac', svc.json && svc.json.services.some(function (s) { return s.id === 'plumbing'; }) && svc.json.services.some(function (s) { return s.id === 'ac'; }));

    // Booking validation.
    const badBooking = await req('/api/bookings', 'POST', { name: '', phone: '01700000000', serviceId: 'plumbing', address: 'x' });
    check('booking without name rejected in Bangla', badBooking.status === 400 && /নাম/.test(badBooking.json.error || ''));
    const badPhone = await req('/api/bookings', 'POST', { name: 'করিম', phone: '123', serviceId: 'plumbing', address: 'x' });
    check('booking with bad phone rejected', badPhone.status === 400 && /ফোন/.test(badPhone.json.error || ''));

    // Create booking.
    const bk = await req('/api/bookings', 'POST', {
      customerName: 'করিম উদ্দিন', phone: '01712345678', serviceId: 'plumbing',
      serviceName: 'প্লাম্বিং ও স্যানিটারি', address: 'ফেনী সদর, মুনশিরহাট',
      upazila: 'ফেনী সদর', area: 'মুনশিরহাট', description: 'কলের পানি পড়ছে', visitDate: '2026-12-17'
    });
    check('create booking returns 201', bk.status === 201 && bk.json && bk.json.ok, JSON.stringify(bk.json).slice(0, 300));
    const bookingId = bk.json && bk.json.booking && bk.json.booking.id;
    check('booking id is FHS-YYMMDD-XXXX', /^FHS-\d{6}-\d{4}$/.test(bookingId || ''), bookingId);
    check('new booking status is নতুন বুকিং', bk.json.booking.status === 'নতুন বুকিং');

    // Read booking.
    const one = await req('/api/bookings/' + bookingId);
    check('GET /api/bookings/:id returns the booking', one.status === 200 && one.json.booking.id === bookingId);
    const wrongPhone = await req('/api/bookings/' + bookingId + '?phone=01899999999');
    check('booking with wrong phone is hidden (404)', wrongPhone.status === 404);
    const missing = await req('/api/bookings/FHS-000000-0000');
    check('missing booking is 404', missing.status === 404);

    // Admin list without token is rejected.
    const noAuthList = await req('/api/bookings');
    check('GET /api/bookings without token is 401', noAuthList.status === 401);

    // Admin login.
    const badAdmin = await req('/api/admin/login', 'POST', { password: 'wrong' });
    check('admin login with wrong password rejected', badAdmin.status === 401);
    const admin = await req('/api/admin/login', 'POST', { password: 'admin123' });
    check('admin login with admin123 works', admin.status === 200 && !!admin.json.token);
    const adminToken = admin.json.token;
    check('admin token is not the password', adminToken !== 'admin123' && adminToken.length > 20);

    // Admin list with token.
    const list = await req('/api/bookings', 'GET', undefined, adminToken);
    check('created booking appears in admin list', list.json && list.json.bookings.some(function (b) { return b.id === bookingId; }));

    // Customer register + login.
    const reg = await req('/api/customers/register', 'POST', { name: 'করিম উদ্দিন', phone: '01712345678', password: 'rahim123' });
    check('customer register upgrades guest record', reg.status === 201 && reg.json.ok);
    check('register response has no passwordHash', !JSON.stringify(reg.json).includes('passwordHash'));
    const dup = await req('/api/customers/register', 'POST', { name: 'করিম', phone: '01712345678', password: 'rahim123' });
    check('duplicate customer register rejected', dup.status === 400);
    const badCust = await req('/api/customers/login', 'POST', { phone: '01712345678', password: 'nope123' });
    check('customer login with wrong password rejected', badCust.status === 401);
    const cust = await req('/api/customers/login', 'POST', { phone: '01712345678', password: 'rahim123' });
    check('customer login works', cust.status === 200 && cust.json.customer && cust.json.customer.name === 'করিম উদ্দিন');
    check('customer login response has no passwordHash', !JSON.stringify(cust.json).includes('passwordHash'));

    // Technician apply -> login refused -> admin approve -> login works.
    const apply = await req('/api/technicians', 'POST', {
      name: 'সেলিম মিস্ত্রি', phone: '01987654321', password: 'selim123',
      skills: ['প্লাম্বিং'], upazila: 'ফেনী সদর', experience: 5
    });
    check('technician apply returns pending', apply.status === 201 && apply.json.technician.status === 'pending');
    const techId = apply.json.id;
    check('apply response has no passwordHash', !JSON.stringify(apply.json).includes('passwordHash'));
    const techEarly = await req('/api/technicians/login', 'POST', { phone: '01987654321', password: 'selim123' });
    check('technician cannot log in before approval', techEarly.status === 403);
    const approveNoAuth = await req('/api/technicians/' + techId, 'PATCH', { action: 'approve' });
    check('approve without admin token is 401', approveNoAuth.status === 401);
    const approve = await req('/api/technicians/' + techId, 'PATCH', { action: 'approve' }, adminToken);
    check('admin approve works', approve.status === 200 && approve.json.technician.status === 'approved');
    const techBad = await req('/api/technicians/login', 'POST', { phone: '01987654321', password: 'wrongpw' });
    check('technician login with wrong password rejected', techBad.status === 401);
    const tech = await req('/api/technicians/login', 'POST', { phone: '01987654321', password: 'selim123' });
    check('technician can log in after approval', tech.status === 200 && tech.json.technician.name === 'সেলিম মিস্ত্রি');
    check('technician login response has no passwordHash', !JSON.stringify(tech.json).includes('passwordHash'));
    const techList = await req('/api/technicians');
    check('public technician list has no passwordHash', !JSON.stringify(techList.json).includes('passwordHash'));

    // Booking status: admin only, assign + complete -> commission.
    const stNoAuth = await req('/api/bookings/' + bookingId + '/status', 'PATCH', { status: 'কাজ চলছে' });
    check('status change without token is 401', stNoAuth.status === 401);
    const stBad = await req('/api/bookings/' + bookingId + '/status', 'PATCH', { status: 'ভুল অবস্থা' }, adminToken);
    check('invalid status rejected', stBad.status === 400);
    const stAssign = await req('/api/bookings/' + bookingId + '/status', 'PATCH', { status: 'মিস্ত্রি নিয়োগ হয়েছে', technicianId: techId }, adminToken);
    check('admin assigns technician', stAssign.status === 200 && stAssign.json.booking.technicianName === 'সেলিম মিস্ত্রি');
    const stDone = await req('/api/bookings/' + bookingId + '/status', 'PATCH', { status: 'কাজ সম্পন্ন', laborPrice: 1000 }, adminToken);
    check('admin marks কাজ সম্পন্ন', stDone.status === 200 && stDone.json.booking.status === 'কাজ সম্পন্ন');
    const comm = await req('/api/commissions', 'GET', undefined, adminToken);
    check('commission created (10% of 1000 labour)', comm.json && comm.json.commissions.length === 1 && comm.json.commissions[0].amount === 100 && comm.json.totalDue === 100, JSON.stringify(comm.json).slice(0, 300));
    const commNoAuth = await req('/api/commissions');
    check('commissions without token is 401', commNoAuth.status === 401);
    // Second completion must not duplicate the commission.
    await req('/api/bookings/' + bookingId + '/status', 'PATCH', { status: 'কাজ চলছে' }, adminToken);
    await req('/api/bookings/' + bookingId + '/status', 'PATCH', { status: 'কাজ সম্পন্ন', laborPrice: 1000 }, adminToken);
    const comm2 = await req('/api/commissions', 'GET', undefined, adminToken);
    check('commission is not duplicated on re-complete', comm2.json.commissions.length === 1);

    // Settings.
    const settings = await req('/api/settings');
    check('GET /api/settings has no adminPasswordHash', !JSON.stringify(settings.json).includes('adminPasswordHash'));
    check('settings include hotline + commission 10', settings.json && settings.json.settings && settings.json.settings.commission.value === 10 && 'hotline' in settings.json.settings);
    const setNoAuth = await req('/api/settings', 'PUT', { hotline: '01811111111' });
    check('settings update without token is 401', setNoAuth.status === 401);
    const setOk = await req('/api/settings', 'PUT', {
      hotline: '01811111111', contact: { phone: '01811111111', whatsapp: '01811111111' },
      entryAd: { title: 'ঈদ অফার!', text: 'সব সার্ভিসে ছাড় চলছে।', image: '' }
    }, adminToken);
    check('admin updates settings', setOk.status === 200 && setOk.json.settings.hotline === '01811111111');
    const settings2 = await req('/api/settings');
    check('hotline + entry ad persist', settings2.json.settings.hotline === '01811111111' && settings2.json.settings.entryAd.title === 'ঈদ অফার!');

    // Complaints.
    const cpl = await req('/api/complaints', 'POST', { bookingId: bookingId, phone: '01712345678', name: 'করিম উদ্দিন', text: 'মিস্ত্রি দেরি করেছেন।' });
    check('complaint created', cpl.status === 201 && cpl.json.complaint.status === 'নতুন');
    const cplListNoAuth = await req('/api/complaints');
    check('complaint list without token is 401', cplListNoAuth.status === 401);
    const cplList = await req('/api/complaints', 'GET', undefined, adminToken);
    check('complaint appears in admin list', cplList.json.complaints.length === 1);

    // Joiners (admin only).
    const joinNoAuth = await req('/api/joiners');
    check('joiners without token is 401', joinNoAuth.status === 401);
    const join = await req('/api/joiners', 'GET', undefined, adminToken);
    check('joiners list has customer + technician', join.json && join.json.joiners.length >= 2);

    // Anti-spam: 3 bookings per phone per hour.
    for (let i = 0; i < 2; i++) {
      await req('/api/bookings', 'POST', { customerName: 'করিম উদ্দিন', phone: '01712345678', serviceId: 'ac', address: 'ফেনী সদর' });
    }
    const fourth = await req('/api/bookings', 'POST', { customerName: 'করিম উদ্দিন', phone: '01712345678', serviceId: 'ac', address: 'ফেনী সদর' });
    check('4th booking in one hour rejected (max 3)', fourth.status === 429);

    // Admin password change.
    const pwChange = await req('/api/admin/change-password', 'POST', { oldPassword: 'admin123', newPassword: 'notun-pass-1' }, adminToken);
    check('admin password change works', pwChange.status === 200 && pwChange.json.ok);
    const oldLogin = await req('/api/admin/login', 'POST', { password: 'admin123' });
    check('old admin password no longer works', oldLogin.status === 401);
    const newLogin = await req('/api/admin/login', 'POST', { password: 'notun-pass-1' });
    check('new admin password works', newLogin.status === 200 && !!newLogin.json.token);

    // ---- Firebase-compatible layer ----
    const fbList = await req('/bookings.json');
    check('GET /bookings.json returns Firebase shape', fbList.json && typeof fbList.json === 'object' && fbList.json[bookingId] && fbList.json[bookingId].status === 'কাজ সম্পন্ন');
    const fbOne = await req('/bookings/' + bookingId + '.json');
    check('GET /bookings/:id.json returns the booking', fbOne.json && fbOne.json.id === bookingId);
    const fbMissing = await req('/bookings/FHS-000000-0000.json');
    check('Firebase GET of missing key returns null', fbMissing.json === null);
    const fbTech = await req('/technicians.json');
    check('GET /technicians.json has no passwordHash', !JSON.stringify(fbTech.json).includes('passwordHash'));
    const fbSettings = await req('/settings.json');
    check('GET /settings.json has no adminPasswordHash', !JSON.stringify(fbSettings.json).includes('adminPasswordHash'));
    const fbRoot = await req('/.json');
    check('GET /.json returns whole db with bookings', fbRoot.json && fbRoot.json.bookings && fbRoot.json.bookings[bookingId]);
    check('GET /.json has no passwordHash anywhere', !JSON.stringify(fbRoot.json).includes('passwordHash') && !JSON.stringify(fbRoot.json).includes('adminPasswordHash'));
    const fbPost = await req('/complaints.json', 'POST', { bookingId: bookingId, phone: '01712345678', name: 'করিম', text: 'Firebase আকারে অভিযোগ।', status: 'নতুন', createdAt: new Date().toISOString() });
    check('POST /complaints.json returns {name}', fbPost.json && typeof fbPost.json.name === 'string');
    const fbPatch = await req('/settings.json', 'PATCH', { hotline: '01922222222' });
    check('PATCH /settings.json works', fbPatch.json && fbPatch.json.hotline === '01922222222');
    const fbPut = await req('/notices.json', 'PUT', { n1: { text: 'পরীক্ষামূলক নোটিশ', at: '2026-12-16' } });
    check('PUT /notices.json works', fbPut.json && fbPut.json.n1 && fbPut.json.n1.text === 'পরীক্ষামূলক নোটিশ');
    const fbBad = await req('/nope.json');
    check('unknown Firebase collection is 404', fbBad.status === 404);

    // Admin dashboard page serves.
    const adminPage = await req('/admin');
    check('GET /admin serves the dashboard', adminPage.status === 200 && adminPage.text.includes('অ্যাডমিন') && adminPage.text.includes('গ্রহণ করুন'));

    // Unknown route.
    const unk = await req('/api/nope');
    check('unknown API route is 404', unk.status === 404);

    // ---- Video-app protocol (v1.3/v1.4, app.js) ----
    const appCfg = await req('/api/public/config');
    check('app config returns 11 services in app shape', appCfg.status === 200 && appCfg.json && appCfg.json.services && appCfg.json.services.length === 11 && appCfg.json.services[0].price !== undefined && 'inspection_required' in appCfg.json.services[0] && 'inspection_fee' in appCfg.json.services[0], JSON.stringify(appCfg.json).slice(0, 200));
    check('app config has areas + settings + payment', appCfg.json && appCfg.json.areas && appCfg.json.areas.length >= 6 && appCfg.json.settings && 'banner_text' in appCfg.json.settings && appCfg.json.payment && appCfg.json.payment.online_configured === false);
    check('error responses carry message field', badBooking.json && typeof badBooking.json.message === 'string' && badBooking.json.message.length > 0);

    // Booking with the app's exact snake_case fields.
    const appBk = await req('/api/bookings', 'POST', {
      name: 'আব্দুল করিম', phone: '01611111111', address: 'ফেনী সদর, মুন্সীরহাট',
      district: 'ফেনী', upazila: 'ফেনী সদর', area: 'মুন্সীরহাট',
      service_id: 'wiring', description: 'ঘরের ওয়্যারিং বদলাতে হবে',
      visit_date: '2026-12-17', payment_preference: 'cash', inspection_consent: true
    });
    check('app booking (snake_case) returns 201 with message', appBk.status === 201 && appBk.json && appBk.json.ok && typeof appBk.json.message === 'string', JSON.stringify(appBk.json).slice(0, 300));
    const appBid = appBk.json && appBk.json.booking && appBk.json.booking.id;
    check('app booking has service_name + inspection fee 300', appBk.json.booking.service_name && appBk.json.booking.inspection_fee === 300 && appBk.json.booking.visit_date === '2026-12-17', JSON.stringify(appBk.json.booking).slice(0, 300));
    const appTrack = await req('/api/bookings/track?id=' + appBid + '&phone=01611111111');
    check('app track returns the booking', appTrack.status === 200 && appTrack.json.booking.id === appBid && appTrack.json.booking.customer_name === 'আব্দুল করিম');
    const appTrackBad = await req('/api/bookings/track?id=' + appBid + '&phone=01699999999');
    check('app track with wrong phone is 404', appTrackBad.status === 404);

    // Unified auth login (technician + admin).
    const appTechLogin = await req('/api/auth/login', 'POST', { phone: '01987654321', password: 'selim123' });
    check('app auth login works for technician', appTechLogin.status === 200 && appTechLogin.json.user && appTechLogin.json.user.role === 'technician' && !!appTechLogin.json.token, JSON.stringify(appTechLogin.json).slice(0, 200));
    const appTechToken = appTechLogin.json.token;
    const appAdminLogin = await req('/api/auth/login', 'POST', { phone: '01700000000', password: 'notun-pass-1' });
    check('app auth login works for admin', appAdminLogin.status === 200 && appAdminLogin.json.user && appAdminLogin.json.user.role === 'admin');
    const appAuthBad = await req('/api/auth/login', 'POST', { phone: '01987654321', password: 'wrongpw' });
    check('app auth login with wrong password is 401', appAuthBad.status === 401);

    // Admin assigns the technician (v7 endpoint), then offer flow.
    const appAssign = await req('/api/bookings/' + appBid + '/status', 'PATCH', { status: 'মিস্ত্রি নিয়োগ হয়েছে', technicianId: techId }, adminToken);
    check('admin assigns tech to app booking', appAssign.status === 200 && appAssign.json.booking.technicianId === techId);
    const appOfferBad = await req('/api/bookings/' + appBid + '/offers', 'POST', { phone: '01611111111', amount: 0 });
    check('offer with bad amount rejected', appOfferBad.status === 400);
    const appOffer = await req('/api/bookings/' + appBid + '/offers', 'POST', { amount: 900 }, appTechToken);
    check('technician sends offer', appOffer.status === 201 && appOffer.json.offer && appOffer.json.offer.actor_type === 'technician', JSON.stringify(appOffer.json).slice(0, 200));
    const appOfferId = appOffer.json.offer.id;
    const appAccept = await req('/api/bookings/' + appBid + '/offers/' + appOfferId + '/respond', 'POST', { phone: '01611111111', action: 'accept' });
    check('customer accepts technician offer', appAccept.status === 200 && /গৃহীত/.test(appAccept.json.message || ''));
    const appTrack2 = await req('/api/bookings/track?id=' + appBid + '&phone=01611111111');
    check('accepted offer sets final labour 900', appTrack2.json.booking.final_labor_price === 900);
    const appCustOffer = await req('/api/bookings/' + appBid + '/offers', 'POST', { phone: '01611111111', amount: 800 });
    check('customer sends counter-offer', appCustOffer.status === 201);
    const appAcceptOwn = await req('/api/bookings/' + appBid + '/offers/' + appCustOffer.json.offer.id + '/respond', 'POST', { phone: '01611111111', action: 'accept' });
    check('customer cannot accept own offer', appAcceptOwn.status === 400);

    // Materials: add -> not counted -> approve -> counted.
    const appMat = await req('/api/bookings/' + appBid + '/materials', 'POST', { name: 'পাইপ', quantity: 2, unit_price: 150, supplier: 'দোকান', supplied_by: 'মিস্ত্রি' }, appTechToken);
    check('technician adds material (total 300)', appMat.status === 201 && appMat.json.material && appMat.json.material.total === 300, JSON.stringify(appMat.json).slice(0, 200));
    const appMatId = appMat.json.material.id;
    const appTrack3 = await req('/api/bookings/track?id=' + appBid + '&phone=01611111111');
    check('unapproved material does not count', appTrack3.json.booking.material_total === 0);
    const appMatOk = await req('/api/bookings/' + appBid + '/materials/' + appMatId + '/approve', 'POST', { phone: '01611111111' });
    check('customer approves material', appMatOk.status === 200);
    const appTrack4 = await req('/api/bookings/track?id=' + appBid + '&phone=01611111111');
    check('approved material counts, total = 900+300+300', appTrack4.json.booking.material_total === 300 && appTrack4.json.booking.total_payable === 1500, JSON.stringify(appTrack4.json.booking).slice(0, 200));

    // Cash confirm, complaint, refund (nested, app shape).
    const appCash = await req('/api/bookings/' + appBid + '/cash-confirm', 'POST', { phone: '01611111111' });
    check('cash confirm creates awaiting payment 1500', appCash.status === 201 && appCash.json.payment && appCash.json.payment.amount === 1500 && appCash.json.payment.status === 'awaiting_verification', JSON.stringify(appCash.json).slice(0, 200));
    const appCash2 = await req('/api/bookings/' + appBid + '/cash-confirm', 'POST', { phone: '01611111111' });
    check('duplicate cash confirm is harmless', appCash2.status === 200);
    const appTrack5 = await req('/api/bookings/track?id=' + appBid + '&phone=01611111111');
    check('track shows the cash payment', appTrack5.json.booking.payments && appTrack5.json.booking.payments.length === 1 && appTrack5.json.booking.payments[0].status === 'awaiting_verification');
    const appCpl = await req('/api/bookings/' + appBid + '/complaints', 'POST', { phone: '01611111111', type: 'দেরি', message: 'মিস্ত্রি দেরি করেছেন।' });
    check('nested complaint works', appCpl.status === 201 && /অভিযোগ/.test(appCpl.json.message || ''));
    const appRfd = await req('/api/bookings/' + appBid + '/refunds', 'POST', { phone: '01611111111', amount: 100, reason: 'কাজ পছন্দ হয়নি।' });
    check('nested refund works', appRfd.status === 201 && /ফেরত/.test(appRfd.json.message || ''));
    const appRfdId = appRfd.json.refund.id;
    const appCplId = appCpl.json.complaint.id;

    // Technician register via the app endpoint, then admin approve.
    const appReg = await req('/api/auth/register-technician', 'POST', {
      name: 'রহিম মিস্ত্রি', phone: '01822222222', address: 'ফেনী সদর',
      skills: 'প্লাম্বিং', categories: ['প্লাম্বিং ও স্যানিটারি'], experience: '৩ বছর', password: 'rahim1234'
    });
    check('app technician register returns 201', appReg.status === 201 && /আবেদন/.test(appReg.json.message || ''), JSON.stringify(appReg.json).slice(0, 200));
    const appRegEarly = await req('/api/auth/login', 'POST', { phone: '01822222222', password: 'rahim1234' });
    check('new applicant cannot log in before approval', appRegEarly.status === 403);
    const appTechList = await req('/api/technicians');
    const appNewTech = appTechList.json.technicians.find(function (t) { return t.phone === '01822222222'; });
    check('new applicant is pending in list', appNewTech && appNewTech.status === 'pending');

    // Technician dashboard + status flow + commission.
    const appTechDash = await req('/api/technician/dashboard', 'GET', undefined, appTechToken);
    check('technician dashboard lists assigned booking', appTechDash.status === 200 && appTechDash.json.bookings && appTechDash.json.bookings.some(function (b) { return b.id === appBid; }));
    const appTechStart = await req('/api/technician/bookings/' + appBid + '/status', 'POST', { status: 'কাজ চলছে' }, appTechToken);
    check('technician starts work', appTechStart.status === 200);
    const appTechDone = await req('/api/technician/bookings/' + appBid + '/status', 'POST', { status: 'কাজ সম্পন্ন' }, appTechToken);
    check('technician completes work', appTechDone.status === 200);
    const appComm = await req('/api/commissions', 'GET', undefined, adminToken);
    check('commission 90 created for 900 labour', appComm.json && appComm.json.commissions.length === 2 && appComm.json.commissions.some(function (c) { return c.amount === 90; }), JSON.stringify(appComm.json).slice(0, 200));
    const appCommPay = await req('/api/technician/commission-payment', 'POST', { amount: 90, method: 'bkash', transaction_id: 'TRX123' }, appTechToken);
    check('technician requests commission verification', appCommPay.status === 201 && appCommPay.json.payment && appCommPay.json.payment.status === 'awaiting_verification');

    // Admin dashboard (app shape) + admin CRUD.
    const appDash = await req('/api/admin/dashboard', 'GET', undefined, adminToken);
    check('admin dashboard has stats + lists', appDash.status === 200 && appDash.json.stats && appDash.json.stats.bookings >= 2 && appDash.json.technicians.length >= 2 && appDash.json.services.length === 11 && appDash.json.areas.length >= 9 && appDash.json.settings && appDash.json.settings.commission_type === 'percent', JSON.stringify(appDash.json.stats));
    check('admin dashboard sees pending technician', appDash.json.stats.pending_technicians >= 1);
    const appCommPayRec = appDash.json.payments.find(function (p) { return p.reference && p.reference.indexOf('COMM-') === 0; });
    check('admin dashboard lists commission payment awaiting', appCommPayRec && appCommPayRec.status === 'awaiting_verification');
    const appVerify = await req('/api/admin/payments/' + appCommPayRec.id + '/verify', 'POST', { result: 'approve', note: 'মিলেছে' }, adminToken);
    check('admin verifies commission payment', appVerify.status === 200);
    const appTechDash2 = await req('/api/technician/dashboard', 'GET', undefined, appTechToken);
    const appPaidTotal = appTechDash2.json.commissions.reduce(function (s, c) { return s + (Number(c.paid_amount) || 0); }, 0);
    check('verified commission payment applies (90 paid, oldest due first)', appPaidTotal === 90, JSON.stringify(appTechDash2.json.commissions));

    const appBk2 = await req('/api/bookings', 'POST', {
      name: 'সালমা', phone: '01633333333', address: 'ফেনী সদর',
      service_id: 'plumbing', description: 'কল মেরামত'
    });
    const appBid2 = appBk2.json.booking.id;
    const appAdmAssign = await req('/api/admin/bookings/' + appBid2, 'PATCH', { technician_id: techId }, adminToken);
    check('admin app-endpoint assigns technician', appAdmAssign.status === 200 && appAdmAssign.json.booking.technician && appAdmAssign.json.booking.technician.name === 'সেলিম মিস্ত্রি');
    const appAdmStatus = await req('/api/admin/bookings/' + appBid2, 'PATCH', { status: 'কাজ চলছে' }, adminToken);
    check('admin app-endpoint changes status', appAdmStatus.status === 200 && appAdmStatus.json.booking.status === 'কাজ চলছে');
    const appAdmWaive = await req('/api/admin/bookings/' + appBid2, 'PATCH', { inspection_waived: true }, adminToken);
    check('admin app-endpoint waives inspection fee', appAdmWaive.status === 200 && appAdmWaive.json.booking.inspection_waived === true);
    const appAdmNoAuth = await req('/api/admin/dashboard');
    check('admin dashboard without token is 401', appAdmNoAuth.status === 401);

    const appApproveTech = await req('/api/admin/technicians/' + appNewTech.id, 'PATCH', { status: 'approved' }, adminToken);
    check('admin app-endpoint approves technician', appApproveTech.status === 200 && appApproveTech.json.technician.status === 'approved');
    const appNewLogin = await req('/api/auth/login', 'POST', { phone: '01822222222', password: 'rahim1234' });
    check('approved applicant can log in via app auth', appNewLogin.status === 200 && appNewLogin.json.user.role === 'technician');

    const appSvcAdd = await req('/api/admin/services', 'POST', { name: 'পরীক্ষা সেবা', description: 'পরীক্ষা', price: 100 }, adminToken);
    check('admin adds a service', appSvcAdd.status === 201 && appSvcAdd.json.service && appSvcAdd.json.service.price === 100);
    const appSvcId = appSvcAdd.json.service.id;
    const appSvcEdit = await req('/api/admin/services/' + appSvcId, 'PATCH', { price: 150 }, adminToken);
    check('admin edits a service', appSvcEdit.status === 200 && appSvcEdit.json.service.price === 150);
    const appSvcDel = await req('/api/admin/services/' + appSvcId, 'DELETE', undefined, adminToken);
    check('admin deletes a service', appSvcDel.status === 200);
    const appCfg2 = await req('/api/public/config');
    check('service count back to 11 after delete', appCfg2.json.services.length === 11);

    const appAreaAdd = await req('/api/admin/areas', 'POST', { name: 'পরীক্ষা এলাকা' }, adminToken);
    check('admin adds an area', appAreaAdd.status === 201 && appAreaAdd.json.area && appAreaAdd.json.area.name === 'পরীক্ষা এলাকা');
    const appAreaEdit = await req('/api/admin/areas/' + appAreaAdd.json.area.id, 'PATCH', { active: false }, adminToken);
    check('admin deactivates an area', appAreaEdit.status === 200 && appAreaEdit.json.area.active === false);

    const appSetPatch = await req('/api/admin/settings', 'PATCH', { contact_phone: '01899999999', notice: 'পরীক্ষা নোটিশ', banner_text: 'পরীক্ষা ব্যানার' }, adminToken);
    check('admin app-endpoint updates settings', appSetPatch.status === 200);
    const appCfg3 = await req('/api/public/config');
    check('config reflects new contact + notice + banner', appCfg3.json.settings.contact_phone === '01899999999' && appCfg3.json.settings.notice === 'পরীক্ষা নোটিশ' && appCfg3.json.settings.banner_text === 'পরীক্ষা ব্যানার');

    const appRfdOk = await req('/api/admin/refunds/' + appRfdId, 'PATCH', { status: 'approved' }, adminToken);
    check('admin approves refund', appRfdOk.status === 200);
    const appCplOk = await req('/api/admin/complaints/' + appCplId, 'PATCH', { status: 'resolved' }, adminToken);
    check('admin resolves complaint', appCplOk.status === 200);

    const appPayInit = await req('/api/payments/online/initiate', 'POST', { booking_id: appBid, phone: '01611111111' });
    check('online initiate is refused in Bangla (not configured)', appPayInit.status === 400 && /অনলাইন পেমেন্ট/.test(appPayInit.json.message || ''));

    const appLogout = await req('/api/auth/logout', 'POST', {});
    check('app logout works', appLogout.status === 200);

    // Large body: booking with a ~2MB photo (app allows 3 x 1.5MB).
    const bigPhoto = 'data:image/jpeg;base64,' + 'A'.repeat(2 * 1024 * 1024);
    const appBig = await req('/api/bookings', 'POST', {
      name: 'ছবিসহ গ্রাহক', phone: '01644444444', address: 'ফেনী সদর',
      service_id: 'plumbing', description: 'ছবি দেখুন', photos: [bigPhoto]
    });
    check('booking with 2MB photo accepted', appBig.status === 201 && appBig.json.booking && appBig.json.booking.id, 'status=' + appBig.status);
  } finally {
    child.kill();
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed.');
  if (fail) { console.log('Failed: ' + failures.join(', ')); process.exit(1); }
  fs.rmSync(TMP, { recursive: true, force: true });
}

main().catch(function (e) { console.error(e); process.exit(1); });
