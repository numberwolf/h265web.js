import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createFlvInput } from './enhanced-flv.mjs'

const header = Buffer.from('464c5601050000000baffe00000000', 'hex') // 两字节扩展头
function tag(type, hex) {
  const data = Buffer.from(hex, 'hex')
  const bytes = Buffer.alloc(15 + data.length)
  bytes[0] = type
  bytes.writeUIntBE(data.length, 1, 3)
  bytes.writeUInt32BE(0x98765432, 4)
  data.copy(bytes, 11)
  bytes.writeUInt32BE(11 + data.length, bytes.length - 4)
  return bytes
}
function feed(chunks) {
  const push = createFlvInput()
  return Buffer.concat([...chunks.map(chunk => push(new Uint8Array(chunk))), push(new Uint8Array(0))])
}

test('每个可能的分片位置都保留 hvcC、帧类型、带符号 CTS、音频及标签长度', () => {
  const audio = tag(8, 'af011111')
  const script = tag(18, '09000000009068766331')
  const input = Buffer.concat([
    header, script, tag(9, '9068766331011122'), tag(9, 'd468766331ffee'),
    tag(9, '9368766331000000022601'), audio, tag(9, 'a168766331fffff6000000020201'),
    tag(9, '916876633100000a000000022601'), tag(9, 'a368766331000000020201'),
    tag(9, '9268766331')
  ])
  const expected = Buffer.concat([
    header, script, tag(9, '1c00000000011122'), tag(9, '1c01000000000000022601'), audio,
    tag(9, '2c01fffff6000000020201'), tag(9, '1c0100000a000000022601'),
    tag(9, '2c01000000000000020201'), tag(9, '1c02000000')
  ])
  for (let i = 0; i <= input.length; i++) {
    assert.deepEqual(feed([input.subarray(0, i), input.subarray(i)]), expected, 'cut=' + i)
  }
  assert.deepEqual(feed(Array.from(input, b => [b])), expected)
})

test('传统 AVC、CodecID 12、其他 FourCC 和音频原样透传，断开重连不继承残包', () => {
  const data = Buffer.concat([header, tag(9, '170000000001'), tag(9, '1c01000000ff'),
    tag(9, '906176303101'), tag(8, '72ff'), tag(8, '')])
  const first = createFlvInput()
  first(data.subarray(0, 18))
  assert.deepEqual(feed([data]), data)
  assert.deepEqual(feed(Array.from(data, b => [b])), data)
})

test('非 FLV 输入原样透传，缺少 CTS 的 CodedFrames 仍拒绝', () => {
  assert.deepEqual(feed([Buffer.alloc(2)]), Buffer.alloc(2))
  assert.deepEqual(feed([Buffer.alloc(9)]), Buffer.alloc(9))
  assert.throws(() => feed([header, tag(9, '91687663310102')]), /composition time/)
})

test('发布的 HTTP Worker 包含已测试的解析器，MSE 跳过视频元数据', () => {
  const sdk = readFileSync(new URL('../../static/h265web.js', import.meta.url), 'utf8')
  assert.ok(sdk.includes(createFlvInput.toString()))
  assert.ok(sdk.includes('this._parseHEVCVideoData(e,t,i,s,r,a,0);else if(2!==n&&4!==n)'))
})
