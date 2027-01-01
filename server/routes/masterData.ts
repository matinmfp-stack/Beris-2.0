import type { Express } from 'express';
import { logPartyActivityTx } from '../services/partyService.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { PartyType } from '../../src/engine/types.ts';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { requireRole, resolveEffectiveAuthContext } from '../services/authorizationService.ts';
import { seesWholeBusiness } from '../services/actorAuthorization.ts';
import { appendAuditLog, db } from '../db.ts';
import { assertKindChangeAllowed, parseProductKind } from '../services/catalogKindService.ts';
import { HttpServiceError } from '../services/invoiceLifecycleService.ts';
import {
  assertSkuFree,
  sanitizeStringArray,
  sanitizeTechnicalSpecs,
  sanitizeVariants,
} from '../services/productCatalogService.ts';
import { assertCanEditParty, canSetPartyTerms, withoutPartyTerms } from '../services/partyAccess.ts';
import { settlePriceReviewsTx } from '../services/priceReviewService.ts';
import { runInTransaction } from '../services/transaction.ts';
import { assertExpectedVersion, validateBase64Image, VersionConflictError } from '../middleware/security.ts';

export function validateOptionalImageDataUrl(imageDataUrl: unknown): string | null | undefined {
  if (imageDataUrl === undefined) return undefined;
  if (imageDataUrl === null || imageDataUrl === '') return null;
  if (typeof imageDataUrl !== 'string') {
    throw new Error('فرمت تصویر کالا نامعتبر است.');
  }
  const match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
  if (!match) {
    throw new Error('تصویر کالا باید با فرمت استاندارد JPG، PNG یا WebP بارگذاری شود.');
  }
  const checked = validateBase64Image(imageDataUrl, match[1]);
  return `data:${checked.mimeType};base64,${checked.cleanBase64}`;
}

const PRICE_FIELDS = [
  ['unitPriceRial', 'unit_price_rial'],
  ['wholesalePriceRial', 'wholesale_price_rial'],
  ['institutionalPriceRial', 'institutional_price_rial'],
  ['vipPriceRial', 'vip_price_rial'],
] as const;

const PRICE_NAMES: Record<(typeof PRICE_FIELDS)[number][0], string> = {
  unitPriceRial: 'قیمت فروش',
  wholesalePriceRial: 'قیمت عمده',
  institutionalPriceRial: 'قیمت سازمانی',
  vipPriceRial: 'قیمت مشتری ویژه',
};

/**
 * Drops the selling prices from an edit by someone who may not set them. The form always sends them back,
 * rounded to whole tomans, so only a real difference is refused.
 */
function withoutPrices(existing: Record<string, unknown>, body: Record<string, unknown>): Record<string, unknown> {
  const same = (sent: unknown, stored: unknown): boolean => {
    const was = Number(stored ?? 0);
    return [was, Math.floor(was / 10) * 10, Math.round(was / 10) * 10].includes(Number(sent ?? 0));
  };
  const refuse = (): never => {
    throw new HttpServiceError(403, 'تغییر قیمت فروش فقط با مالک یا حسابدار است.');
  };
  const next = { ...body };
  for (const [field, column] of PRICE_FIELDS) {
    if (body[field] !== undefined && !same(body[field], existing[column])) refuse();
    delete next[field];
  }
  if (body.variants !== undefined) {
    const stored = sanitizeVariants(JSON.parse(String(existing.variants_json || '[]')));
    next.variants = sanitizeVariants(body.variants).map((variant) => {
      const before = stored.find((v) => v.id === variant.id)?.priceRial;
      if (!same(variant.priceRial, before)) refuse();
      return { ...variant, priceRial: before };
    });
  }
  return next;
}

export function registerMasterDataRoutes(app: Express): void {
  // 1. Update Full Product Catalog Item
  app.put(
    '/api/products/:id',
    requireAuth,
    requireRole(['owner', 'accountant', 'warehouse', 'buyer']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      // Deliberately excludes image_data_url (large base64); it is only touched when a new image is sent.
      const existing = db
        .prepare(
          `SELECT id, sku, barcode, name, unit, purchase_unit, sale_unit, units_per_box, boxes_per_carton,
                  packaging_type, unit_price_rial, wholesale_price_rial, institutional_price_rial, vip_price_rial,
                  cost_price_rial, min_stock_threshold, safety_stock, reorder_point, lead_time_days,
                  brand, model, size_spec, color_spec, category, sub_category, technical_specs_json,
                  storage_condition, storage_location, variants_json, similar_product_ids_json,
                  substitute_product_ids_json, track_batches, kind, version
           FROM products WHERE id = ? AND business_id = ?`
        )
        .get(String(req.params.id), s.businessId) as Record<string, unknown> | undefined;

      if (!existing) {
        res.status(404).json({ error: 'کالای مورد نظر یافت نشد.' });
        return;
      }

      let body = { ...((req.body ?? {}) as Record<string, unknown>) };
      const auth = resolveEffectiveAuthContext(db, s);
      const costVisible = auth.scopes.costPriceAllowed;
      // The client shows zero to people who may not see the cost and sends it back; never store that.
      if (!costVisible) delete body.costPriceRial;
      try {
        assertExpectedVersion(
          body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
          Number(existing.version ?? 1),
          existing
        );
      } catch (err) {
        if (err instanceof VersionConflictError) {
          const record =
            (db.prepare('SELECT * FROM products WHERE id = ? AND business_id = ?')
              .get(String(existing.id), s.businessId) as Record<string, unknown> | undefined) ?? existing;
          res.status(409).json({
            error: err.message,
            serverVersion: err.serverVersion,
            serverRecord: costVisible ? record : { ...record, cost_price_rial: 0 },
          });
          return;
        }
        throw err;
      }

      if (!seesWholeBusiness(auth)) {
        try {
          body = withoutPrices(existing, body);
        } catch (err) {
          if (!(err instanceof HttpServiceError)) throw err;
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
      }

      const name = body.name !== undefined ? String(body.name).trim() : String(existing.name);
      if (name.length < 2) {
        res.status(400).json({ error: 'نام کالا الزامی است.' });
        return;
      }

      const kind = body.kind === undefined ? parseProductKind(existing.kind) : parseProductKind(body.kind);
      try {
        assertKindChangeAllowed(db, s.businessId, String(existing.id), kind);
      } catch (err) {
        if (!(err instanceof HttpServiceError)) throw err;
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      const isService = kind === 'service';

      const numInt = (val: unknown, fallback: number | null): number | null => {
        if (val === undefined) return fallback;
        if (val === null || val === '') return null;
        const n = Number(val);
        if (!Number.isSafeInteger(n) || n < 0) {
          throw new Error('مقادیر عددی قیمت، موجودی و ضرایب باید عدد صحیح نامنفی باشند.');
        }
        return n;
      };

      let validatedImage: string | null | undefined;
      try {
        // Skip (expensive) validation when the client simply echoes the stored image back.
        const unchangedImage =
          typeof body.imageDataUrl === 'string' &&
          body.imageDataUrl.length > 0 &&
          db
            .prepare('SELECT 1 AS ok FROM products WHERE id = ? AND business_id = ? AND image_data_url = ?')
            .get(String(existing.id), s.businessId, body.imageDataUrl) !== undefined;
        validatedImage = unchangedImage ? undefined : validateOptionalImageDataUrl(body.imageDataUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تصویر نامعتبر است.' });
        return;
      }

      let salePrice: number;
      let costPrice: number;
      let minThr: number;
      let wholesalePrice: number | null;
      let institutionalPrice: number | null;
      let vipPrice: number | null;
      let safetyStock: number | null;
      let reorderPoint: number | null;
      let leadTimeDays: number | null;
      let unitsPerBox: number | null;
      let boxesPerCarton: number | null;

      try {
        salePrice = numInt(body.unitPriceRial, Number(existing.unit_price_rial)) ?? 0;
        costPrice = numInt(body.costPriceRial, Number(existing.cost_price_rial)) ?? 0;
        minThr = numInt(body.minStockThreshold, Number(existing.min_stock_threshold)) ?? 0;
        wholesalePrice = numInt(body.wholesalePriceRial, (existing.wholesale_price_rial as number | null) ?? null);
        institutionalPrice = numInt(
          body.institutionalPriceRial,
          (existing.institutional_price_rial as number | null) ?? null
        );
        vipPrice = numInt(body.vipPriceRial, (existing.vip_price_rial as number | null) ?? null);
        safetyStock = numInt(body.safetyStock, (existing.safety_stock as number | null) ?? null);
        reorderPoint = numInt(body.reorderPoint, (existing.reorder_point as number | null) ?? minThr);
        leadTimeDays = numInt(body.leadTimeDays, (existing.lead_time_days as number | null) ?? null);
        unitsPerBox = numInt(body.unitsPerBox, (existing.units_per_box as number | null) ?? null);
        boxesPerCarton = numInt(body.boxesPerCarton, (existing.boxes_per_carton as number | null) ?? null);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'مقدار عددی نامعتبر' });
        return;
      }

      // A service keeps no stock and has no cost of goods, whatever the form sent along.
      if (isService) {
        costPrice = 0;
        minThr = 0;
        safetyStock = null;
        reorderPoint = null;
      }

      const nowIso = new Date().toISOString();
      const nextVersion = Number(existing.version ?? 1) + 1;
      const sku = body.sku !== undefined ? String(body.sku).trim() || String(existing.sku) : String(existing.sku);
      // Only a changed code is checked, so two old products that share one can still be saved.
      if (sku !== String(existing.sku)) {
        try {
          assertSkuFree(db, s.businessId, sku, String(existing.id));
        } catch (err) {
          if (!(err instanceof HttpServiceError)) throw err;
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
      }
      const unit = body.unit !== undefined ? String(body.unit).trim() || 'عدد' : String(existing.unit);

      const techSpecsJson =
        body.technicalSpecs !== undefined
          ? JSON.stringify(sanitizeTechnicalSpecs(body.technicalSpecs))
          : (existing.technical_specs_json as string | null);
      const variantsJson =
        body.variants !== undefined
          ? JSON.stringify(sanitizeVariants(body.variants))
          : (existing.variants_json as string | null);
      const similarJson =
        body.similarProductIds !== undefined
          ? JSON.stringify(sanitizeStringArray(body.similarProductIds).filter((pid) => pid !== String(existing.id)))
          : (existing.similar_product_ids_json as string | null);
      const substituteJson =
        body.substituteProductIds !== undefined
          ? JSON.stringify(sanitizeStringArray(body.substituteProductIds).filter((pid) => pid !== String(existing.id)))
          : (existing.substitute_product_ids_json as string | null);

      db.prepare(
        `UPDATE products SET
          sku = ?, barcode = ?, name = ?, unit = ?, purchase_unit = ?, sale_unit = ?,
          units_per_box = ?, boxes_per_carton = ?, packaging_type = ?,
          unit_price_rial = ?, wholesale_price_rial = ?, institutional_price_rial = ?, vip_price_rial = ?, cost_price_rial = ?,
          min_stock_threshold = ?, safety_stock = ?, reorder_point = ?, lead_time_days = ?,
          brand = ?, model = ?, size_spec = ?, color_spec = ?, category = ?, sub_category = ?,
          technical_specs_json = ?, storage_condition = ?, storage_location = ?,
          image_data_url = CASE WHEN ? = 1 THEN ? ELSE image_data_url END, variants_json = ?, similar_product_ids_json = ?, substitute_product_ids_json = ?,
          track_batches = ?, kind = ?, version = ?, updated_at = ?
        WHERE id = ? AND business_id = ?`
      ).run(
        sku,
        body.barcode !== undefined ? String(body.barcode || '').trim() || null : (existing.barcode as string | null),
        name,
        unit,
        body.purchaseUnit !== undefined
          ? String(body.purchaseUnit || '').trim() || null
          : (existing.purchase_unit as string | null),
        body.saleUnit !== undefined ? String(body.saleUnit || '').trim() || null : (existing.sale_unit as string | null),
        unitsPerBox,
        boxesPerCarton,
        body.packagingType !== undefined
          ? String(body.packagingType || '').trim() || null
          : (existing.packaging_type as string | null),
        salePrice,
        wholesalePrice,
        institutionalPrice,
        vipPrice,
        costPrice,
        minThr,
        safetyStock,
        reorderPoint,
        leadTimeDays,
        body.brand !== undefined ? String(body.brand || '').trim() || null : (existing.brand as string | null),
        body.model !== undefined ? String(body.model || '').trim() || null : (existing.model as string | null),
        body.sizeSpec !== undefined ? String(body.sizeSpec || '').trim() || null : (existing.size_spec as string | null),
        body.colorSpec !== undefined ? String(body.colorSpec || '').trim() || null : (existing.color_spec as string | null),
        body.category !== undefined ? String(body.category || '').trim() || null : (existing.category as string | null),
        body.subCategory !== undefined
          ? String(body.subCategory || '').trim() || null
          : (existing.sub_category as string | null),
        techSpecsJson,
        body.storageCondition !== undefined
          ? String(body.storageCondition || '').trim() || null
          : (existing.storage_condition as string | null),
        body.storageLocation !== undefined
          ? String(body.storageLocation || '').trim() || null
          : (existing.storage_location as string | null),
        validatedImage !== undefined ? 1 : 0,
        validatedImage ?? null,
        variantsJson,
        similarJson,
        substituteJson,
        isService ? 0 : body.trackBatches !== undefined ? (body.trackBatches ? 1 : 0) : Number(existing.track_batches ?? 0),
        kind,
        nextVersion,
        nowIso,
        String(existing.id),
        s.businessId
      );

      // A sale price written here answers the question a dearer purchase left about this product.
      if (
        salePrice !== Number(existing.unit_price_rial) ||
        wholesalePrice !== ((existing.wholesale_price_rial as number | null) ?? null) ||
        institutionalPrice !== ((existing.institutional_price_rial as number | null) ?? null) ||
        vipPrice !== ((existing.vip_price_rial as number | null) ?? null)
      ) {
        settlePriceReviewsTx(db, s.businessId, [String(existing.id)], s.userId, 'changed', nowIso);
      }

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ویرایش اطلاعات کاتالوگ کالا',
        targetType: 'product',
        targetId: String(existing.id),
        summary: `مشخصات کاتالوگ «${name}» (کد ${sku}) به‌روزرسانی شد`,
      });

      res.json({ ok: true, id: String(existing.id), kind, version: nextVersion });
    }
  );

  // 1b. The selling prices of several goods at once: what a person confirmed after reading an offer, or typed in its place.
  app.post(
    '/api/products/prices',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      // The same people who may set a price on the page of a product, and nobody else.
      if (!seesWholeBusiness(resolveEffectiveAuthContext(db, s))) {
        res.status(403).json({ error: 'تغییر قیمت فروش فقط با مالک یا حسابدار است.' });
        return;
      }
      const body = (req.body ?? {}) as { changes?: unknown; kept?: unknown };
      // `kept`: goods whose price the person looked at after a dearer purchase and left as it is.
      const kept = body.kept === undefined ? [] : body.kept;
      const sent = body.changes === undefined && Array.isArray(kept) && kept.length > 0 ? [] : body.changes;
      try {
        if (!Array.isArray(sent) || !Array.isArray(kept) || sent.length + kept.length === 0 || sent.length > 500 || kept.length > 500) {
          throw new HttpServiceError(400, 'قیمتی برای تغییر فرستاده نشده است.');
        }
        if (kept.some((id) => typeof id !== 'string')) throw new HttpServiceError(400, 'فهرست کالاها خوانا نیست؛ قیمتی عوض نشد.');
        const seen = new Set<string>();
        const done = runInTransaction(db, () => {
          const find = db.prepare(
            'SELECT id, name, sku, unit_price_rial, wholesale_price_rial, institutional_price_rial, vip_price_rial, version FROM products WHERE id = ? AND business_id = ?'
          );
          const nowIso = new Date().toISOString();
          for (const raw of sent as Array<Record<string, unknown>>) {
            const productId = typeof raw?.productId === 'string' ? raw.productId : '';
            const existing = productId ? (find.get(productId, s.businessId) as Record<string, unknown> | undefined) : undefined;
            if (!existing) throw new HttpServiceError(404, 'یکی از کالاها پیدا نشد؛ قیمتی عوض نشد.');
            if (seen.has(productId)) throw new HttpServiceError(400, `«${String(existing.name)}» دو بار فرستاده شده است؛ قیمتی عوض نشد.`);
            seen.add(productId);
            const sets: string[] = [];
            const values: number[] = [];
            const said: string[] = [];
            for (const [field, column] of PRICE_FIELDS) {
              if (raw[field] === undefined) continue;
              const next = Number(raw[field]);
              // A price is raised or lowered here, never taken away: that is done on the page of the product.
              if (!Number.isSafeInteger(next) || next <= 0) {
                throw new HttpServiceError(400, `قیمت «${String(existing.name)}» باید عدد صحیح و بیشتر از صفر باشد؛ قیمتی عوض نشد.`);
              }
              const was = Number(existing[column] ?? 0);
              if (next === was) continue;
              sets.push(`${column} = ?`);
              values.push(next);
              said.push(`${PRICE_NAMES[field]} از ${formatToman(was, { withUnit: false })} به ${formatToman(next, { withUnit: false })} تومان`);
            }
            if (PRICE_FIELDS.every(([field]) => raw[field] === undefined)) {
              throw new HttpServiceError(400, `برای «${String(existing.name)}» قیمتی فرستاده نشده است؛ قیمتی عوض نشد.`);
            }
            if (!sets.length) continue;
            db.prepare(`UPDATE products SET ${sets.join(', ')}, version = ?, updated_at = ? WHERE id = ? AND business_id = ?`).run(
              ...values,
              Number(existing.version ?? 1) + 1,
              nowIso,
              productId,
              s.businessId
            );
            appendAuditLog({
              businessId: s.businessId,
              userId: s.userId,
              userName: s.name,
              userRole: s.role,
              action: 'تغییر قیمت فروش کالا',
              targetType: 'product',
              targetId: productId,
              summary: `«${String(existing.name)}» (کد ${String(existing.sku)}): ${said.join('؛ ')}`,
            });
          }
          // Whatever was sent for a product is the person's answer to the question a dearer purchase left about it.
          settlePriceReviewsTx(db, s.businessId, [...seen], s.userId, 'changed', nowIso);
          return { changed: seen.size, kept: settlePriceReviewsTx(db, s.businessId, kept as string[], s.userId, 'kept', nowIso) };
        });
        res.json({ ok: true, ...done });
      } catch (err) {
        if (!(err instanceof HttpServiceError)) throw err;
        res.status(err.statusCode).json({ error: err.message });
      }
    }
  );

  // 2. Link / Update Supplier for Product
  app.post(
    '/api/products/:id/suppliers',
    requireAuth,
    requireRole(['owner', 'accountant', 'warehouse', 'buyer']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const product = db
        .prepare('SELECT id, name FROM products WHERE id = ? AND business_id = ?')
        .get(String(req.params.id), s.businessId) as { id: string; name: string } | undefined;
      if (!product) {
        res.status(404).json({ error: 'کالا یافت نشد.' });
        return;
      }

      const {
        supplierId,
        supplierSku = '',
        lastQuotedPriceRial,
        minOrderQty = 1,
        leadTimeDays = 3,
        paymentTermsDays = 30,
        isPrimary = false,
        lastQuotedDateIso = todayIsoDate(),
        notes = '',
      } = req.body ?? {};

      const supplier = db
        .prepare('SELECT id, name, type FROM parties WHERE id = ? AND business_id = ?')
        .get(String(supplierId || ''), s.businessId) as { id: string; name: string; type: PartyType } | undefined;

      if (!supplier) {
        res.status(400).json({ error: 'تأمین‌کننده معتبر انتخاب نشده است.' });
        return;
      }

      // No price is no price (kept as 0). Nothing stands in for what the supplier said.
      const withoutPrice = lastQuotedPriceRial === undefined || lastQuotedPriceRial === null || lastQuotedPriceRial === '';
      const quotedPrice = withoutPrice ? 0 : Number(lastQuotedPriceRial);
      const moq = Math.max(1, Number(minOrderQty) || 1);
      const lead = Math.max(0, Number(leadTimeDays) || 0);
      const terms = Math.max(0, Number(paymentTermsDays) || 0);
      if (!Number.isSafeInteger(quotedPrice) || (!withoutPrice && quotedPrice <= 0)) {
        res.status(400).json({ error: 'قیمت تأمین‌کننده باید بیشتر از صفر باشد. اگر قیمتی نگرفته‌اید، آن را خالی بگذارید.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const linkResult = runInTransaction(db, () => {
      if (isPrimary) {
        db.prepare('UPDATE product_suppliers SET is_primary = 0 WHERE product_id = ? AND business_id = ?').run(
          product.id,
          s.businessId
        );
      }

      const existingLink = db
        .prepare(
          `SELECT id, last_quoted_price_rial AS price, last_quoted_date_iso AS day
           FROM product_suppliers WHERE product_id = ? AND supplier_id = ? AND business_id = ?`
        )
        .get(product.id, supplier.id, s.businessId) as { id: string; price: number; day: string } | undefined;

      if (existingLink) {
        db.prepare(
          `UPDATE product_suppliers SET
            supplier_name = ?, supplier_sku = ?, last_quoted_price_rial = ?, min_order_qty = ?,
            lead_time_days = ?, payment_terms_days = ?, is_primary = ?, last_quoted_date_iso = ?,
            notes = ?, updated_at = ?
          WHERE id = ? AND business_id = ?`
        ).run(
          supplier.name,
          String(supplierSku).trim() || null,
          withoutPrice ? existingLink.price : quotedPrice,
          Math.trunc(moq),
          Math.trunc(lead),
          Math.trunc(terms),
          isPrimary ? 1 : 0,
          // An earlier quote keeps its own date, or it would look fresh.
          withoutPrice ? existingLink.day : String(lastQuotedDateIso || todayIsoDate()),
          String(notes).trim() || null,
          nowIso,
          existingLink.id,
          s.businessId
        );
        return { id: existingLink.id, updated: true };
      }

      const id = `ps_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      db.prepare(
        `INSERT INTO product_suppliers (
          id, business_id, product_id, supplier_id, supplier_name, supplier_sku,
          last_quoted_price_rial, min_order_qty, lead_time_days, payment_terms_days,
          is_primary, last_quoted_date_iso, notes, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        s.businessId,
        product.id,
        supplier.id,
        supplier.name,
        String(supplierSku).trim() || null,
        quotedPrice,
        Math.trunc(moq),
        Math.trunc(lead),
        Math.trunc(terms),
        isPrimary ? 1 : 0,
        String(lastQuotedDateIso || todayIsoDate()),
        String(notes).trim() || null,
        nowIso
      );
      return { id, updated: false };
      });

      if (linkResult.updated) {
        res.json(linkResult);
        return;
      }
      const id = linkResult.id;

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'اتصال تأمین‌کننده به کالا',
        targetType: 'product',
        targetId: product.id,
        summary: `تأمین‌کننده «${supplier.name}» برای «${product.name}» ثبت شد`,
      });

      res.json({ id, updated: false });
    }
  );

  // 3. Remove Product Supplier Link
  app.delete(
    '/api/products/:id/suppliers/:linkId',
    requireAuth,
    requireRole(['owner', 'accountant', 'warehouse', 'buyer']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const result = db
        .prepare('DELETE FROM product_suppliers WHERE id = ? AND product_id = ? AND business_id = ?')
        .run(String(req.params.linkId), String(req.params.id), s.businessId);
      if (result.changes === 0) {
        res.status(404).json({ error: 'ارتباط تأمین‌کننده یافت نشد.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  // 4. Update Full Customer / Supplier Dossier
  app.put(
    '/api/parties/:id',
    requireAuth,
    requireRole(['owner', 'accountant', 'salesperson', 'buyer']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const existing = db
        .prepare('SELECT * FROM parties WHERE id = ? AND business_id = ?')
        .get(String(req.params.id), s.businessId) as Record<string, unknown> | undefined;

      if (!existing) {
        res.status(404).json({ error: 'پرونده مشتری یا تأمین‌کننده یافت نشد.' });
        return;
      }

      let body = (req.body ?? {}) as Record<string, unknown>;
      try {
        // Before the version check: a conflict answer carries the whole record.
        const auth = assertCanEditParty(db, s, {
          type: existing.type as PartyType,
          assignedSalespersonId: (existing.assigned_salesperson_id as string | null) ?? null,
        });
        if (!canSetPartyTerms(auth)) {
          body = withoutPartyTerms(existing, body);
          if (body.type !== undefined && body.type !== existing.type) {
            throw new HttpServiceError(403, 'تغییر نوع طرف‌حساب فقط با مالک یا حسابدار است.');
          }
        }
        assertExpectedVersion(
          body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
          Number(existing.version ?? 1),
          existing
        );
      } catch (err) {
        if (err instanceof VersionConflictError) {
          res.status(409).json({
            error: err.message,
            serverVersion: err.serverVersion,
            serverRecord: err.serverRecord,
          });
          return;
        }
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        throw err;
      }

      const name = body.name !== undefined ? String(body.name).trim() : String(existing.name);
      if (name.length < 2) {
        res.status(400).json({ error: 'نام طرف‌حساب الزامی است.' });
        return;
      }

      const creditLimit =
        body.creditLimitRial !== undefined
          ? Number(body.creditLimitRial)
          : Number(existing.credit_limit_rial ?? 0);
      if (!Number.isSafeInteger(creditLimit) || creditLimit < 0) {
        res.status(400).json({ error: 'سقف اعتبار باید عدد صحیح نامنفی باشد.' });
        return;
      }

      const discountBps =
        body.contractDiscountBps !== undefined
          ? Math.max(0, Math.min(5000, Math.trunc(Number(body.contractDiscountBps) || 0)))
          : Number(existing.contract_discount_bps ?? 0);

      const paymentTerms =
        body.paymentTermsDays !== undefined
          ? Math.max(0, Math.trunc(Number(body.paymentTermsDays) || 0))
          : Number(existing.payment_terms_days ?? 30);

      let assignedSalesName =
        body.assignedSalespersonName !== undefined
          ? String(body.assignedSalespersonName || '').trim() || null
          : (existing.assigned_salesperson_name as string | null);
      const assignedSalesId =
        body.assignedSalespersonId !== undefined
          ? String(body.assignedSalespersonId || '').trim() || null
          : (existing.assigned_salesperson_id as string | null);
      if (assignedSalesId && (!assignedSalesName || body.assignedSalespersonId !== undefined)) {
        const u = db
          .prepare('SELECT name FROM users WHERE id = ? AND business_id = ?')
          .get(assignedSalesId, s.businessId) as { name: string } | undefined;
        if (u) assignedSalesName = u.name;
      }

      const nowIso = new Date().toISOString();
      const nextVersion = Number(existing.version ?? 1) + 1;
      const partyType =
        body.type === 'supplier' || body.type === 'both' || body.type === 'customer'
          ? body.type
          : (existing.type as PartyType);

      db.prepare(
        `UPDATE parties SET
          name = ?, type = ?, phone = ?, secondary_phone = ?, contact_person = ?, email = ?,
          address = ?, city = ?, postal_code = ?, national_or_economic_id = ?,
          credit_limit_rial = ?, payment_terms_days = ?, organization_type = ?, customer_group = ?,
          pricing_tier = ?, contract_discount_bps = ?,
          assigned_salesperson_id = ?, assigned_salesperson_name = ?,
          supplied_categories_json = ?, supplied_brands_json = ?,
          last_contact_iso = ?, next_follow_up_iso = ?, follow_up_note = ?,
          notes = ?, version = ?, updated_at = ?
        WHERE id = ? AND business_id = ?`
      ).run(
        name,
        partyType,
        body.phone !== undefined ? String(body.phone || '').trim() : String(existing.phone ?? ''),
        body.secondaryPhone !== undefined
          ? String(body.secondaryPhone || '').trim() || null
          : (existing.secondary_phone as string | null),
        body.contactPerson !== undefined
          ? String(body.contactPerson || '').trim() || null
          : (existing.contact_person as string | null),
        body.email !== undefined ? String(body.email || '').trim() || null : (existing.email as string | null),
        body.address !== undefined ? String(body.address || '').trim() || null : (existing.address as string | null),
        body.city !== undefined ? String(body.city || '').trim() || null : (existing.city as string | null),
        body.postalCode !== undefined
          ? String(body.postalCode || '').trim() || null
          : (existing.postal_code as string | null),
        body.nationalOrEconomicId !== undefined
          ? String(body.nationalOrEconomicId || '').trim()
          : String(existing.national_or_economic_id ?? ''),
        creditLimit,
        paymentTerms,
        body.organizationType !== undefined
          ? String(body.organizationType || 'retail')
          : String(existing.organization_type ?? 'retail'),
        body.customerGroup !== undefined
          ? String(body.customerGroup || '').trim() || null
          : (existing.customer_group as string | null),
        body.pricingTier !== undefined ? String(body.pricingTier || 'standard') : String(existing.pricing_tier ?? 'standard'),
        discountBps,
        assignedSalesId,
        assignedSalesName,
        body.suppliedCategories !== undefined
          ? JSON.stringify(sanitizeStringArray(body.suppliedCategories))
          : (existing.supplied_categories_json as string | null),
        body.suppliedBrands !== undefined
          ? JSON.stringify(sanitizeStringArray(body.suppliedBrands))
          : (existing.supplied_brands_json as string | null),
        body.lastContactIso !== undefined
          ? String(body.lastContactIso || '').trim() || null
          : (existing.last_contact_iso as string | null),
        body.nextFollowUpIso !== undefined
          ? String(body.nextFollowUpIso || '').trim() || null
          : (existing.next_follow_up_iso as string | null),
        body.followUpNote !== undefined
          ? String(body.followUpNote || '').trim() || null
          : (existing.follow_up_note as string | null),
        body.notes !== undefined ? String(body.notes || '').trim() : String(existing.notes ?? ''),
        nextVersion,
        nowIso,
        String(existing.id),
        s.businessId
      );

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ویرایش پرونده طرف‌حساب',
        targetType: 'party',
        targetId: String(existing.id),
        summary: `اطلاعات پرونده «${name}» به‌روزرسانی شد`,
      });

      res.json({ ok: true, id: String(existing.id), version: nextVersion });
    }
  );

  // 5. Log Customer / Supplier Activity (Call, Visit, Complaint, Buyer Note, Follow-up)
  app.post(
    '/api/parties/:id/activities',
    requireAuth,
    requireRole(['owner', 'accountant', 'salesperson', 'buyer']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      try {
        const id = logPartyActivityTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, String(req.params.id), req.body ?? {});
        res.json({ id });
      } catch (err) {
        if (!(err instanceof HttpServiceError)) throw err;
        res.status(err.statusCode).json({ error: err.message });
      }
    }
  );
}
