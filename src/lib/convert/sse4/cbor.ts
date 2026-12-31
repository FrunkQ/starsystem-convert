// THE CORNER OF CBOR AN SSE4 EVENT USES (RFC 8949, canonical form): whole numbers, text, bytes,
// lists, maps, doubles, true, false and null. A whole number beyond 2^53 comes back as a bigint: a
// universe's seconds are about 4.4e17 today, where a double is only good to the minute.
export type Cbor = null | boolean | number | bigint | string | Uint8Array | Cbor[] | { [k: string]: Cbor };

const utf8 = new TextDecoder('utf-8');

export function decodeCbor(bytes: Uint8Array): Cbor {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (n: number) => {
    if (n > bytes.length - at) throw new Error('an event in this file ends part way through');
  };
  const size = (n: number | bigint): number => {
    const v = Number(n);
    need(v);
    return v;
  };
  const item = (depth: number): Cbor => {
    if (depth > 64) throw new Error('an event in this file is nested too deeply');
    need(1);
    const head = bytes[at++];
    const major = head >> 5;
    const info = head & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22 || info === 23) return null;
      if (info === 27) { need(8); at += 8; return view.getFloat64(at - 8); }
      if (info === 26) { need(4); at += 4; return view.getFloat32(at - 4); }
      throw new Error('an event in this file holds a value this tool does not know');
    }
    let n: number | bigint;
    if (info < 24) n = info;
    else if (info === 24) { need(1); n = view.getUint8(at); at += 1; }
    else if (info === 25) { need(2); n = view.getUint16(at); at += 2; }
    else if (info === 26) { need(4); n = view.getUint32(at); at += 4; }
    else if (info === 27) {
      need(8);
      const big = view.getBigUint64(at);
      at += 8;
      n = big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
    } else throw new Error('an event in this file is written in a form this tool does not know');
    switch (major) {
      case 0: return n;
      case 1: return typeof n === 'bigint' ? -1n - n : -1 - n;
      case 2: { const l = size(n); at += l; return bytes.slice(at - l, at); }
      case 3: { const l = size(n); at += l; return utf8.decode(bytes.subarray(at - l, at)); }
      case 4: { const l = size(n); const out: Cbor[] = []; for (let i = 0; i < l; i++) out.push(item(depth + 1)); return out; }
      case 5: {
        const l = size(n);
        // No prototype: a key here is whatever the file says, `__proto__` included.
        const out: { [k: string]: Cbor } = Object.create(null);
        for (let i = 0; i < l; i++) { const k = item(depth + 1); out[String(k)] = item(depth + 1); }
        return out;
      }
      default: return item(depth + 1); // a tag: its content is the value
    }
  };
  return item(0);
}
