// Fills an EMPTY throwaway database with a made-up food distributor: eight roles, parties, goods, invoices, cheques,
// expenses and staff. Fictional data only; never run it on a real database. Start the server with scripts/dev/serve.sh.
//   PORT=3501 node scripts/dev/seed.cjs
// Owner: 09120000001 / Test-12345. The other roles are 09120000002 and up, with the same password.
const A = 'http://127.0.0.1:' + (process.env.PORT || 3250);
let n = 0;
const J = async (u, m, b, t) => {
  const r = await fetch(A + u, {
    method: m,
    headers: {
      'Content-Type': 'application/json',
      ...(t ? { Authorization: 'Bearer ' + t } : {}),
      'Idempotency-Key': 'seed-' + ++n + '-' + Date.now(),
    },
    body: b && JSON.stringify(b),
  });
  let j = {};
  try {
    j = await r.json();
  } catch {}
  if (r.status >= 400) console.log('!!', m, u, r.status, JSON.stringify(j).slice(0, 220), JSON.stringify(b).slice(0, 120));
  return j;
};
const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
(async () => {
  // Refused when a business is already there; the sign-in below then decides whether this is our own test data.
  await J('/api/auth/register-business', 'POST', {
    businessName: 'پخش نمونه آزمون',
    ownerName: 'کاربر مالک',
    phoneOrEmail: '09120000001',
    password: 'Test-12345',
  });
  const o = (await J('/api/auth/login', 'POST', { phoneOrEmail: '09120000001', password: 'Test-12345' })).token;
  for (const name of ['انبار ۱', 'انبار ۲']) await J('/api/warehouses', 'POST', { name, code: '', location: '' }, o);
  let ws = await J('/api/workspace', 'GET', undefined, o);
  await J('/api/settings', 'POST', { trade: 'food_distribution', enabledModules: ['hr_payroll', 'fixed_assets', 'medical_supplies'] }, o);
  const W = ws.warehouses.map((w) => w.id);
  console.log(
    'warehouses',
    ws.warehouses.map((w) => w.name),
  );
  const U = [
    ['کاربر فروش', '02', 'sales', [W[0]]],
    ['کاربر خرید', '03', 'buyer', [W[0]]],
    ['کاربر انبار', '04', 'warehouse', [W[0]]],
    ['کاربر حسابدار', '05', 'accountant', []],
    ['کاربر منابع انسانی', '06', 'hr', []],
    ['کاربر فروش دو', '07', 'sales', [W[1]]],
    ['مدیر دوم', '08', 'admin', []],
    ['کاربر تخصصی', '09', 'medical_plugin', [W[0]]],
  ];
  for (const [name, x, role, wh] of U) {
    const phone = '091200000' + x;
    await J('/api/os/users', 'POST', { name, phoneOrEmail: phone, role, password: 'Temp-12345', allowedWarehouseIds: wh }, o);
    const r = await J('/api/auth/login', 'POST', { phoneOrEmail: phone, password: 'Temp-12345', newPassword: 'Test-12345' });
    console.log(role, phone, r.token ? 'ok' : JSON.stringify(r).slice(0, 100));
  }
  const P = {};
  for (const [name, type, x] of [
    ['سوپرمارکت نمونه یک', 'customer', '11'],
    ['سوپرمارکت نمونه دو', 'customer', '12'],
    ['فروشگاه نمونه سه', 'customer', '13'],
    ['کارخانه نمونه الف', 'supplier', '21'],
    ['شرکت نمونه ب', 'supplier', '22'],
    ['بازرگانی نمونه ج', 'both', '23'],
  ])
    P[name] = (await J('/api/parties', 'POST', { name, type, phone: '021000000' + x, creditLimitRial: 200000000 }, o)).id;
  const G = [
    ['روغن مایع ۱ لیتری', 'عدد', 950000, 700000, 240],
    ['برنج ۱۰ کیلویی', 'کیسه', 14500000, 11800000, 60],
    ['رب گوجه ۸۰۰ گرم', 'عدد', 620000, 450000, 300],
    ['ماکارونی ۵۰۰ گرم', 'بسته', 280000, 190000, 500],
    ['چای ۵۰۰ گرم', 'بسته', 2900000, 2300000, 8],
  ];
  const K = [];
  for (const [name, unit, sale, buy, q] of G) {
    const r = await J(
      '/api/products',
      'POST',
      {
        name,
        unit,
        category: 'مواد غذایی',
        salePriceRial: sale,
        costPriceRial: buy,
        stockQty: q,
        minStockThreshold: 20,
        warehouseId: W[0],
      },
      o,
    );
    K.push(r.product?.id || r.id);
  }
  ws = await J('/api/workspace', 'GET', undefined, o);
  console.log('stock', JSON.stringify(ws.products.map((p) => [p.name, p.stockQty])));
  if (!K[0]) for (const g of G) K[G.indexOf(g)] = ws.products.find((p) => p.name === g[0])?.id;
  const inv = (type, party, lines, d, due, extra = {}) =>
    J(
      '/api/invoices',
      'POST',
      {
        docKind: 'invoice',
        type,
        partyId: P[party],
        warehouseId: W[0],
        issueDateIso: day(d),
        dueDateIso: day(due),
        lines: lines.map(([k, q, price]) => ({
          productId: K[k],
          description: G[k][0],
          qty: q,
          unit: G[k][1],
          unitPriceRial: price ?? (type === 'sale' ? G[k][2] : G[k][3]),
        })),
        confirmNow: true,
        ...extra,
      },
      o,
    );
  await inv(
    'purchase',
    'کارخانه نمونه الف',
    [
      [0, 200],
      [2, 200],
    ],
    -40,
    -10,
  );
  await inv('purchase', 'شرکت نمونه ب', [[1, 40]], -25, 5);
  await inv(
    'sale',
    'سوپرمارکت نمونه یک',
    [
      [0, 48],
      [3, 60],
    ],
    -35,
    -5,
  );
  await inv(
    'sale',
    'سوپرمارکت نمونه دو',
    [
      [1, 10],
      [2, 40],
    ],
    -20,
    10,
  );
  await inv(
    'sale',
    'فروشگاه نمونه سه',
    [
      [0, 24],
      [4, 2],
    ],
    -9,
    21,
  );
  await inv('sale', 'سوپرمارکت نمونه یک', [[1, 5]], -3, 27);
  await inv('sale', 'سوپرمارکت نمونه دو', [[3, 100]], 0, 15, { confirmNow: false });
  await inv('purchase', 'کارخانه نمونه الف', [[2, 100]], 0, 20, { confirmNow: false });
  await J(
    '/api/settlements',
    'POST',
    { partyId: P['سوپرمارکت نمونه یک'], direction: 'receive', channel: 'bank', amountRial: 30000000, dateIso: day(-7), notes: 'واریز' },
    o,
  );
  await J(
    '/api/settlements',
    'POST',
    { partyId: P['کارخانه نمونه الف'], direction: 'pay', channel: 'bank', amountRial: 20000000, dateIso: day(-6), notes: 'پرداخت' },
    o,
  );
  await J(
    '/api/checks',
    'POST',
    {
      direction: 'receivable',
      partyId: P['سوپرمارکت نمونه دو'],
      sayadId: '1000000000000001',
      serialNumber: '1001',
      bankName: 'بانک نمونه',
      amountRial: 60000000,
      issueDateIso: day(-5),
      dueDateIso: day(6),
      notes: '',
    },
    o,
  );
  await J(
    '/api/checks',
    'POST',
    {
      direction: 'payable',
      partyId: P['شرکت نمونه ب'],
      sayadId: '1000000000000002',
      serialNumber: '1002',
      bankName: 'بانک نمونه',
      amountRial: 90000000,
      issueDateIso: day(-4),
      dueDateIso: day(3),
      notes: '',
    },
    o,
  );
  await J(
    '/api/expenses',
    'POST',
    { title: 'اجاره انبار', category: 'اجاره', amountRial: 80000000, paymentSource: 'bank', dateIso: day(-2) },
    o,
  );
  await J(
    '/api/expenses',
    'POST',
    { title: 'بنزین پخش', category: 'حمل', amountRial: 6500000, paymentSource: 'cash', dateIso: day(-1) },
    o,
  );
  for (const [fullName, roleTitle, b] of [
    ['کارمند نمونه یک', 'راننده پخش', 150000000],
    ['کارمند نمونه دو', 'انباردار', 140000000],
  ])
    await J('/api/hr/employees', 'POST', { fullName, roleTitle, phone: '', baseSalaryRial: b, advancesRial: 0, hireDateIso: day(-300) }, o);
  ws = await J('/api/workspace', 'GET', undefined, o);
  console.log('invoices', ws.invoices?.length, 'parties', ws.parties?.length, 'checks', ws.checks?.length, Object.keys(ws).join(' '));
})();
