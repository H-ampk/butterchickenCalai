export type ShopCommand = {
  kind: 'shop'
  name: string
  latitude: number
  longitude: number
}

export type ProductCommand = {
  kind: 'product'
  shopId: string
  productName: string
  regularPrice: string
  discountPrice: string
  stock: number
  date: string
  startTime: string
  endTime: string
}

export type MailErrorCode =
  | 'invalid_subject' | 'too_long' | 'empty_body' | 'invalid_syntax'
  | 'unknown_command' | 'unknown_target' | 'field_count' | 'missing_field'
  | 'invalid_coordinates' | 'invalid_price' | 'discount_exceeds_price'
  | 'invalid_stock' | 'invalid_date' | 'invalid_time'

function failure(code: MailErrorCode) {
  return { kind: 'error', code } as const
}

export type MailResult = ShopCommand | ProductCommand | ReturnType<typeof failure>

export function isMailSubject(subject: string): boolean {
  return subject === 'SDGS'
}

function splitBody(body: string): string[] | ReturnType<typeof failure> {
  if (body.length > 4096) return failure('too_long')
  const line = body.replace(/\r?\n$/, '')
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}，"]/u.test(line)) return failure('invalid_syntax')
  if (!line.trim()) return failure('empty_body')
  const fields = line.split(',').map(field => field.trim())
  if (fields.some(field => field.length > 256)) return failure('too_long')
  return fields
}

// Python の例にある単引用符は文字列・日付・時刻の外側一組だけ許す。
function unquote(value: string): string {
  return value.replace(/^'([^']*)'$/, '$1').trim()
}

function coordinate(value: string, limit: number): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null
  const n = Number(value)
  // 境界の外側や微小値が浮動小数点への変換で境界値・0になる場合も除く。
  if (Math.abs(n) > limit || (Math.abs(n) === limit && /\.\d*[1-9]/.test(value))) return null
  if (n === 0 && /[1-9]/.test(value)) return null
  return n
}

function parseShop(fields: string[]): MailResult {
  if (fields.length !== 5) return failure('field_count')
  const name = unquote(fields[2])
  if (!name) return failure('missing_field')
  if (name.includes("'")) return failure('invalid_syntax')
  const latitude = coordinate(fields[3], 90)
  const longitude = coordinate(fields[4], 180)
  if (latitude === null || longitude === null) return failure('invalid_coordinates')
  return { kind: 'shop', name, latitude, longitude }
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
}

const time = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/

// 単位は未決定。小数点を除いた係数を安全整数に制限し、比較時だけ桁を合わせる。
function decimal(value: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const coefficient = BigInt(whole + fraction)
  if (coefficient > Number.MAX_SAFE_INTEGER) return null
  return { coefficient, scale: 10n ** BigInt(fraction.length) }
}

function parseProduct(fields: string[]): MailResult {
  if (fields.length !== 10) return failure('field_count')
  const [, , shopId, productName, regularPrice, discountPrice, quantity, date, startTime, endTime] =
    fields.map((field, i) => i === 2 || i === 3 || i >= 7 ? unquote(field) : field)
  if (!shopId || !productName) return failure('missing_field')
  if ([shopId, productName, date, startTime, endTime].some(s => s.includes("'"))) {
    return failure('invalid_syntax')
  }
  const regular = decimal(regularPrice)
  const discount = decimal(discountPrice)
  if (!regular || !discount) return failure('invalid_price')
  if (discount.coefficient * regular.scale > regular.coefficient * discount.scale) {
    return failure('discount_exceeds_price')
  }
  const stock = Number(quantity)
  if (!/^\d+$/.test(quantity) || !Number.isSafeInteger(stock)) return failure('invalid_stock')
  if (!validDate(date)) return failure('invalid_date')
  if (!time.test(startTime) || !time.test(endTime)) return failure('invalid_time')
  return {
    kind: 'product', shopId, productName, regularPrice, discountPrice, stock,
    date, startTime, endTime,
  }
}

/** 構文と値だけを検査する。送信者の権限、座標の確認、登録・公開の可否は別途判定する。 */
export function parseMailCommand(subject: string, body: string): MailResult {
  if (!isMailSubject(subject)) return failure('invalid_subject')
  const fields = splitBody(body)
  if (!Array.isArray(fields)) return fields
  if (fields[0] !== '表追加') return failure('unknown_command')
  switch (fields[1]) {
    case '店舗': return parseShop(fields)
    case '商品': return parseProduct(fields)
    default: return failure('unknown_target')
  }
}
