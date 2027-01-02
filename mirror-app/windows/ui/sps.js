'use strict';
// H.264のSPSに「フレームの並べ替えなし」と書き込む。
// この印がないと、デコーダーが次のフレームを待ち、静止した画面がいつまでも表示されない。
// 送る側はどれも並べ替えを使わない設定なので、常に正しい。

class BitReader {
  constructor(bits) { this.bits = bits; this.position = 0; }
  read(count) {
    if (this.position + count > this.bits.length) throw new Error('SPS too short');
    this.position += count;
    return this.bits.slice(this.position - count, this.position);
  }
  flag() { return this.read(1) === '1'; }
  number(count) { return parseInt(this.read(count), 2); }
  ue() {
    let zeros = 0;
    while (!this.flag()) zeros += 1;
    return zeros ? 2 ** zeros - 1 + this.number(zeros) : 0;
  }
  se() { const value = this.ue(); return value % 2 ? (value + 1) / 2 : -value / 2; }
}

const ueBits = (value) => {
  const binary = (value + 1).toString(2);
  return '0'.repeat(binary.length - 1) + binary;
};

function skipScalingLists(reader, count) {
  for (let list = 0; list < count; list += 1) {
    if (!reader.flag()) continue;
    let last = 8;
    let next = 8;
    for (let i = 0; i < (list < 6 ? 16 : 64); i += 1) {
      if (next !== 0) next = (last + reader.se() + 256) % 256;
      if (next !== 0) last = next;
    }
  }
}

function skipHrd(reader) {
  const count = reader.ue() + 1;
  reader.read(8);
  for (let i = 0; i < count; i += 1) { reader.ue(); reader.ue(); reader.flag(); }
  reader.read(20);
}

/** vui_parameters_present_flagの直前まで読み、参照フレーム数を返す。 */
function readUntilVui(reader) {
  const profile = reader.number(8);
  reader.read(16);
  reader.ue();
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
    const chroma = reader.ue();
    if (chroma === 3) reader.flag();
    reader.ue(); reader.ue(); reader.flag();
    if (reader.flag()) skipScalingLists(reader, chroma === 3 ? 12 : 8);
  }
  reader.ue();
  const orderType = reader.ue();
  if (orderType === 0) reader.ue();
  if (orderType === 1) {
    reader.flag(); reader.se(); reader.se();
    for (let i = reader.ue(); i > 0; i -= 1) reader.se();
  }
  const references = reader.ue();
  reader.flag(); reader.ue(); reader.ue();
  if (!reader.flag()) reader.flag();
  reader.flag();
  if (reader.flag()) for (let i = 0; i < 4; i += 1) reader.ue();
  return references;
}

/** VUIをbitstream_restriction_flagの直前まで読む。 */
function readVui(reader) {
  if (reader.flag() && reader.number(8) === 255) reader.read(32);
  if (reader.flag()) reader.flag();
  if (reader.flag()) { reader.read(4); if (reader.flag()) reader.read(24); }
  if (reader.flag()) { reader.ue(); reader.ue(); }
  if (reader.flag()) reader.read(65);
  const nal = reader.flag();
  if (nal) skipHrd(reader);
  const vcl = reader.flag();
  if (vcl) skipHrd(reader);
  if (nal || vcl) reader.flag();
  reader.flag();
}

function withoutReordering(sps) {
  try {
    const raw = [];
    for (let i = 1; i < sps.length; i += 1) {
      if (i > 2 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
      raw.push(sps[i]);
    }
    const bits = raw.map((value) => value.toString(2).padStart(8, '0')).join('');
    const reader = new BitReader(bits);
    const references = readUntilVui(reader);
    let out = `${bits.slice(0, reader.position)}1`;
    if (reader.flag()) {
      const start = reader.position;
      readVui(reader);
      out += bits.slice(start, reader.position);
    } else {
      out += '00000000'; // VUIの他の項目はすべて「なし」
    }
    out += `11${ueBits(0)}${ueBits(0)}${ueBits(16)}${ueBits(16)}${ueBits(0)}${ueBits(references)}1`;
    out = out.padEnd(Math.ceil(out.length / 8) * 8, '0');

    const result = [sps[0]];
    let zeros = 0;
    for (let i = 0; i < out.length; i += 8) {
      const value = parseInt(out.slice(i, i + 8), 2);
      if (zeros >= 2 && value <= 3) { result.push(3); zeros = 0; }
      result.push(value);
      zeros = value === 0 ? zeros + 1 : 0;
    }
    return new Uint8Array(result);
  } catch (error) {
    console.error(error);
    return sps; // 読めない形式なら元のまま使う
  }
}
