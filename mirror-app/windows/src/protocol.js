// iOS版の Shared/Wire.swift・Shared/Pairing.swift と同じ通信形式。
// [長さ 4バイト(BE)] [種類 1バイト] [本体]
import { createHmac, randomInt } from 'node:crypto';

export const SERVICE_TYPE = 'miserumirror';
export const DEFAULT_PORT = 47810;
export const MessageType = { frame: 1, ack: 2, stop: 3, requestKeyframe: 4 };
const MAX_LENGTH = 8 * 1024 * 1024;
const PSK_IDENTITY = 'MiseruMirror';

export const newCode = () => String(randomInt(1_000_000)).padStart(6, '0');

export function encodeMessage(type, body = Buffer.alloc(0)) {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(body.length + 1);
  header[4] = type;
  return Buffer.concat([header, body]);
}

export class MessageParser {
  #chunks = [];
  #size = 0;

  append(chunk) {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    const messages = [];
    while (this.#size >= 4) {
      const length = this.#peek(4).readUInt32BE();
      if (length < 1 || length > MAX_LENGTH) throw new Error('malformed message');
      if (this.#size < 4 + length) break;
      const data = this.#peek(4 + length);
      const type = data[4];
      if (type < 1 || type > 4) throw new Error('malformed message');
      messages.push({ type, body: data.subarray(5, 4 + length) });
      this.#chunks[0] = data.subarray(4 + length);
      this.#size -= 4 + length;
    }
    return messages;
  }

  /** 先頭の塊が必ずcountバイト以上になるようにして返す。 */
  #peek(count) {
    if (this.#chunks[0].length < count) this.#chunks = [Buffer.concat(this.#chunks)];
    return this.#chunks[0];
  }
}

/** 6桁コードから作った共通鍵のTLS設定。コードが違う相手とは接続が成立しない。 */
export function tlsOptions(code) {
  const psk = createHmac('sha256', code).update('MiseruMirror-v1').digest();
  return {
    common: { ciphers: 'PSK-AES128-GCM-SHA256', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' },
    server: { pskCallback: (_socket, identity) => (identity === PSK_IDENTITY ? psk : null) },
    client: {
      pskCallback: () => ({ psk, identity: PSK_IDENTITY }),
      checkServerIdentity: () => undefined, // 証明書ではなく共通鍵で相手を確かめている
    },
  };
}
