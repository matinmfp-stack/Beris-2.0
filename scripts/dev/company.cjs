// Fills an EMPTY throwaway database with a made-up company of a chosen kind. The same data on every run.
// Fictional data only; never run it on a real database. Start the server with scripts/dev/serve.sh.
//   PORT=3501 PROFILE=distributor node scripts/dev/company.cjs
// PROFILE  distributor  500 goods in 12 groups, 300 parties, 3 warehouses, 8 roles, old cheap and new dear purchases
//          solo         one person, 40 goods, 30 parties, one warehouse
//          service      15 services and no stock, 40 customers
// Owner: 09120000001 / Test-12345. The other roles are 09120000002 and up, with the same password.
const A = 'http://127.0.0.1:' + (process.env.PORT || 3501);
const PROFILE = process.env.PROFILE || 'distributor';

// The same "random" numbers on every run.
let seed = 20270101;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (list) => list[int(0, list.length - 1)];
const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

let calls = 0;
const failures = [];
const J = async (u, m, b, t) => {
  const r = await fetch(A + u, {
    method: m,
    headers: {
      'Content-Type': 'application/json',
      ...(t ? { Authorization: 'Bearer ' + t } : {}),
      'Idempotency-Key': `company-${PROFILE}-${++calls}-${Date.now()}`,
    },
    body: b && JSON.stringify(b),
  });
  let j = {};
  try {
    j = await r.json();
  } catch {}
  if (r.status >= 400) failures.push(`${m} ${u} ${r.status} ${JSON.stringify(j).slice(0, 160)}`);
  return j;
};
// A few requests at a time: quick, and the order of the results stays the order of the list.
const inBatches = async (list, size, work) => {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(...(await Promise.all(list.slice(i, i + size).map(work))));
  return out;
};

const WORDS = [
  'بامداد', 'کوهپایه', 'نوبر', 'پرنیا', 'آوند', 'سروناز', 'مهتاب', 'نسیم', 'باران', 'آفتاب', 'ستاره', 'کیهان', 'البرز', 'دماوند',
  'سپیدار', 'نارون', 'چنار', 'بنفشه', 'نرگس', 'لاله', 'شقایق', 'یاس', 'ارغوان', 'صنوبر', 'زاگرس', 'کارون', 'اروند', 'خزر', 'کویر',
  'سهند', 'سبلان', 'تفتان', 'الوند', 'بینالود', 'دنا', 'هامون', 'کرخه', 'ارس', 'اترک', 'پردیس', 'بوستان', 'گلزار', 'نگار', 'ترنج',
  'زرین', 'سیمین', 'فیروزه', 'مروارید', 'یاقوت', 'زمرد',
];
const BRANDS = ['سروناز', 'بامداد', 'کوهپایه'];
// group, unit, goods, sizes with their weight in the price, price of the smallest size in toman
const GROUPS = [
  ['روغن', 'عدد', ['روغن آفتابگردان', 'روغن سرخ‌کردنی', 'روغن کنجد', 'روغن زیتون', 'روغن ذرت', 'روغن کانولا', 'روغن جامد'], [['۸۱۰ گرم', 1], ['۱٫۵ لیتر', 1.8]], 95000],
  ['برنج', 'کیسه', ['برنج طارم', 'برنج هاشمی', 'برنج دودی', 'برنج دم‌سیاه', 'برنج قهوه‌ای', 'برنج نیم‌دانه', 'برنج عنبربو'], [['۵ کیلو', 1], ['۱۰ کیلو', 1.95]], 720000],
  ['رب و کنسرو', 'عدد', ['رب گوجه', 'کنسرو ماهی', 'کنسرو لوبیا', 'کنسرو ذرت', 'کنسرو نخود', 'خیارشور', 'زیتون شور'], [['۴۰۰ گرم', 1], ['۸۰۰ گرم', 1.85]], 48000],
  ['ماکارونی و رشته', 'بسته', ['ماکارونی رشته‌ای', 'ماکارونی فرمی', 'لازانیا', 'رشته آش', 'رشته پلویی', 'ورمیشل', 'نودل'], [['۵۰۰ گرم', 1], ['۷۰۰ گرم', 1.35]], 32000],
  ['چای و قهوه', 'بسته', ['چای سیاه', 'چای سبز', 'چای کیسه‌ای', 'قهوه فوری', 'پودر قهوه', 'دمنوش بابونه', 'هات‌چاکلت'], [['۱۰۰ گرم', 1], ['۴۵۰ گرم', 3.9]], 85000],
  ['قند و شکر', 'بسته', ['شکر سفید', 'شکر قهوه‌ای', 'قند شکسته', 'قند حبه', 'نبات', 'پولکی', 'آب‌نبات'], [['۵۰۰ گرم', 1], ['۹۰۰ گرم', 1.75]], 38000],
  ['حبوبات', 'بسته', ['عدس', 'لپه', 'نخود', 'لوبیا قرمز', 'لوبیا چیتی', 'ماش', 'جو پرک'], [['۴۵۰ گرم', 1], ['۹۰۰ گرم', 1.9]], 62000],
  ['لبنیات ماندگار', 'عدد', ['شیر استریل', 'شیر کاکائو', 'خامه استریل', 'پنیر پیتزا', 'کشک مایع', 'دوغ', 'شیر خشک'], [['۲۰۰ میلی‌لیتر', 1], ['۱ لیتر', 3.6]], 18000],
  ['نوشیدنی', 'عدد', ['آب معدنی', 'آب‌میوه پرتقال', 'آب‌میوه انار', 'نوشابه', 'ماءالشعیر', 'شربت آلبالو', 'آبلیمو'], [['۳۰۰ میلی‌لیتر', 1], ['۱٫۵ لیتر', 2.7]], 14000],
  ['تنقلات', 'عدد', ['بیسکویت', 'ویفر', 'کیک صبحانه', 'چیپس', 'پفک', 'شکلات', 'آجیل مخلوط'], [['کوچک', 1], ['خانواده', 2.6]], 16000],
  ['شوینده', 'عدد', ['مایع ظرفشویی', 'پودر لباسشویی', 'مایع لباسشویی', 'سفیدکننده', 'شیشه‌پاک‌کن', 'جرم‌گیر', 'نرم‌کننده'], [['۱ لیتر', 1], ['۴ لیتر', 3.4]], 69000],
  ['بهداشتی', 'عدد', ['شامپو', 'صابون', 'خمیردندان', 'دستمال کاغذی', 'دستمال توالت', 'مایع دستشویی', 'پوشک'], [['معمولی', 1], ['بزرگ', 1.7]], 45000],
];
const SERVICES = [
  'نصب و راه‌اندازی', 'سرویس دوره‌ای', 'تعمیر در محل', 'بازدید فنی', 'مشاوره', 'آموزش', 'پشتیبانی ماهانه', 'حمل و تحویل',
  'طراحی', 'نقشه‌برداری', 'عیب‌یابی', 'تنظیم و کالیبره', 'تمدید قرارداد', 'ارزیابی', 'کار فوری',
];

const round = (toman) => Math.max(1000, Math.round(toman / 1000) * 1000);
function goods(count) {
  const out = [];
  for (const [category, unit, names, sizes, base] of GROUPS)
    for (const name of names)
      for (const brand of BRANDS)
        for (const [size, weight] of sizes) {
          const price = round(base * weight * (0.9 + 0.2 * rnd()) * (1 + names.indexOf(name) * 0.07));
          const cost = round(price * (0.76 + 0.1 * rnd()));
          out.push({ name: `${name} ${brand} ${size}`, category, brand, unit, price, cost });
        }
  // Spread over the groups, so a smaller company still sells a bit of everything.
  const step = out.length / Math.min(count, out.length);
  return Array.from({ length: Math.min(count, out.length) }, (_, i) => out[Math.floor(i * step)]);
}

const SIZES = {
  distributor: { goods: 500, customers: 200, suppliers: 80, both: 20, warehouses: ['انبار مرکزی', 'انبار شرق', 'فروشگاه'], staff: true, sales: 220 },
  solo: { goods: 40, customers: 24, suppliers: 6, both: 0, warehouses: ['انبار'], staff: false, sales: 30 },
  service: { goods: 0, customers: 40, suppliers: 0, both: 0, warehouses: ['دفتر'], staff: false, sales: 50 },
};

(async () => {
  const size = SIZES[PROFILE];
  if (!size) throw new Error('PROFILE is one of: ' + Object.keys(SIZES).join(', '));
  const started = Date.now();
  await J('/api/auth/register-business', 'POST', {
    businessName: { distributor: 'پخش نمونه آزمون', solo: 'فروشگاه نمونه آزمون', service: 'خدمات نمونه آزمون' }[PROFILE],
    ownerName: 'کاربر مالک',
    phoneOrEmail: '09120000001',
    password: 'Test-12345',
  });
  const o = (await J('/api/auth/login', 'POST', { phoneOrEmail: '09120000001', password: 'Test-12345' })).token;
  if (!o) throw new Error('could not sign in as the test owner: this database is not an empty throwaway one');
  failures.length = 0;
  for (const name of size.warehouses) await J('/api/warehouses', 'POST', { name, code: '', location: '' }, o);
  let ws = await J('/api/workspace', 'GET', undefined, o);
  if ((ws.products ?? []).length) throw new Error('this database already has goods; use an empty one');
  const W = size.warehouses.map((name) => ws.warehouses.find((w) => w.name === name)?.id).filter(Boolean);
  if (PROFILE === 'distributor') await J('/api/settings', 'POST', { trade: 'food_distribution', enabledModules: ['hr_payroll', 'fixed_assets'] }, o);

  const sellers = [];
  if (size.staff) {
    const staff = [
      ['کاربر فروش', '02', 'sales', [W[0]]],
      ['کاربر خرید', '03', 'buyer', [W[0]]],
      ['کاربر انبار', '04', 'warehouse', [W[0]]],
      ['کاربر حسابدار', '05', 'accountant', []],
      ['کاربر منابع انسانی', '06', 'hr', []],
      ['کاربر فروش دو', '07', 'sales', [W[1]]],
      ['مدیر دوم', '08', 'admin', []],
      ['کاربر انبار شرق', '09', 'warehouse', [W[1]]],
    ];
    for (const [name, x, role, allowedWarehouseIds] of staff) {
      const phone = '091200000' + x;
      await J('/api/os/users', 'POST', { name, phoneOrEmail: phone, role, password: 'Temp-12345', warehouseIds: allowedWarehouseIds }, o);
      await J('/api/auth/login', 'POST', { phoneOrEmail: phone, password: 'Temp-12345', newPassword: 'Test-12345' });
    }
    ws = await J('/api/workspace', 'GET', undefined, o);
    // Everybody may work at any hour, so a test gives the same answer at night as at noon.
    for (const user of ws.users ?? [])
      await J('/api/os/policies/' + user.id, 'PUT', { shift: { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '00:00', endTime: '23:59' } }, o);
    for (const phone of ['09120000002', '09120000007']) {
      const user = (ws.users ?? []).find((u) => u.phoneOrEmail === phone || u.phone === phone);
      if (user) sellers.push(user);
    }
  }

  // Parties. Every third customer belongs to the first seller and every eighth to the second; the rest to nobody.
  const names = new Set();
  const named = (kinds) => {
    for (;;) {
      const name = `${pick(kinds)} ${pick(WORDS)}${rnd() < 0.35 ? ' ' + pick(['مرکزی', 'شمال', 'جنوب', 'غرب', 'شرق']) : ''}`;
      if (!names.has(name)) return names.add(name), name;
    }
  };
  const partyList = [
    ...Array.from({ length: size.customers }, (_, i) => ({
      name: named(PROFILE === 'service' ? ['شرکت', 'دفتر', 'کارگاه', 'مجتمع'] : ['سوپرمارکت', 'فروشگاه', 'هایپر', 'خواربار', 'پخش']),
      type: 'customer',
      pricingTier: i % 9 === 0 ? 'wholesale' : 'standard',
      creditLimitRial: i % 5 === 0 ? int(20, 90) * 10_000_000 : 0,
      paymentTermsDays: pick([0, 15, 30, 30, 45]),
      ...(sellers.length && i % 3 === 0 ? { assignedSalespersonId: sellers[0].id } : {}),
      ...(sellers.length > 1 && i % 8 === 1 ? { assignedSalespersonId: sellers[1].id } : {}),
    })),
    ...Array.from({ length: size.suppliers }, () => ({ name: named(['شرکت', 'کارخانه', 'بازرگانی', 'تولیدی']), type: 'supplier' })),
    ...Array.from({ length: size.both }, () => ({ name: named(['بازرگانی', 'عمده‌فروشی']), type: 'both' })),
  ].map((p, i) => ({ ...p, phone: '0900000' + String(1000 + i), city: pick(['تهران', 'کرج', 'قم', 'ری', 'ورامین']) }));
  const partyIds = await inBatches(partyList, 6, async (p) => (await J('/api/parties', 'POST', p, o)).id);
  const parties = partyList.map((p, i) => ({ ...p, id: partyIds[i] })).filter((p) => p.id);
  const customers = parties.filter((p) => p.type !== 'supplier');
  const suppliers = parties.filter((p) => p.type !== 'customer');

  // Goods are created empty; what is in stock comes from purchase invoices, as in a real company.
  const list =
    PROFILE === 'service'
      ? SERVICES.map((name, i) => ({ name, category: 'خدمات', unit: 'مورد', price: round(350000 + i * 140000), cost: 0, kind: 'service' }))
      : goods(size.goods);
  const productIds = await inBatches(list, 6, async (g, i) => {
    const r = await J(
      '/api/products',
      'POST',
      {
        name: g.name,
        unit: g.unit,
        category: g.category,
        brand: g.brand ?? '',
        kind: g.kind ?? 'goods',
        barcode: g.kind ? '' : '626' + String(1000000000 + list.indexOf(g) * 7919).slice(0, 10),
        unitPriceRial: g.price * 10,
        wholesalePriceRial: g.kind ? undefined : round(g.price * 0.94) * 10,
        minStockThreshold: g.kind ? 0 : 20,
      },
      o,
    );
    return r.product?.id || r.id;
  });
  const products = list.map((g, i) => ({ ...g, id: productIds[i], stock: W.map(() => 0) })).filter((g) => g.id);

  const invoice = (type, party, warehouse, lines, issued, due) =>
    J(
      '/api/invoices',
      'POST',
      {
        docKind: 'invoice',
        type,
        partyId: party.id,
        warehouseId: W[warehouse],
        issueDateIso: day(issued),
        dueDateIso: day(due),
        lines: lines.map(([g, qty, toman]) => ({ productId: g.id, description: g.name, qty, unit: g.unit, unitPriceRial: toman * 10 })),
        confirmNow: true,
      },
      o,
    );

  // Purchases. Of every 100 goods: 6 were never bought, 6 are only in the second warehouse, 10 are low,
  // and 4 in 10 of the rest were bought again lately at a higher price.
  if (suppliers.length) {
    const baskets = new Map();
    const buy = (g, warehouse, qty, toman, issued) => {
      const supplier = suppliers[products.indexOf(g) % suppliers.length];
      const key = `${supplier.id}|${warehouse}|${issued}`;
      if (!baskets.has(key)) baskets.set(key, { supplier, warehouse, issued, lines: [] });
      baskets.get(key).lines.push([g, qty, toman]);
      g.stock[warehouse] += qty;
    };
    products.forEach((g, i) => {
      const lot = i % 100;
      if (lot < 6) return;
      if (lot < 12 && W.length > 1) return buy(g, 1, int(40, 120), g.cost, -70);
      if (lot < 22) return buy(g, 0, int(4, 14), g.cost, -45);
      buy(g, 0, int(120, 400), g.cost, -75);
      if (W.length > 1 && lot % 3 === 0) buy(g, 1, int(30, 90), g.cost, -60);
      if (W.length > 2 && lot % 5 === 0) buy(g, 2, int(10, 30), g.cost, -50);
      if (lot % 10 < 4) buy(g, 0, int(60, 200), round(g.cost * (1.14 + 0.1 * rnd())), -9);
    });
    for (const b of [...baskets.values()].sort((x, y) => x.issued - y.issued))
      for (let i = 0; i < b.lines.length; i += 25) await invoice('purchase', b.supplier, b.warehouse, b.lines.slice(i, i + 25), b.issued, b.issued + 30);
  }

  // Sales. Each customer has a usual basket and comes back for it, so a repeated order can be recognised.
  const sellable = products.filter((g) => g.kind === 'service' || g.stock[0] > 30);
  const sold = [];
  const overLimit = [];
  for (let n = 0; n < size.sales && sellable.length; n++) {
    // Four in ten customers come back again and again; the others have not bought yet.
    const customer = customers[n % Math.ceil(customers.length * 0.4)];
    customer.basket ??= Array.from({ length: int(4, 11) }, () => pick(sellable)).filter((g, i, all) => all.indexOf(g) === i);
    const lines = customer.basket
      .map((g) => [g, g.kind === 'service' ? 1 : int(2, 12), customer.pricingTier === 'wholesale' && !g.kind ? round(g.price * 0.94) : g.price])
      .filter(([g, qty]) => g.kind === 'service' || g.stock[0] - qty > 20);
    if (!lines.length) continue;
    for (const [g, qty] of lines) if (!g.kind) g.stock[0] -= qty;
    const issued = -int(1, 58);
    const r = await invoice('sale', customer, 0, lines, issued, issued + (customer.paymentTermsDays ?? 30));
    if (r.invoice?.id) sold.push({ customer, issued, total: r.invoice.grandTotalRial });
    // A customer above the credit limit is asked about, not refused: the seeding leaves that sale out and says so.
    else if (failures.at(-1)?.includes('سقف نسیه')) failures.pop(), overLimit.push(customer.name);
  }

  // Money: most of the older invoices are paid, some in part, and the rest stay open and become late.
  for (const s of sold.filter((x) => x.issued < -14)) {
    const share = rnd();
    if (share < 0.2) continue;
    await J(
      '/api/settlements',
      'POST',
      {
        partyId: s.customer.id,
        direction: 'receive',
        channel: pick(['bank', 'bank', 'cash']),
        amountRial: share < 0.4 ? Math.round(s.total / 2 / 10000) * 10000 : s.total,
        dateIso: day(Math.min(-1, s.issued + int(3, 20))),
        notes: '',
      },
      o,
    );
  }
  for (let i = 0; i < Math.min(8, sold.length); i++)
    await J(
      '/api/checks',
      'POST',
      {
        direction: 'receivable',
        partyId: sold[i * 3 % sold.length].customer.id,
        sayadId: String(1000000000000100 + i),
        serialNumber: String(2000 + i),
        bankName: 'بانک نمونه',
        amountRial: int(3, 20) * 10_000_000,
        issueDateIso: day(-int(2, 20)),
        dueDateIso: day(int(-3, 40)),
        notes: '',
      },
      o,
    );
  for (const [title, category, toman] of [['اجاره انبار', 'اجاره', 28000000], ['بنزین پخش', 'حمل', 2400000], ['قبض برق', 'قبوض', 3100000], ['بسته‌بندی', 'مصرفی', 1750000]])
    await J('/api/expenses', 'POST', { title, category, amountRial: toman * 10, paymentSource: 'bank', dateIso: day(-int(1, 25)) }, o);
  if (size.staff)
    for (const [fullName, roleTitle, toman] of [['کارمند نمونه یک', 'راننده پخش', 15000000], ['کارمند نمونه دو', 'انباردار', 14000000], ['کارمند نمونه سه', 'فروشنده', 16000000]])
      await J('/api/hr/employees', 'POST', { fullName, roleTitle, phone: '', baseSalaryRial: toman * 10, advancesRial: 0, hireDateIso: day(-300) }, o);

  ws = await J('/api/workspace', 'GET', undefined, o);
  console.log(
    JSON.stringify({
      profile: PROFILE,
      seconds: Math.round((Date.now() - started) / 1000),
      calls,
      warehouses: ws.warehouses?.length,
      users: ws.users?.length,
      parties: ws.parties?.length,
      products: ws.products?.length,
      outOfStock: ws.products?.filter((p) => p.kind !== 'service' && !p.stockQty).length,
      invoices: ws.invoices?.length,
      customersAtCreditLimit: overLimit.length,
      failures: failures.length,
    }),
  );
  for (const f of failures.slice(0, 8)) console.log('!!', f);
  if (failures.length) process.exitCode = 1;
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
