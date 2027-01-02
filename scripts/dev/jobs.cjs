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
  if (process.env.DARK) {
    await page.evaluate(() => localStorage.setItem('beris.dark_mode', 'dark'));
    await page.reload();
  }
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
    // The customer field is ready on opening, and a quantity is typed right after its goods are picked.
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
    await shot(page, 'sale-invoice');
    await form.getByRole('button', { name: /ثبت فاکتور|فرستادن برای تأیید/ }).click();
    await page.waitForTimeout(900);
    return { role: 'seller', lines: goods.length, done: !(await form.isVisible().catch(() => false)), ...(await effort(page)), problems: page.problems.slice(0, 4) };
  },
  // The keeper counts thirty goods of one warehouse; three of them differ from what the program says.
  'stock-count': async (browser) => {
    const page = await open(browser, 'keeper');
    if (process.env.PHONE) await page.locator('nav').last().getByRole('button', { name: /^انبار$/ }).click();
    else {
      await page.getByRole('button', { name: /^فضای کسب‌وکار/ }).first().click().catch(() => {});
      await page.getByRole('button', { name: /^کالا و انبار/ }).first().click();
    }
    await page.getByRole('button', { name: /انبارگردانی/ }).first().click();
    await page.locator('[data-count-row]').first().waitFor();
    const differs = { 4: -2, 11: 3, 20: -1 };
    for (let i = 0; i < 30; i++) {
      const row = page.locator('[data-count-row]').nth(i);
      if (differs[i] === undefined) {
        await row.getByRole('button', { name: /^همین تعداد درست است/ }).click();
        continue;
      }
      const inProgram = Number(((await row.innerText()).match(/در برنامه ([۰-۹٬]+)/)?.[1] ?? '0').replace(/٬/g, '').replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
      await row.locator('input[data-count]').click();
      await page.keyboard.type(String(Math.max(0, inProgram + differs[i]) === inProgram ? inProgram + 1 : Math.max(0, inProgram + differs[i])));
      await page.keyboard.press('Enter');
    }
    const told = await page.getByRole('status', { name: 'پیشرفت شمارش' }).first().textContent();
    await shot(page, 'stock-count-counted');
    await page.getByRole('button', { name: 'بازبینی و ثبت شمارش' }).first().click();
    const sheet = page.getByRole('dialog', { name: /^ثبت شمارش/ });
    await shot(page, 'stock-count-review');
    await sheet.getByRole('button', { name: 'ثبت شمارش' }).click();
    // Either the count is posted and the sheet goes, or the server says who must post it.
    await Promise.race([sheet.waitFor({ state: 'detached' }), sheet.getByRole('alert').waitFor()]).catch(() => {});
    const refused = (await sheet.count()) ? await sheet.getByRole('alert').innerText().catch(() => '') : '';
    // A count worth more than its counter may post alone is kept for the owner: no stock moves and a note says so.
    const waits = await page.getByRole('note', { name: 'شمارش منتظر تأیید' }).count();
    return { ...(await effort(page)), told, posted: !refused && !waits, sentToOwner: waits > 0, refused, problems: page.problems };
  },
  // The keeper sends ten goods from their own warehouse to another as one load.
  'transfer-ten': async (browser) => {
    const workspace = await api('/api/workspace', await tokenOf('keeper'));
    const from = workspace.warehouses[0].id;
    const held = new Map(workspace.warehouseStock.filter((s) => s.warehouseId === from && s.qty >= 5).map((s) => [s.productId, s.qty]));
    const goods = workspace.products.filter((p) => held.has(p.id)).slice(0, 10);
    const page = await open(browser, 'keeper');
    if (process.env.PHONE) await page.locator('nav').last().getByRole('button', { name: /^انبار$/ }).click();
    else {
      await page.getByRole('button', { name: /^فضای کسب‌وکار/ }).first().click().catch(() => {});
      await page.getByRole('button', { name: /^کالا و انبار/ }).first().click();
    }
    await page.getByRole('button', { name: /انبارها/ }).first().click();
    const to = page.getByLabel('به انبار');
    await to.selectOption({ index: 1 });
    const finder = page.getByRole('searchbox', { name: 'کالایی که می‌رود' });
    for (const [i, product] of goods.entries()) {
      await finder.click();
      await page.keyboard.type(someLetters(product.name));
      await page.getByRole('listbox', { name: 'کالاهای پیداشده' }).getByRole('option').filter({ hasText: product.name }).first().click();
      await page.keyboard.type(String(1 + (i % 4)));
      await page.keyboard.press('Enter');
    }
    const told = (await page.getByRole('region', { name: 'این انتقال' }).innerText()).split('\n').slice(1, 3).join('، ');
    await shot(page, 'transfer-ten-loaded');
    await page.getByRole('button', { name: 'ثبت انتقال' }).click();
    await page.locator('[data-transfer-line]').first().waitFor({ state: 'detached' }).catch(() => {});
    const refused = await page.getByRole('region', { name: 'این انتقال' }).getByRole('alert').innerText().catch(() => '');
    await shot(page, 'transfer-ten-sent');
    return { ...(await effort(page)), told, lines: goods.length, moved: !refused && (await page.locator('[data-transfer-line]').count()) === 0, refused, problems: page.problems };
  },
  // The owner adds five new customers, each with a name and a number, one after the other.
  'customers-in-a-row': async (browser) => {
    const run = String(Date.now()).slice(-4);
    const people = ['سوپرمارکت نسیم', 'خواربار امید', 'فروشگاه بهاران', 'هایپر آفتاب', 'مینی‌مارکت صدف'].map((name, i) => ({ name: `${name} ${run}`, phone: `0935${run}${100 + i}` }));
    const page = await open(browser, 'owner');
    if (process.env.PHONE) await page.locator('nav').last().getByRole('button', { name: /^مشتریان$|^طرف‌حساب/ }).first().click();
    else {
      await page.getByRole('button', { name: /^فضای کسب‌وکار/ }).first().click().catch(() => {});
      await page.getByRole('button', { name: 'مشتریان و تأمین‌کنندگان', exact: true }).first().click();
    }
    await page.getByRole('button', { name: /^مشتری تازه$|مشتری \/ تأمین‌کننده جدید/ }).first().waitFor();
    const sheetButton = page.getByRole('button', { name: 'مشتری تازه', exact: true });
    const short = (await sheetButton.count()) > 0;
    if (short) {
      // The sheet is opened once and kept open with Ctrl+Enter.
      await sheetButton.click();
      const sheet = page.getByRole('dialog', { name: 'مشتری تازه' });
      for (const [i, person] of people.entries()) {
        await sheet.getByLabel('نام مشتری').waitFor();
        await page.keyboard.type(person.name);
        await page.keyboard.press('Tab');
        await page.keyboard.type(person.phone);
        if (i === 0) await shot(page, 'customers-in-a-row-sheet');
        await page.keyboard.press(i < people.length - 1 ? 'Control+Enter' : 'Enter');
        if (i < people.length - 1) await sheet.getByRole('status').filter({ hasText: person.name }).waitFor();
      }
      await sheet.waitFor({ state: 'detached' });
    } else {
      // The form before: opened for each, with the number two fields away from the name.
      for (const [i, person] of people.entries()) {
        await page.getByRole('button', { name: /مشتری \/ تأمین‌کننده جدید/ }).click();
        const form = page.getByRole('dialog').first();
        await form.locator('#party-name').waitFor();
        await page.keyboard.type(person.name);
        await form.locator('#party-phone').click();
        await page.keyboard.type(person.phone);
        if (i === 0) await shot(page, 'customers-in-a-row-sheet');
        await form.getByRole('button', { name: 'ثبت طرف‌حساب' }).click();
        await form.waitFor({ state: 'detached' });
      }
    }
    await page.waitForTimeout(600);
    await shot(page, 'customers-in-a-row-done');
    const saved = (await api('/api/workspace', await tokenOf('owner'))).parties.filter((party) => people.some((person) => person.name === party.name));
    // What the program put into each without being asked.
    const madeUp = saved[0] && { group: saved[0].customerGroup ?? null, creditLimitRial: saved[0].creditLimitRial, city: saved[0].city ?? null, seller: saved[0].assignedSalespersonName ?? null };
    return { ...(await effort(page)), short, saved: saved.length, madeUp, problems: page.problems };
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
