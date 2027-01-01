// Opens every page of the app as the owner, light and dark, at 1280px: takes a picture of each and names the pages that
// overflow, print undefined/NaN, show rial, log an error or get a failed answer. Needs the data of scripts/dev/seed.cjs.
//   PORT=3501 OUT=/tmp/beris-walk node scripts/dev/walk.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const PORT = process.env.PORT || 3501;
const A = 'http://127.0.0.1:' + PORT;
const OUT = process.env.OUT || '/tmp/beris-walk';
fs.mkdirSync(OUT, { recursive: true });
const PAGES = [
  ['home_overview', 'خانه', null],
  ['wc_unified', 'مرکز کار', 'مرکز کار یکپارچه'],
  ['wc_my_desk', 'مرکز کار', 'میز کار من'],
  ['wc_approvals', 'مرکز کار', 'صندوق تأییدها'],
  ['wc_pods', 'مرکز کار', 'اتاق‌های همکاری'],
  ['wc_ocr_review', 'مرکز کار', 'صف اسکن و بازبینی'],
  ['biz_sales', 'فضای کسب‌وکار', 'فروش و فاکتورها'],
  ['biz_purchases', 'فضای کسب‌وکار', 'خرید و تأمین'],
  ['biz_inventory', 'فضای کسب‌وکار', 'کالا و انبار'],
  ['biz_parties', 'فضای کسب‌وکار', 'مشتریان و تأمین‌کنندگان'],
  ['biz_checks', 'فضای کسب‌وکار', 'چک‌های صیادی'],
  ['biz_receivables', 'فضای کسب‌وکار', 'مطالبات و تسویه'],
  ['biz_accountant', 'فضای کسب‌وکار', 'دفتر کل و حسابداری'],
  ['biz_hr_assets', 'فضای کسب‌وکار', 'پرسنل، حقوق و دارایی ثابت'],
  ['intel_overview', 'هوشمندی', 'بینش‌ها و نمای کلی'],
  ['intel_reports', 'هوشمندی', 'گزارش‌ها و صورت‌های مالی'],
  ['intel_simulator', 'هوشمندی', 'پیش‌بینی و شبیه‌ساز'],
  ['intel_automations', 'هوشمندی', 'اتوماسیون‌های هوشمند'],
  ['ai_assistant', 'نیروی کار هوشمند', null],
  ['admin_policies', 'مدیریت سیستم', 'کاربران و سیاست‌های دسترسی'],
  ['admin_modules', 'مدیریت سیستم', 'افزونه‌ها و اتصال‌ها'],
  ['admin_enterprise', 'مدیریت سیستم', 'تدارکات و کنترل سازمانی'],
  ['admin_settings', 'مدیریت سیستم', 'تنظیمات سیستم'],
];
const page = async (b, { w = 1280, h = 800, dark = false, touch = false } = {}) => {
  const c = await b.newContext({
    viewport: { width: w, height: h },
    locale: 'fa-IR',
    timezoneId: 'Asia/Tehran',
    hasTouch: touch,
    isMobile: touch,
    acceptDownloads: true,
  });
  const p = await c.newPage();
  p.setDefaultTimeout(8000);
  p.errs = [];
  p.api = [];
  p.on('pageerror', (e) => p.errs.push('PAGE ' + e.message));
  p.on('console', (m) => m.type() === 'error' && p.errs.push(m.text().slice(0, 220)));
  p.on('response', (r) => {
    const u = r.url();
    if (u.includes('/api/') && (r.request().method() !== 'GET' || r.status() >= 400))
      p.api.push(r.request().method() + ' ' + u.replace(A, '') + ' → ' + r.status());
  });
  await p.goto(A);
  if (dark) {
    await p.evaluate(() => localStorage.setItem('beris.dark_mode', 'dark'));
    await p.reload();
  }
  return p;
};

const login = async (p, phone, pass, next) => {
  await p.getByLabel('شماره موبایل یا ایمیل').fill(phone);
  await p.getByLabel('رمز عبور').fill(pass);
  await p.getByRole('button', { name: 'ورود', exact: true }).click();
  if (next) {
    const f = p.getByLabel(/رمز تازه خودتان/);
    await f.waitFor();
    await f.fill(next);
    await p.getByRole('button', { name: 'ورود', exact: true }).click();
  }
  await p.getByTestId('island-bar').waitFor({ state: 'attached' });
  await p.waitForTimeout(1200);
};

const mode = async (p, want) => {
  const s = p.locator(want === 'pro' ? 'button[aria-label*="نمای حرفه‌ای"]' : 'button[aria-label*="نمای ساده"]').first();
  if (await s.isVisible().catch(() => false)) {
    await s.click();
    await p.waitForTimeout(1300);
  }
};

const open = async (p, pg) => {
  const [id, g, i] = pg;
  const nav = p.locator('aside nav');
  if (!i) {
    await nav
      .getByRole('button', { name: new RegExp('^' + g) })
      .first()
      .click();
  } else {
    const ex = nav.getByRole('button', { name: 'باز کردن گروه ' + g });
    if (await ex.count()) await ex.click();
    await nav.locator('button', { hasText: i }).last().click();
  }
};
const settle = async (p, ms = 900) => {
  await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await p.waitForTimeout(ms);
};
(async () => {
  const b = await chromium.launch();
  const walk = async (dark, phone, tag, pages) => {
    const p = await page(b, { dark, w: 1280, h: 800 });
    await login(p, phone, 'Test-12345');
    await mode(p, 'pro');
    const out = [];
    for (const pg of pages) {
      p.errs.length = 0;
      p.api.length = 0;
      try {
        await open(p, pg);
        await settle(p, 500);
      } catch (e) {
        out.push(pg[0] + ' NAV ' + e.message.slice(0, 80).replace(/\n/g, ' '));
        continue;
      }
      const r = await p.evaluate(() => ({
        w: document.documentElement.scrollWidth - innerWidth,
        h: document.documentElement.scrollHeight,
        bad: (document.querySelector('main').innerText.match(/undefined|NaN|\[object|null/g) || []).join(),
        rial: (document.querySelector('main').innerText.match(/[۰-۹] ریال/g) || []).length,
      }));
      await p.screenshot({ path: `${OUT}/${tag}_${pg[0]}.png` });
      if (r.w > 1 || r.bad || r.rial || p.errs.length || p.api.some((a) => /→ [45]/.test(a)))
        out.push(
          `${tag} ${pg[0]} overflow ${r.w} bad ${r.bad} rial ${r.rial} ${p.errs.slice(0, 2)} ${p.api.filter((a) => /→ [45]/.test(a)).slice(0, 3)}`,
        );
    }
    console.log(tag, 'walked', pages.length, '\n' + out.join('\n'));
    await p.close();
  };
  const half = PAGES.length >> 1;
  await Promise.all([
    walk(false, '09120000001', 'light', PAGES.slice(0, half)),
    walk(false, '09120000001', 'light2', PAGES.slice(half)),
    walk(true, '09120000001', 'dark', PAGES),
  ]);
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
