import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMailCommand, type MailErrorCode } from '../src/mailCommand/parseMailCommand.ts'

const shop = '表追加,店舗,架空店,35.25,-140'
const product = "表追加,商品,001,'架空パン',120.50,99.9,0,'2000-02-29','23:59:59','00:00:00'"
const parse = (body: string) => parseMailCommand('SDGS', body)
function reject(body: string, code: MailErrorCode) {
  assert.deepEqual(parse(body), { kind: 'error', code })
}

test('店舗と座標の両端、空白、末尾改行', () => {
  assert.deepEqual(parse(shop), { kind: 'shop', name: '架空店', latitude: 35.25, longitude: -140 })
  for (const sign of [-1, 1]) {
    const latitude = sign * 90
    const longitude = sign * 180
    assert.deepEqual(parse(['表追加', '店舗', " '架空店' ", latitude, longitude].join(',') + '\r\n'),
      { kind: 'shop', name: '架空店', latitude, longitude })
  }
})

test('商品全項目と先頭ゼロ、うるう日、未解釈の時刻を保持する', () => {
  assert.deepEqual(parse(product), {
    kind: 'product', shopId: '001', productName: '架空パン', regularPrice: '120.50',
    discountPrice: '99.9', stock: 0, date: '2000-02-29', startTime: '23:59:59', endTime: '00:00:00',
  })
  assert.equal(parse('表追加,商品,A,架空品,5,5,1,2024-02-29,10:00,11:00').kind, 'product')
})

test('件名、命令、対象、項目数と必須名', () => {
  assert.deepEqual(parseMailCommand('SDGS ', shop), { kind: 'error', code: 'invalid_subject' })
  for (const verb of ['直接', '再作成', '全自動', '削除', '更新', '未知']) {
    reject(shop.replace('表追加', verb), 'unknown_command')
  }
  reject('表追加,住所,架空町', 'unknown_target')
  for (const body of [shop, product]) {
    reject(body + ',', 'field_count')
    reject(body.slice(0, body.lastIndexOf(',')), 'field_count')
  }
  reject('表追加,店舗,架空店,架空町', 'field_count')
  reject(shop.replace('架空店', '　'), 'missing_field')
  reject(product.replace('001', ' '), 'missing_field')
  reject(product.replace('架空パン', ' '), 'missing_field')
})

test('数値の形式、範囲、精度と価格の大小', () => {
  for (const bad of ['', 'NaN', 'Infinity', '3x', '1e2', '0x10', '9007199254740992', '-181']) {
    reject(shop.replace('35.25', bad), 'invalid_coordinates')
    reject(shop.replace('-140', bad), 'invalid_coordinates')
    reject(product.replace('120.50', bad), 'invalid_price')
    reject(product.replace('99.9', bad), 'invalid_price')
    reject(product.replace(',0,', ',' + bad + ','), 'invalid_stock')
  }
  reject(shop.replace('35.25', '90.000000000000001'), 'invalid_coordinates')
  reject(shop.replace('-140', '180.1'), 'invalid_coordinates')
  reject(product.replace(',0,', ',1.5,'), 'invalid_stock')
  reject(product.replace('99.9', '120.501'), 'discount_exceeds_price')
})

test('暦日と時分秒', () => {
  for (const bad of ['1900-02-29', '2025-02-29', '2024-04-31', '2024-00-01', '2024-1-01', '']) {
    reject(product.replace('2000-02-29', bad), 'invalid_date')
  }
  for (const bad of ['24:00', '00:60', '00:00:60', '1:10', '12:00Z', '']) {
    reject(product.replace('23:59:59', bad), 'invalid_time')
    reject(product.replace('00:00:00', bad), 'invalid_time')
  }
})

test('複数行、署名、制御文字、引用符、過大入力', () => {
  reject('', 'empty_body')
  reject('　\r\n', 'empty_body')
  for (const suffix of ['\n' + product, '\r\n-- 架空署名', '\n\n', '\0', '\t', '\u2028', '\u200b', '，', '"']) {
    reject(shop + suffix, 'invalid_syntax')
  }
  reject(shop.replace('架空店', "'架空店"), 'invalid_syntax')
  reject(' '.repeat(4097), 'too_long')
  reject(shop.replace('架空店', 'a'.repeat(257)), 'too_long')
})

test('命令として拒否し、名称内では文字列のまま保持し、失敗に入力を含めない', () => {
  for (const value of ['DROP TABLE fictitious', '<script>throw 1</script>']) {
    reject(value, 'unknown_command')
    const body = shop.replace('架空店', value)
    assert.deepEqual(parse(body), { kind: 'shop', name: value, latitude: 35.25, longitude: -140 })
    reject(body + 'x', 'invalid_coordinates')
  }
})
