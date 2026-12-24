// 在 h265web.js 的 HTTP 解封装 Worker 内运行，每次 fetch 单独创建。
// WASM 解封装器接收 CodecID 12。只改其输入，保留原始时间戳、hvcC 和 NAL 数据。
// 只缓存未完整到达的标签头或 PreviousTagSize，不按网络声明的帧长分配内存。
export function createFlvInput() {
  let fileHeader = true
  let pending = new Uint8Array(0)
  let remaining = 0
  let skip = false
  let previousSize = 0
  let enabled = true

  return function push(bytes) {
    if (!enabled) return bytes
    if (bytes.length === 0 && pending.length) {
      enabled = false
      const tail = pending
      pending = new Uint8Array(0)
      return tail
    }
    if (pending.length) {
      const joined = new Uint8Array(pending.length + bytes.length)
      joined.set(pending)
      joined.set(bytes, pending.length)
      bytes = joined
      pending = new Uint8Array(0)
    }

    // 取流 Worker 独占本次读取的缓冲区。输出只会缩短，可以原地写回。
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let pos = 0
    let out = 0
    while (pos < bytes.length) {
      const available = bytes.length - pos
      if (fileHeader) {
        if (available < 9) break
        const offset = view.getUint32(5)
        if (bytes[0] !== 70 || bytes[1] !== 76 || bytes[2] !== 86 || offset < 9) {
          // Range responses that start inside a file and non-FLV routes can
          // still use this Worker. Leave their bytes untouched permanently.
          enabled = false
          return bytes
        }
        fileHeader = false
        remaining = offset + 4 // 文件头、扩展字段、PreviousTagSize0
      }
      if (remaining) {
        const count = Math.min(remaining, available)
        if (!skip) {
          if (out !== pos) bytes.copyWithin(out, pos, pos + count)
          out += count
        }
        pos += count
        remaining -= count
        continue
      }
      if (previousSize) {
        if (available < 4) break
        view.setUint32(out, previousSize)
        previousSize = 0
        out += 4
        pos += 4
        continue
      }

      if (available < 11) break
      const size = view.getUint32(pos) & 0xffffff
      const video = pos + 11
      skip = false
      if (bytes[pos] === 9 && size >= 5) {
        if (available < 16) break
        const flags = bytes[video]
        if ((flags & 0x80) && view.getUint32(video + 1) === 0x68766331) { // hvc1
          const packet = flags & 15
          if (packet === 4) {
            // Metadata 不属于解码数据，旧解封装器会将它误判为其他视频编码。
            skip = true
          } else if (packet <= 3) {
            bytes[video] = (flags & 0x70) | 12
            bytes[video + 1] = packet === 3 ? 1 : packet
            if (packet === 1) {
              // CodedFrames 自带三字节有符号 CTS，原样保留，移除多出的三个头字节。
              if (size < 8) throw new Error('Truncated HEVC composition time')
              view.setUint32(pos, 0x09000000 | (size - 3))
              bytes.copyWithin(out, pos, video + 2)
              out += 13
              pos += 16
              remaining = size - 5
              previousSize = 11 + size - 3
              continue
            }
            // SequenceStart / SequenceEnd / CodedFramesX 的 CTS 均为零。
            bytes.fill(0, video + 2, video + 5)
          }
        }
      }
      remaining = 11 + size + 4
    }
    if (pos < bytes.length) pending = bytes.slice(pos)
    return bytes.subarray(0, out)
  }
}
