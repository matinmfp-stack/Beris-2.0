// Does a real job in the browser as one person of the test company (scripts/dev/company.cjs) and counts what it cost.
//   PORT=3501 JOB=sale-invoice node scripts/dev/jobs.cjs          OUT=folder for the pictures, DARK=1, PHONE=1
// The page itself counts clicks, keys and the fields that were entered. "seconds" is the keystroke-level estimate for a
// practised person (Card, Moran and Newell): 1.3 s to point and click, 0.28 s a key, 1.35 s to think before each field.
// It compares two designs of the same job; it is not how long a new person takes.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const PORT = process.env.PORT || 3501;
const A = 'http://127.0.0.1:' + PORT;
const OUT = process.env.OUT || '/tmp/beris-jobs';
const PASSWORD = 'Test-12345';
const PEOPLE = { owner: '09120000001', seller: '09120000002', buyer: '09120000003', keeper: '09120000004', accountant: '09120000005' };

const api = async (path, token) => (await fetch(A + path, { headers: { Authorization: 'Bearer ' + token } })).json();
const tokenOf = async (who) =>
  (await (await fetch(A + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phoneOrEmail: PEOPLE[who], password: PASSWORD }) })).json()).token;

async function open(browser, who) {
  const context = await browser.newContext(
    process.env.PHONE ? { ...devices['iPhone 14'], locale: 'fa-IR', timezoneId: 'Asia/Tehran' } : { viewport: { width: 1280, height: 860 }, locale: 'fa-IR', timezoneId: 'Asia/Tehran' },
  );
  await context.addInitScript(() => {
    window.__effort = { clicks: 0, keys: 0, fields: new Set() };
    addEventListener('click', (e) => e.isTrusted && window.__effort.clicks++, true);
    // A letter is counted when it arrives in the field; a key that writes nothing (Enter, arrows, a shortcut) when pressed.
    addEventListener('input', (e) => e.isTrusted && window.__effort.keys++, true);
    addEventListener('keydown', (e) => e.isTrusted && (e.key.length > 1 || e.ctrlKey || e.metaKey) && !['Control', 'Meta', 'Shift', 'Alt'].includes(e.key) && window.__effort.keys++, true);
    addEventListener('focusin', (e) => e.target.matches?.('input,select,textarea,[role=combobox],[contenteditable]') && window.__effort.fields.add(e.target), true);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push('page: ' + e.message.slice(0, 160)));
  page.on('console', (m) => m.type() === 'error' && page.problems.push(m.text().slice(0, 160)));
  page.on('response', (r) => r.url().includes('/api/') && r.status() >= 400 && page.problems.push(`${r.request().method()} ${r.url().replace(A, '')} ${r.status()}`));
  await page.goto(A);
  // DESIGN=desk or paper opens the new invoice screen while the two designs are being chosen between.
  await page.evaluate(([dark, design]) => {
    if (dark) localStorage.setItem('beris.dark_mode', 'dark');
    if (design) localStorage.setItem('beris.invoice_design', design);
  }, [process.env.DARK, process.env.DESIGN]);
  await page.reload();
  await page.getByLabel('شماره موبایل یا ایمیل').fill(PEOPLE[who]);
  await page.getByLabel('رمز عبور').fill(PASSWORD);
  await page.getByRole('button', { name: 'ورود', exact: true }).click();
  await page.getByTestId('island-bar').waitFor({ state: 'attached' });
  await page.waitForTimeout(900);
  await page.evaluate(() => ((window.__effort.clicks = 0), (window.__effort.keys = 0), window.__effort.fields.clear()));
  return page;
}
const effort = async (page) => {
  const e = await page.evaluate(() => ({ clicks: window.__effort.clicks, keys: window.__effort.keys, fields: window.__effort.fields.size }));
  return { ...e, seconds: Math.round(e.clicks * 1.3 + e.keys * 0.28 + e.fields * 1.35) };
};
const shot = async (page, name) => (fs.mkdirSync(OUT, { recursive: true }), page.screenshot({ path: `${OUT}/${name}${process.env.DARK ? '-dark' : ''}${process.env.PHONE ? '-phone' : ''}.png` }));
// What a person types to find something: the first letters of its name.
const someLetters = (name) => name.slice(0, 5);

const JOBS = {
  // A seller writes an invoice of eight goods for one of their own customers.
  'sale-invoice': async (browser) => {
    const token = await tokenOf('seller');
    const ws = await api('/api/workspace', token);
    const customer = ws.parties.find((p) => p.type !== 'supplier');
    const goods = ws.products.filter((p) => p.kind !== 'service' && p.stockQty > 60).slice(3, 90).filter((_, i) => i % 11 === 0).slice(0, 8);
    const page = await open(browser, 'seller');
    const newSale = page.getByRole('button', { name: 'فاکتور فروش جدید' }).first();
    if (!(await newSale.isVisible().catch(() => false))) await page.getByRole('button', { name: /^فضای کسب‌وکار/ }).first().click();
    await newSale.click();
    const form = page.getByRole('dialog');
    if (process.env.DESIGN) {
      // The new screen: the customer field is ready on opening, and a quantity is typed right after its goods are picked.
      await page.keyboard.type(someLetters(customer.name));
      await form.getByRole('option', { name: customer.name, exact: false }).first().click();
      for (const [i, g] of goods.entries()) {
        await form.getByRole('combobox', { name: 'جست‌وجوی کالا' }).click();
        // As a person does: a few letters, and one more at a time until the goods are among the answers.
        const wanted = form.getByRole('option', { name: g.name, exact: false }).first();
        await page.keyboard.type(someLetters(g.name));
        for (let n = 5; n < g.name.length && !(await wanted.isVisible()); n++) await page.keyboard.type(g.name[n]);
        await wanted.click();
        await page.keyboard.type(String(2 + i));
      }
      await page.waitForTimeout(300);
      await shot(page, 'sale-invoice-' + process.env.DESIGN);
      await form.getByRole('button', { name: /ثبت فاکتور|فرستادن برای تأیید/ }).click();
      await page.waitForTimeout(900);
      return { role: 'seller', design: process.env.DESIGN, lines: goods.length, done: !(await form.isVisible().catch(() => false)), ...(await effort(page)), problems: page.problems.slice(0, 4) };
    }
    await form.getByLabel('طرف‌حساب').click();
    await page.keyboard.type(someLetters(customer.name));
    await form.getByRole('option', { name: customer.name, exact: false }).first().click();
    for (const [i, g] of goods.entries()) {
      if (i) await form.getByRole('button', { name: 'افزودن ردیف' }).click();
      const row = form.getByRole('combobox', { name: /^کالای ردیف/ }).nth(i);
      await row.click();
      await page.keyboard.type(someLetters(g.name));
      await form.getByRole('option', { name: g.name, exact: false }).first().click();
      const qty = form.getByLabel(/^تعداد/).nth(i);
      await qty.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(String(2 + i));
    }
    await page.waitForTimeout(300);
    await shot(page, 'sale-invoice');
    const submit = form.getByRole('button', { name: /تأیید و ثبت قطعی|ثبت پیش‌نویس/ }).last();
    const ready = await submit.isEnabled();
    if (ready) await submit.click();
    await page.waitForTimeout(900);
    return { role: 'seller', lines: goods.length, done: ready && !(await form.isVisible().catch(() => false)), ...(await effort(page)), problems: page.problems.slice(0, 4) };
  },
};

(async () => {
  const name = process.env.JOB;
  if (!JOBS[name]) throw new Error('JOB is one of: ' + Object.keys(JOBS).join(', '));
  const browser = await chromium.launch();
  try {
    console.log(JSON.stringify({ job: name, ...(await JOBS[name](browser)) }));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 500));
  process.exit(1);
});
