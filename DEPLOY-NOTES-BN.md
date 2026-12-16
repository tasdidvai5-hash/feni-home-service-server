# Render-এ FENI HOME SERVICE সার্ভার বসানো — ধাপে ধাপে (ফ্রি)

লক্ষ্য: PC বন্ধ থাকলেও সার্ভার চলবে। সার্ভার থাকবে Render-এ (ইন্টারনেটে), তথ্য থাকবে Firebase-এ।

> ⚠️ **আগে Firebase Rules ঠিক করতে হবে** — ধাপ ১ না করলে সার্ভার চলবে না (পরীক্ষায় দেখা গেছে: পুরনো Rules-এ সার্ভার বারবার বন্ধ হয়ে যায়)।

---

## ধাপ ১ — Firebase Rules বদলানো (সবচেয়ে জরুরি)

১. Chrome-এ যাও: https://console.firebase.google.com
২. প্রজেক্ট খুলো: **feni-home-service**
৩. বামে **Build → Realtime Database** চাপো
৪. উপরে **Rules** ট্যাব চাপো
৫. ওখানকার পুরনো লেখা সব মুছে এই ফাইলের লেখাটা বসাও:
   `server/render-deploy/firebase-rules-fixed.json`
   (একই লেখা `firebase/database.rules.json`-এও রাখা আছে)
৬. **Publish** চাপো

**কী বদলেছে:** settings ও services-এ লেখার অনুমতি, bookings-এর তালিকা পড়ার অনুমতি, areas / joiners / auditLogs-এর অনুমতি। এগুলো ছাড়া সার্ভার বুকিং দেখতে পায় না, অ্যাডমিন লগইন হয় না, সেটিংস বদলানো যায় না।

> 🔒 সত্যি কথা: এই Rules-এ ডাটাবেজের ঠিকানা জানা থাকলে যে কেউ তথ্য পড়তে/লিখতে পারে — এটা এই প্রজেক্টের শুরুর দিকের নিয়ম (v7/v8 অ্যাপও এভাবেই চলে)। তাই অ্যাডমিন পাসওয়ার্ড শক্ত রাখা হয়েছে (ধাপ ৩)। পরে Firebase Auth বসালে এটা শক্ত করা যাবে (Phase 2)।

---

## ধাপ ২ — কোড GitHub-এ তোলা

Render কোড GitHub থেকে নেয়। GitHub অ্যাকাউন্ট না থাকলে আগে বানাতে হবে (github.com → Sign up, ফ্রি)।

১. https://github.com/new খুলো
২. Repository name: `feni-home-service-server`
৩. **Public** বেছে নাও, **Create repository** চাপো
৪. নতুন পাতায় **uploading an existing file** লেখায় চাপো
৫. এই ফোল্ডারের সব ফাইল টেনে ছাড়ো (drag & drop):
   `server/render-deploy/` — server.js, admin.html, test.js, package.json, render.yaml, README-BN.md, TESTS.md, .gitignore
   ⚠️ **ADMIN-PASSWORD.txt তুলো না** — ওটা শুধু তোমার কাছে থাকবে।
৬. নিচে **Commit changes** চাপো

*(PC-তে git থাকলে কমান্ডেও করা যায় — তবে ওয়েবসাইটে তোলাই সহজ।)*

---

## ধাপ ৩ — Render-এ সার্ভিস বানানো

১. https://render.com খুলো → **Get Started** → **GitHub** দিয়ে সাইন আপ/লগইন করো
২. Dashboard-এ **New + → Web Service** চাপো
৩. **feni-home-service-server** রিপোজিটরি বেছে নাও → **Connect**
৪. এই ঘরগুলো ঠিক করো:
   - Name: `feni-home-service`
   - Region: **Singapore**
   - Branch: main
   - Build Command: `npm install`
   - Start Command: `node server.js`
   - Instance Type: **Free**
৫. **Environment Variables**-এ এই দুটো বসাও (তৃতীয়টা নিজে থেকে হবে):
   - `FHS_FIREBASE_URL` = `https://feni-home-service-default-rtdb.asia-southeast1.firebasedatabase.app`
   - `FHS_ADMIN_PASSWORD` = `rJIPrXhBYEJASY3x` (ADMIN-PASSWORD.txt-এও আছে)
   - `FHS_SECRET` — Render নিজে বানাবে (render.yaml-এ `generateValue: true` আছে)
   - `PORT` — কিছু বসাতে হবে না, Render নিজে দেয়
৬. **Create Web Service** চাপো — Deploy শুরু হবে (২–৩ মিনিট লাগে)
৭. Deploy শেষ হলে উপরে ঠিকানা দেখাবে, যেমন:
   `https://feni-home-service.onrender.com`

---

## ধাপ ৪ — অ্যাপে নতুন ঠিকানা বসানো

১. Render-এর ঠিকানাটা কপি করো (শেষে `/` থাকলে বাদ দাও)
২. ফোনে FENI অ্যাপ খুলো → **প্রোফাইল → সার্ভারের ঠিকানা**
৩. `https://feni-home-service.onrender.com` বসিয়ে **সংরক্ষণ করুন** চাপো
৪. হোম পাতায় "সার্ভারে সংযোগ হয়নি" লেখা চলে যাবে

**এবার থেকে PC বন্ধ থাকলেও চলবে**, আর ঠিকানা বদলাবে না। PC-র সার্ভার আর লাগবে না (চাইলে বন্ধ করে দিতে পারো)।

---

## ধাপ ৫ — অ্যাডমিন প্যানেল পরীক্ষা

১. Chrome-এ যাও: `https://feni-home-service.onrender.com/admin`
২. পাসওয়ার্ড: `rJIPrXhBYEJASY3x`
৩. ঢুকে প্রথমেই **পাসওয়ার্ড বদলে** নিজের পছন্দেরটা বসাও (অ্যাডমিন প্যানেলেই বদলানোর জায়গা আছে)
৪. অ্যাপ থেকে একটা **টেস্ট বুকিং** দাও → অ্যাডমিন প্যানেলে বুকিংটা দেখা গেলে সব ঠিক আছে

---

## ⚠️ ফ্রি প্ল্যানের একটা সীমা (জেনে রাখো)

Render ফ্রি সার্ভার **১৫ মিনিট কেউ না ব্যবহার করলে ঘুমিয়ে যায়**। ঘুম থেকে উঠতে প্রথমবার **৩০–৬০ সেকেন্ড** লাগে। অ্যাপ ৬ সেকেন্ডের বেশি অপেক্ষা করে না, তাই ঘুম থেকে ওঠার প্রথম চেষ্টাটা ব্যর্থ হতে পারে — **একবার আবার চেষ্টা করলেই হবে**, তারপর সার্ভার জেগে থাকবে যতক্ষণ ব্যবহার হচ্ছে। এটা ফ্রি প্ল্যানের নিয়ম; টাকা দিয়ে নিলে (প্রায় $7/মাস) ঘুমায় না।

---

## Env var-গুলোর তালিকা (টেকনিক্যাল)

| নাম | কোথা থেকে | কাজ |
|---|---|---|
| `FHS_FIREBASE_URL` | render.yaml-এ বসানো আছে | Firebase মোড চালু করে (না থাকলে লোকাল db.json মোড) |
| `FHS_ADMIN_PASSWORD` | ড্যাশবোর্ডে বসাতে হবে | প্রথম অ্যাডমিন লগইনের পাসওয়ার্ড (hash Firebase settings-এ জমা হয়) |
| `FHS_SECRET` | Render নিজে বানায় | লগইন টোকেনের গোপন চাবি (বদলালে সবাইকে আবার লগইন করতে হয়) |
| `PORT` | Render নিজে দেয় | সার্ভার কোন পোর্টে চলবে |

## কোডে কী বদলানো হয়েছে (v1.4.1-এর সাথে, server.js)

1. `FHS_ADMIN_PASSWORD` env — না থাকলে আগের `admin123` (ধাপ ৩-এ বসানো হয়)।
2. `FHS_SECRET` env — না থাকলে আগের মতো `server-secret.txt` ফাইল।
3. `getAreas()` — Firebase পড়তে/লিখতে না পারলে ভেতরের এলাকার তালিকা দিয়ে কাজ চালায় (আগে সার্ভার বন্ধ হয়ে যেত)।
4. Request handler-এ `.catch` — কোনো API ভুল করলেও সার্ভার বন্ধ হয় না, 500 উত্তর দিয়ে বেঁচে থাকে (আগে unhandled rejection-এ প্রসেস মারা যেত)।
5. `package.json` যোগ করা হয়েছে (Render-এর Node পরিবেশের জন্য), `render.yaml` ব্লুপ্রিন্ট যোগ করা হয়েছে।

পরীক্ষা: `node test.js` → **127 passed, 0 failed** (আগের মতোই)।
