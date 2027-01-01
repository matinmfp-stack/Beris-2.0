import { normalizePersianText, toAsciiDigits, WORD_NUMBERS } from '../../src/engine/persian.ts';

/**
 * Reads the party and the goods of a spoken order («۱۲ روغن، ۲۴ رب و ۳۰ ماکارونی») against the lists of the business.
 * Words are compared whole, every quantity belongs to one product, and what is not certain is asked about: a draft is
 * confirmed with one press, so a row that was guessed or dropped would be posted (SAL-05).
 */

interface Named {
  name: string;
}
interface Goods extends Named {
  unit: string;
}

const SEPARATOR = '|';
const wordsOf = (text: string): string[] =>
  normalizePersianText(toAsciiDigits(text))
    .replace(/(\d)[٫/](?=\d)/g, '$1.')
    .replace(/(\d)[٬,](?=\d{3}(?!\d))/g, '$1')
    .replace(/\.(?!\d)/g, ' ')
    .replace(/[،,؛;\n]/g, ` ${SEPARATOR} `)
    .replace(/[«»"()!؟?:-]/g, ' ')
    .replace(/(\d)(?=[آ-ی])/g, '$1 ')
    .split(/\s+/)
    .filter(Boolean);

/** «دستکش‌ها» and «برنجی» are still the word of the list; «امیدواری» is not «امید». */
const sameWord = (said: string, listed: string): boolean => said === listed || said === `${listed}ی` || said === `${listed}ها` || said === `${listed}های`;

const HONORIFICS = new Set(['اقای', 'اقا', 'خانم', 'شرکت', 'فروشگاه', 'سوپرمارکت', 'هایپر', 'بیمارستان', 'کلینیک', 'دکتر', 'مهندس']);
const UNITS = new Set(['تا', 'عدد', 'دانه', 'کارتن', 'بسته', 'جعبه', 'کیسه', 'کیلو', 'کیلوگرم', 'گرم', 'بطری', 'قوطی', 'گونی', 'شل', 'حلب', 'متر', 'لیتر', 'باکس', 'رول', 'جفت', 'دست', 'دستگاه', 'شاخه', 'طاقه', 'پالت']);
/** Counts any single thing, whatever its unit is called. */
const ANY_UNIT = new Set(['تا', 'عدد', 'دانه']);
const NOT_A_QUANTITY = new Set(['روز', 'روزه', 'ماه', 'ماهه', 'هفته', 'ساعت', 'درصد', '٪', '%', 'تومان', 'تومن', 'ریال', 'هزار', 'میلیون', 'ملیون', 'میلیارد', 'ملیارد']);
const NUMBER_OF_SOMETHING = new Set(['شماره', 'ساعت', 'تاریخ']);
const SENTENCE_WORDS = new Set(
  ('برای به از را رو با تا در و هم که لطفا لطفاً یک یه این ان همین بزن بزنید کن کنید کنم بکن بده بدهید بنویس بنویسید بساز بسازید صادر ثبت اماده بگیر بفرست بفرستید ' +
    'فاکتور پیش فروش بفروش بفروشید خرید بخر بخرید سفارش پیشفاکتور نسیه نقد نقدی چک چکی کارت کارتی بانک انتقال مهلت سررسید امروز فردا پس ماه هفته اینده بعد ' +
    'جدید همراه تعداد مقدار هر کدام قیمت قیمتی مشتری تامین کننده عزیز ممنون مرسی سلام')
    .split(' ')
    .concat([...UNITS, ...HONORIFICS, ...NOT_A_QUANTITY])
);

const theseFit = (found: Named[]): string => found.slice(0, 4).map((f) => `«${f.name}»`).join(' یا ');

/** One entry of a list by what somebody called it: the full name first, else the only one that fits. */
export function findByName<T extends Named>(list: T[], said: string): { found?: T; several?: T[] } {
  const words = wordsOf(said);
  if (words.length === 0) return {};
  const full = list.filter((entry) => wordsOf(entry.name).join(' ') === words.join(' '));
  if (full.length === 1) return { found: full[0] };
  const fits = full.length > 1 ? full : list.filter((entry) => {
    const name = wordsOf(entry.name);
    return words.every((word) => name.some((listed) => sameWord(word, listed)));
  });
  return fits.length === 1 ? { found: fits[0] } : fits.length > 1 ? { several: fits } : {};
}

/**
 * How many words of the sentence, from this place on, are words of this name. A number at the end is the quantity
 * («برنج ۱۰ کیسه»), unless the quantity was said before the name («۳ شیر ۵»).
 */
function covered(sentence: string[], at: number, name: string[]): number {
  let length = 0;
  while (at + length < sentence.length && name.some((word) => sameWord(sentence[at + length], word))) length += 1;
  const before = sentence[at - 1] ?? '';
  const quantitySaid = /^\d/.test(before) || UNITS.has(before) || before in WORD_NUMBERS;
  while (!quantitySaid && length > 0 && length < name.length && /^\d/.test(sentence[at + length - 1])) length -= 1;
  return length;
}

/** A part of a name is enough when it fits one person and is no ordinary word of an order. `wholeName` asks for all of it. */
export function partyInSentence<T extends Named>(text: string, parties: T[], { wholeName = false } = {}): { party?: T; problemFa?: string } {
  const sentence = wordsOf(text);
  let best = 0;
  let fits: T[] = [];
  for (const party of parties) {
    const name = wordsOf(party.name.replace(/\([^)]*\)/g, ' ')).filter((word) => !HONORIFICS.has(word));
    if (name.length === 0) continue;
    const length = Math.max(0, ...sentence.map((_, at) => {
      const here = covered(sentence, at, name);
      return here === name.length || sentence.slice(at, at + here).some((word) => !SENTENCE_WORDS.has(word)) ? here : 0;
    }));
    if (length === 0 || length < best || (wholeName && length < name.length)) continue;
    if (length > best) fits = [];
    best = length;
    fits.push(party);
  }
  if (fits.length === 1) return { party: fits[0] };
  return fits.length > 1 ? { problemFa: `کدام طرف‌حساب: ${theseFit(fits)}؟ نام را کامل بنویسید.` } : {};
}

export interface SpokenItems<T extends Goods> {
  items: Array<{ product: T; qty: number }>;
  /** Why no draft can be made from this sentence, as a question for the person. */
  problemFa?: string;
  /** Words that stand in the list of goods and are in no row. */
  leftOut: string[];
}

type Part<T> = { kind: 'goods'; at: number; end: number; product?: T; several?: T[] } | { kind: 'number'; at: number; end: number; qty: number | null; unit?: string };

export function itemsInSentence<T extends Goods>(text: string, products: T[], partyName = ''): SpokenItems<T> {
  const names = products.map((product) => ({ product, name: wordsOf(product.name).filter((word) => word !== SEPARATOR) })).filter((n) => n.name.length > 0);
  const partyWords = wordsOf(partyName);
  const sentence = wordsOf(text);
  const partyAt = partyWords.length > 0 ? sentence.findIndex((_, i) => covered(sentence, i, partyWords) > 0) : -1;
  if (partyAt >= 0) sentence.splice(partyAt, covered(sentence, partyAt, partyWords), 'مشتری');

  const parts: Part<T>[] = [];
  for (let i = 0; i < sentence.length; ) {
    const word = sentence[i];
    // Goods first, so that a number or an «و» inside a name («شیر ۵ لیتری») stays with the name.
    const begins = names.filter(({ name }) => sameWord(word, name[0]) && !(SENTENCE_WORDS.has(word) && covered(sentence, i, name) < 2));
    if (begins.length > 0) {
      const lengths = begins.map(({ name }) => covered(sentence, i, name));
      const length = Math.max(...lengths, 1);
      let fits = begins.filter((_, k) => Math.max(lengths[k], 1) === length);
      const whole = fits.filter(({ name }) => name.length === length);
      if (whole.length === 1) fits = whole;
      parts.push({ kind: 'goods', at: i, end: i + length, ...(fits.length === 1 ? { product: fits[0].product } : { several: fits.map((f) => f.product) }) });
      i += length;
      continue;
    }
    const number = numberAt(sentence, i);
    if (number && !NOT_A_QUANTITY.has(sentence[number.end]) && !NUMBER_OF_SOMETHING.has(sentence[i - 1])) {
      const unit = UNITS.has(sentence[number.end]) ? sentence[number.end] : undefined;
      // «یک» and «دو» are also ordinary words: they count only before a unit or before goods.
      const spelled = !/^\d/.test(word);
      const goodsNext = names.some(({ name }) => sentence[number.end] !== undefined && sameWord(sentence[number.end], name[0]));
      if (!spelled || unit || goodsNext) parts.push({ kind: 'number', at: i, end: number.end + (unit ? 1 : 0), qty: number.value, unit });
      i = number.end + (unit ? 1 : 0);
      continue;
    }
    i = number ? number.end + 1 : i + 1;
  }

  const items: SpokenItems<T>['items'] = [];
  const problems: string[] = [];
  const goods = parts.filter((p) => p.kind === 'goods');
  for (const part of goods) if (part.several) problems.push(`کدام کالا: ${theseFit(part.several)}؟ نام را کامل بنویسید.`);

  const pair = (thing: Extract<Part<T>, { kind: 'goods' }>, number: Extract<Part<T>, { kind: 'number' }>) => {
    const product = thing.product;
    if (!product) return;
    if (number.qty === null || !Number.isSafeInteger(number.qty) || number.qty <= 0) problems.push(`تعداد «${product.name}» خوانده نشد. آن را با عدد صحیح بنویسید.`);
    else if (number.unit && !ANY_UNIT.has(number.unit) && !wordsOf(product.unit).includes(number.unit)) {
      problems.push(`«${product.name}» در فهرست کالا با واحد «${product.unit}» است. تعداد را به ${product.unit} بنویسید.`);
    } else items.push({ product, qty: number.qty });
  };

  // Within each part of the list, goods and quantities come in turn: «۱۲ روغن ۲۴ رب» or «روغن ۱۲ تا رب ۲۴ تا».
  const inParts = new Map<number, Part<T>[]>();
  const breaks = sentence.flatMap((word, i) => (word === SEPARATOR || (word === 'و' && !parts.some((p) => p.at <= i && i < p.end)) ? [i] : []));
  for (const part of parts) {
    const key = breaks.filter((b) => b < part.at).length;
    inParts.set(key, [...(inParts.get(key) ?? []), part]);
  }
  for (const group of inParts.values()) {
    const inTurn = group.every((part, i) => i === 0 || part.kind !== group[i - 1].kind);
    if (inTurn && group.length % 2 === 0) {
      for (let i = 0; i < group.length; i += 2) {
        const [a, b] = [group[i], group[i + 1]];
        if (a.kind === 'goods' && b.kind === 'number') pair(a, b);
        else if (a.kind === 'number' && b.kind === 'goods') pair(b, a);
      }
      continue;
    }
    const lone = group.length === 1 ? group[0] : undefined;
    if (lone?.kind === 'number') {
      const named = sentence.slice(lone.end, breaks.find((b) => b >= lone.end) ?? sentence.length).filter((word) => !SENTENCE_WORDS.has(word)).join(' ');
      problems.push(named ? `«${named}» در فهرست کالا پیدا نشد. نام را همان‌طور که ثبت شده بنویسید یا اول کالا را اضافه کنید.` : `عدد ${sentence[lone.at]} برای کدام کالاست؟`);
    } else if (lone?.kind === 'goods') {
      if (lone.product) problems.push(`تعداد «${lone.product.name}» گفته نشده است. چند ${lone.product.unit}؟`);
    } else problems.push('تعداد هر کالا را کنار نام خودش بنویسید، مثل «۱۲ روغن، ۲۴ رب».');
  }

  const leftOut = goods.length === 0 ? [] : listedWords(sentence, parts, breaks);
  return { items, leftOut, ...(problems.length > 0 ? { problemFa: problems[0] } : {}) };
}

/** Parts of the list, between two separators or after the first goods, whose words are neither goods nor ordinary words. */
function listedWords(sentence: string[], parts: Array<{ at: number; end: number }>, breaks: number[]): string[] {
  const edges = [-1, ...breaks, sentence.length];
  const left: string[] = [];
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const [from, to] = [edges[i] + 1, edges[i + 1]];
    if (parts.some((p) => p.at >= from && p.at < to)) continue;
    const words = sentence.slice(from, to).filter((word) => !SENTENCE_WORDS.has(word) && !/^\d/.test(word));
    if (words.length > 0) left.push(words.join(' '));
  }
  return left;
}

/** A number in digits or in words («بیست و چهار», «یک و نیم»); null where it is not a whole number of things. */
function numberAt(sentence: string[], at: number): { value: number | null; end: number } | null {
  if (/^\d/.test(sentence[at])) return { value: /^\d+$/.test(sentence[at]) ? Number(sentence[at]) : null, end: at + 1 };
  if (sentence[at] === 'نیم' || sentence[at] === 'نصف') return { value: null, end: at + 1 };
  let value = WORD_NUMBERS[sentence[at]];
  if (value === undefined) return null;
  let end = at + 1;
  let last = value;
  while (sentence[end] === 'و') {
    const next = sentence[end + 1];
    if (next === 'نیم') return { value: null, end: end + 2 };
    const add = WORD_NUMBERS[next];
    if (add === undefined || add >= last || last < 20) break;
    value += add;
    last = add;
    end += 2;
  }
  return { value, end };
}
