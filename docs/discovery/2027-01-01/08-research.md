# ۸. پژوهش بیرونی و منابع

تاریخ پژوهش: ۱۴۰۵/۱۰/۱۱. پنج حوزه: فروش و مشتری؛ خرید و انبار؛ حسابداری، خزانه و تأیید؛ منابع انسانی، دسترسی و راه‌اندازی؛ طراحی محیط کار.

## ۸-۱. درجهٔ اطمینان منابع

| نشانه | معنی |
|---|---|
| **[خوانده‌شده]** | متن خود ناشر باز و خوانده شد |
| **[فقط خلاصه]** | فقط خلاصهٔ نتیجهٔ جست‌وجو دیده شد؛ پیش از تصمیم مهم باید خود صفحه خوانده شود |
| **[پیشنهاد]** | نتیجه‌گیری این گزارش برای بریس |
| **[کارشناس]** | موضوع قانونی یا مالیاتی ایران؛ تا تأیید کارشناس در محصول قطعی نشود |

**محدودیت‌ها.** شبکهٔ این محیط بسیاری از سایت‌ها را باز نمی‌کند. مستندات Odoo، Business Central، ERPNext، GOV.UK، GitHub، OWASP، NIST، W3C، Apple HIG، Carbon و SAP Fiori از مخزن‌های رسمی ناشر خوانده شد. NetSuite، Zoho، Salesforce، SAP Help، Shopify، NN/g، BambooHR، QuickBooks و GAO فقط در حد خلاصه دیده شد. **هیچ صفحهٔ رسمی ایرانی باز نشد.** همچنین بیشتر این محصول‌ها برای شرکت‌های بزرگ‌ترند؛ هر بخش پایین می‌گوید چه چیزی به کسب‌وکار ۱ تا ۲۰ نفره **منتقل نمی‌شود**.

## ۸-۲. آنچه از هر حوزه گرفته شد

### فروش، مشتری و فاکتور
| اصل | پشتوانه | نتیجه برای بریس [پیشنهاد] |
|---|---|---|
| یک زنجیره، بدون تایپ دوباره | [خوانده‌شده] [BC](https://raw.githubusercontent.com/MicrosoftDocs/dynamics365smb-docs/main/business-central/sales-how-make-offers.md)، [Odoo](https://raw.githubusercontent.com/odoo/documentation/19.0/content/applications/finance/accounting/customer_invoices.rst) | پیش‌فاکتور به سفارش و به فاکتور؛ برای فروش ساده، راه مستقیم |
| وضعیت تعهد، تحویل و پرداخت جدا | [خوانده‌شده] [ERPNext](https://raw.githubusercontent.com/frappe/erpnext/develop/erpnext/controllers/status_updater.py)، [Odoo](https://raw.githubusercontent.com/odoo/odoo/19.0/addons/account/models/account_move.py) | سه نشان کوچک در هر ردیف، نه یک وضعیت مبهم |
| شماره و قفل هنگام ثبت قطعی | [خوانده‌شده] [Odoo](https://raw.githubusercontent.com/odoo/documentation/19.0/content/applications/finance/accounting/customer_invoices.rst)، [BC](https://raw.githubusercontent.com/MicrosoftDocs/dynamics365smb-docs/main/business-central/ui-create-number-series.md) | پیش‌نویس آزاد، سند قطعی قفل |
| اصلاح با برگشت پیوندخورده | [خوانده‌شده] [BC](https://raw.githubusercontent.com/MicrosoftDocs/dynamics365smb-docs/main/business-central/sales-how-correct-cancel-sales-invoice.md) | شروع برگشت از خود سند |
| مانده، سررسیدگذشته و اعتبار هنگام انتخاب مشتری | [خوانده‌شده] [BC](https://raw.githubusercontent.com/MicrosoftDocs/dynamics365smb-docs/main/business-central/sales-how-register-new-customers.md)، [ERPNext](https://raw.githubusercontent.com/frappe/erpnext/develop/erpnext/selling/doctype/customer/customer.py) | پیش از نوشتن ردیف‌ها، نه هنگام ثبت |
| هشدار پیش‌فرض؛ مسدود کردن با انتخاب مالک | [خوانده‌شده] همان دو منبع | تنظیم «هشدار / توقف» و نام کسی که آزاد می‌کند |
| موجودی قابل قول و تاریخ رسیدن | [خوانده‌شده] [Odoo](https://raw.githubusercontent.com/odoo/odoo/19.0/addons/sale_stock/static/src/widgets/qty_at_date_widget.xml) | «۱۲ عدد آزاد؛ ۳۰ عدد سه‌شنبه می‌رسد» |
| سقف تخفیف و فروش زیر بهای تمام‌شده | [خوانده‌شده] [ERPNext](https://raw.githubusercontent.com/frappe/erpnext/develop/erpnext/setup/doctype/authorization_rule/authorization_rule.json) | درخواست تأیید، نه رد خشک |
| فروشنده: خودش و بی‌مسئول‌ها | [خوانده‌شده] [Odoo](https://raw.githubusercontent.com/odoo/odoo/19.0/addons/sale/security/ir_rules.xml) | دامنهٔ پیش‌فرض نقش فروشنده |
| نوبت صندوق پاسخ‌گو | [خوانده‌شده] [Odoo](https://raw.githubusercontent.com/odoo/documentation/19.0/content/applications/sales/point_of_sale/use.rst) | باز کردن، دلیل، شمردن، اختلاف، بستن |
| ورود ردیف با صفحه‌کلید | [خوانده‌شده] [BC](https://raw.githubusercontent.com/MicrosoftDocs/dynamics365smb-docs/main/business-central/ui-enter-data.md) | مسیر ثابت Enter، تکرار فاکتور قبلی |

*منتقل نمی‌شود:* زنجیرهٔ چندمرحله‌ای تأیید؛ مرحلهٔ اجباری سرنخ و فرصت؛ سلسله‌مراتب نقش و قاعدهٔ اشتراک؛ سفارش و حوالهٔ اجباری برای هر فروش.

### خرید و انبار
| اصل | پشتوانه | نتیجه برای بریس [پیشنهاد] |
|---|---|---|
| شروع از سفارش؛ درخواست و استعلام اختیاری | [خوانده‌شده] [ERPNext](https://github.com/frappe/erpnext_documentation/blob/master/erpnext_documentation/www/docs/v13/user/manual/en/stock/material-request.md) | درخواست خرید فقط وقتی تأییدکنندهٔ جدا هست |
| دو نوار: رسیده و فاکتورشده | [خوانده‌شده] [ERPNext](https://github.com/frappe/erpnext/blob/version-15/erpnext/controllers/status_updater.py) | وضعیت سفارش محاسبه می‌شود |
| تأیید سفارش، کار انبار را می‌سازد | [خوانده‌شده] [Odoo](https://github.com/odoo/documentation/blob/18.0/content/applications/inventory_and_mrp/purchase/manage_deals/rfq.rst) | «رسیدهای مورد انتظار امروز» در خانهٔ انباردار |
| ثبت آنچه واقعاً رسید | [خوانده‌شده] [ERPNext](https://github.com/frappe/erpnext_documentation/blob/master/erpnext_documentation/www/docs/v13/user/manual/en/stock/purchase-receipt.md) | پذیرفته، ردشده، مانده؛ بیشتر از سفارش پیش‌فرض بسته |
| نام بردن از مغایرت؛ توقف فقط هنگام ثبت یا پرداخت | [خوانده‌شده] [BC](https://github.com/MicrosoftDocs/dynamics365smb-docs/blob/main/business-central/match-purchase-invoice-drafts-to-orders.md)، [Odoo](https://github.com/odoo/documentation/blob/18.0/content/applications/inventory_and_mrp/purchase/manage_deals/control_bills.rst) | «۱۲ فاکتور شده، ۱۰ رسیده» |
| هر گام گوشی: یک دستور، یک عدد، یک تأیید | [خوانده‌شده] [Odoo](https://github.com/odoo/documentation/blob/18.0/content/applications/inventory_and_mrp/barcode/operations/receipts_deliveries.rst) | رسید و شمارش روی گوشی، بدون نیاز به دستگاه بارکدخوان |
| شمردن، اصلاح نیست | [خوانده‌شده] [Odoo](https://github.com/odoo/documentation/blob/18.0/content/applications/inventory_and_mrp/barcode/operations/adjustments.rst)، [ERPNext](https://github.com/frappe/erpnext/blob/version-15/erpnext/stock/doctype/stock_reconciliation/stock_reconciliation.json) | شمارش کور، سپس اختلاف، دلیل، نفر دوم |
| هر عدد موجودی، سندهای پشتش را باز کند | [خوانده‌شده] [BC](https://github.com/MicrosoftDocs/dynamics365smb-docs/blob/main/business-central/inventory-how-availability-overview.md) | موجود، رزرو، آزاد، در راه |
| بهای کالا از سرور پنهان شود | [خوانده‌شده] [Odoo](https://github.com/odoo/odoo/blob/18.0/addons/stock_account/models/stock_quant.py) | بریس امروز این کار را می‌کند؛ نگه داشته شود |

*منتقل نمی‌شود:* جای‌گذاری خودکار و موج برداشت؛ رسید سه‌مرحله‌ای پیش‌فرض؛ مناقصه؛ ماتریس رواداری؛ امتیازدهی وزنی تأمین‌کننده؛ ردیابی بچ برای همهٔ کالاها.

### حسابداری، خزانه و تأیید
| اصل | پشتوانه | نتیجه برای بریس [پیشنهاد] |
|---|---|---|
| ثبت یک بار، اصلاح با برگشت | [خوانده‌شده] [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/finance-how-reverse-journal-posting) | همان قاعدهٔ امروز بریس |
| دو قفل: نرم با دلیل و مهلت، سخت و پایانی | [خوانده‌شده] [Odoo](https://www.odoo.com/documentation/18.0/applications/finance/accounting/reporting/year_end.html) | «قفل ماه» و «بستن سال» دو کار جدا |
| دریافت از تخصیص جدا | [خوانده‌شده] [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/receivables-how-apply-sales-transactions-manually) | قدیمی‌ترین اول، ویرایش‌پذیر، مانده آشکار |
| «ثبت شد» یعنی «در بانک است» نیست | [خوانده‌شده] [Odoo](https://www.odoo.com/documentation/18.0/applications/finance/accounting/payments.html) | وضعیت «در انتظار تطبیق بانک» |
| چک یک سند با وضعیت و تاریخچه | [خوانده‌شده] [Odoo آرژانتین](https://www.odoo.com/documentation/18.0/applications/finance/fiscal_localizations/argentina.html)، [BC فرانسه](https://learn.microsoft.com/en-us/dynamics365/business-central/localfunctionality/france/how-to-set-up-payment-classes) | مسیر وضعیت ثابت و آماده، نه قابل ساختن توسط کاربر |
| پیشنهاد با دلیل؛ پذیرش با انسان | [خوانده‌شده] [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/faqs-bank-reconciliation) | تطبیق بانک |
| شماره حساب تازه نامطمئن است | [خوانده‌شده] [Odoo](https://www.odoo.com/documentation/18.0/applications/finance/accounting/payments/batch.html) | تأیید نفر دوم پیش از نخستین پرداخت |
| اول تطبیق، بعد یادآوری بدهی | [خوانده‌شده] [Odoo](https://www.odoo.com/documentation/18.0/applications/finance/accounting/payments/follow_up.html) | قول فعال، یادآور را نگه می‌دارد |
| بستن ماه: فهرست زنده که به قفل می‌رسد | [خوانده‌شده] همان Odoo year-end | صفحهٔ «بستن ماه» |
| وظایفِ جدانشدنی را نشان بده و به بازبینی بفرست | [فقط خلاصه] [GAO](https://www.gao.gov/assets/gao-25-107721.pdf) | فهرست «بدون بازبینی نفر دوم» |

*منتقل نمی‌شود:* زنجیرهٔ اجباری؛ سازندهٔ گردش کار؛ مراحل پرداخت قابل تنظیم؛ سطوح نامحدود اخطار و جریمه؛ ثبت خودکار بر پایهٔ امتیاز اطمینان.

### منابع انسانی، دسترسی و راه‌اندازی
| اصل | پشتوانه | نتیجه برای بریس [پیشنهاد] |
|---|---|---|
| نقش، دامنه، دسترسی به فیلد و چیدمان چهار چیز جدا | [خوانده‌شده] [Odoo](https://www.odoo.com/documentation/18.0/developer/reference/backend/security.html)، [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/admin-users-profiles-roles) | مدل بخش ۲-۲ |
| دامنه روی انتساب | [خوانده‌شده] [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/ui-define-granular-permissions) | جدول انتساب |
| رد پیش‌فرض، بررسی در سرور | [خوانده‌شده] [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) | اصل موجود بریس |
| توضیح هر دسترسی | [خوانده‌شده] [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/ui-define-granular-permissions) | «چون فروشندهٔ شعبهٔ مرکزی است» |
| دیدن برنامه به جای شخص، فقط خواندنی | [فقط خلاصه] [BambooHR](https://bamboohr.screenstepslive.com/a/562621) | «نمایش از دید این همکار» |
| دعوت با وضعیت، مهلت، ارسال دوباره و لغو | [خوانده‌شده] [GitHub](https://docs.github.com/en/organizations/managing-membership-in-your-organization/inviting-users-to-join-your-organization)، [GOV.UK](https://design-system.service.gov.uk/patterns/confirm-an-email-address/) | جایگزین «رمز موقت» امروز |
| غیرفعال و واگذاری کار، نه حذف | [خوانده‌شده] [BC](https://learn.microsoft.com/en-us/dynamics365/business-central/ui-how-users-permissions) | مسیر «پایان همکاری» |
| هرگز صفر مالک | [خوانده‌شده] [GitHub](https://docs.github.com/en/organizations/managing-peoples-access-to-your-organization-with-roles/roles-in-an-organization) | پیشنهاد مالک دوم |
| اول مانع‌های حقوق؛ محاسبه، تأیید، ثبت و پرداخت جدا | [خوانده‌شده] [Odoo](https://www.odoo.com/documentation/18.0/applications/hr/payroll/payslips.html)، [Gusto](https://github.com/Gusto/gusto-python-client/blob/main/gusto_embedded/docs/sdks/payrolls/README.md) | صفحهٔ اجرای حقوق |
| پرسش کم، پیش‌گزینش بر پایهٔ صنف، باقی بعداً | [خوانده‌شده] [ERPNext](https://github.com/frappe/erpnext/blob/develop/erpnext/public/js/setup_wizard.js)، [Odoo](https://www.odoo.com/documentation/18.0/applications/finance/accounting/get_started.html) | راه‌اندازی دوصفحه‌ای |
| خاموش کردن بخش، داده را پاک نکند | [خوانده‌شده] در [Odoo](https://www.odoo.com/documentation/18.0/applications/general/apps_modules.html) حذف برنامه داده‌اش را هم می‌برد | در بریس فقط پنهان شود |

هشدار دربارهٔ فهرست راه‌اندازی: یک فروشندهٔ نرم‌افزار گزارش می‌دهد که میانهٔ تکمیل چنین فهرست‌هایی میان ۱۸۸ مشتری‌اش ۱۰٫۱٪ است ([فقط خلاصه] [Userpilot](https://userpilot.com/blog/?p=197841)). آمار فروشنده است و قابل تعمیم نیست؛ ولی طراحی نباید به پایان رسیدن فهرست وابسته باشد.

### محیط کار و سامانهٔ طراحی
| اصل | پشتوانه | نتیجه برای بریس [پیشنهاد] |
|---|---|---|
| عدد خانه برابر فهرستی که باز می‌کند | [خوانده‌شده] [BC](https://github.com/MicrosoftDocs/dynamics365smb-devitpro-pb/blob/main/dev-itpro/developer/devenv-cues-action-tiles.md) | آزمون خودکار برای هر عدد |
| ترتیب خانه: منتظر من، ساختن، بینش | [خوانده‌شده] [BC](https://github.com/MicrosoftDocs/dynamics365smb-devitpro-pb/blob/main/dev-itpro/developer/devenv-designing-role-centers.md)، [SAP Fiori](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/overview-page-8a069ff.md) | قالب میز کار |
| فهرست کار از فهرست گزارش جدا | [خوانده‌شده] [SAP Fiori](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/worklist-page-d1d588f.md) | دو قالب صفحه |
| یک صف تأیید | [خوانده‌شده] [BC](https://github.com/MicrosoftDocs/dynamics365smb-docs/blob/main/business-central/across-how-use-approval-workflows.md) | با دلیل، واگذاری و نتیجهٔ ناقص |
| اعداد راست‌چین، سربرگ ثابت | [خوانده‌شده] [GOV.UK](https://github.com/alphagov/govuk-design-system/blob/main/src/components/table/index.md) | در راست‌به‌چپ هم راست فیزیکی |
| برگشت اگر شدنی است، تأیید اگر گران است، برگشت سند اگر ثبت شده | [خوانده‌شده] [Apple](https://developer.apple.com/design/human-interface-guidelines/alerts)، [Carbon](https://github.com/carbon-design-system/carbon-website/blob/main/src/pages/patterns/common-actions/index.mdx) | سه الگوی ثابت |
| خلاصهٔ خطا بالای فرم، همراه پیام کنار فیلد | [خوانده‌شده] [GOV.UK](https://github.com/alphagov/govuk-design-system/blob/main/src/components/error-summary/index.md) | قالب فرم |
| جدا نگه داشتن کد، تلفن و مبلغ در متن راست‌به‌چپ | [خوانده‌شده] [W3C](https://github.com/w3c/i18n-drafts/blob/gh-pages/articles/inline-bidi-markup/index.en.html) | جزء مشترک با `bdi` |
| شیشه فقط روی لایهٔ شناور | [خوانده‌شده] [Apple](https://developer.apple.com/design/human-interface-guidelines/materials)، [Microsoft](https://github.com/MicrosoftDocs/windows-dev-docs/blob/docs/hub/apps/design/style/acrylic.md) | نه در کارت و جدول |
| هدف دست‌کم ۲۴ پیکسل؛ لمسی ۴۴؛ تضاد ۴٫۵ به ۱ | [خوانده‌شده] WCAG [2.5.8](https://github.com/w3c/wcag/blob/main/guidelines/sc/22/target-size-minimum.html)، [1.4.3](https://github.com/w3c/wcag/blob/main/guidelines/sc/20/contrast-minimum.html)؛ [Apple](https://developer.apple.com/design/human-interface-guidelines/accessibility) | آزمون خودکار |
| پاسخ زیر ۲۰۰ میلی‌ثانیه؛ حرکت ۸۰ تا ۲۵۰ | [خوانده‌شده] [web-vitals](https://github.com/GoogleChrome/web-vitals/blob/main/README.md)، [Fluent](https://github.com/microsoft/fluentui/blob/master/packages/tokens/src/global/durations.ts) | بودجهٔ کارایی |

**توصیه‌های رایج با پشتوانهٔ ضعیف** که مبنا قرار نگرفت: «همیشه درجا اعتبارسنجی کن» (GOV.UK می‌گوید تا زدن دکمه صبر کنید)؛ «شیشه همه‌جا شیک است» (خود Apple به خویشتن‌داری می‌خواند)؛ «اسکن خودکار یعنی دسترس‌پذیر» ([axe](https://github.com/dequelabs/axe-core/blob/develop/README.md) خودش میانگین ۵۷٪ می‌گوید)؛ «هفتاد درصد پوشش آزمون» (گویندهٔ آن عدد را ساختگی خوانده است).

## ۸-۳. موضوع‌های ایران که کارشناس باید تأیید کند

در این بخش هیچ نرخ، مهلت یا مبلغی نیامده است، چون هیچ صفحهٔ رسمی باز نشد.

| موضوع | آنچه دیده شد (فقط خلاصه) | پرسش از کارشناس | اثر بر محصول |
|---|---|---|---|
| **چک الکترونیکی** (فوری) | خبرگزاری‌ها به نقل از یک مقام بانک مرکزی: صدور دسته‌چک کاغذی تازه از مرداد ۱۴۰۶ متوقف می‌شود و برگه‌های پیشین معتبر می‌ماند ([مهر](https://www.mehrnews.com/news/7056274/)، [زومان](https://www.zoomon.ir/news/8120-central-bank-electronic-check-roadmap-phaseout/))؛ جزئیات گزارش‌ها یکسان نیست | قاعدهٔ امروز، قالب شناسه، مراحل برگشت، اجازهٔ اتصال نرم‌افزار | نوع چک (کاغذی یا الکترونیکی) باید از حالا در دادهٔ چک باشد |
| صیاد | اطلاعیه‌های بانک مرکزی دربارهٔ ثبت انتقال ([۲۱۴۴۴](https://cbi.ir/showitem/21444.aspx)) | ثبت، تأیید و مهلت | فیلد شناسه و وضعیت «ثبت در صیاد» که کاربر خودش می‌زند |
| سامانهٔ مؤدیان | گزارش‌ها دربارهٔ نوع صورتحساب با هم نمی‌خوانند ([مهر](https://www.mehrnews.com/news/5774265/)، [بیتوته](https://www.beytoote.com/scientific/laws/electronic-tax-01invoice.html)) | چه کسی کدام نوع را می‌دهد؛ اصلاح و ابطال؛ راه ارسال | تا آن زمان فقط وضعیت ارسال نگهداری شود |
| ارزش افزوده | نرخ با قانون بودجه عوض می‌شود؛ نتایج ۱۴۰۵ متناقض است | نرخ جاری، کالای معاف، مهلت‌ها | نرخ تاریخ‌دار و قابل ویرایش؛ هرگز ثابت در کد |
| بیمه و مالیات حقوق | فهرست ماهانهٔ بیمه و فهرست جدای مالیات ([تأمین اجتماعی](https://tamin.ir/News/Item/46457)، [سازمان مالیاتی](https://tax.gov.ir/action/do/show/16)) | نرخ، سقف، مهلت، قالب فایل، معافیت کارگاه کوچک | جدول نرخ سالانه با تاریخ اعتبار و نام تأییدکننده |
| سال مالی | مادهٔ ۱۵۵ قانون مالیات‌های مستقیم ([قوانین](https://qavanin.ir/Law/PrintText/83372)) | اصلاحات جاری | پیش‌فرض فروردین، قابل تغییر |
