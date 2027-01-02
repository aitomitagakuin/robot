import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import { MessageParser, MessageType, encodeMessage, tlsOptions } from './protocol.js';

/** hostsを順に試し、最初につながったソケットを返す。 */
export async function connect({ hosts, port }, code, timeout = 5000) {
  let lastError = new Error('no address');
  for (const host of hosts) {
    try {
      return await connectOne(host, port, code, timeout);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function connectOne(host, port, code, timeout) {
  return new Promise((resolve, reject) => {
    const options = tlsOptions(code);
    const socket = tls.connect({ host, port, ...options.common, ...options.client });
    const fail = (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('timeout')), timeout);
    socket.once('error', fail);
    socket.once('close', () => fail(new Error('closed')));
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      socket.removeAllListeners('close');
      socket.off('error', fail);
      socket.on('error', () => {});
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 2000);
      resolve(socket);
    });
  });
}

/**
 * 画面を送る側。
 * イベント: 'ready'(キーフレームから送り直す合図) / 'ack' / 'keyframe' / 'lost' / 'ended'(理由)
 */
export class Sender extends EventEmitter {
  #target;
  #code;
  #retryWindow;
  #socket = null;
  #ended = false;

  constructor(target, code, retryWindow = 20_000) {
    super();
    this.#target = target;
    this.#code = code;
    this.#retryWindow = retryWindow;
  }

  async start() {
    const deadline = Date.now() + this.#retryWindow;
    while (!this.#ended) {
      try {
        const socket = await connect(this.#target, this.#code);
        if (this.#ended) return socket.destroy();
        return this.#use(socket);
      } catch {
        if (this.#ended) return;
        if (Date.now() >= deadline) {
          return this.#end('映す先との接続が切れました。相手の「みせるミラー」が開いているか確認してください。');
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  send(body) { this.#socket?.write(encodeMessage(MessageType.frame, body)); }

  stop() {
    this.#ended = true;
    this.#socket?.destroy();
    this.#socket = null;
  }

  #use(socket) {
    this.#socket = socket;
    const parser = new MessageParser();
    socket.on('data', (chunk) => {
      try {
        for (const { type } of parser.append(chunk)) {
          if (type === MessageType.ack) this.emit('ack');
          if (type === MessageType.requestKeyframe) this.emit('keyframe');
          if (type === MessageType.stop) this.#end('映す先で共有が終了されました。');
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on('close', () => {
      if (this.#ended) return;
      this.#socket = null;
      this.emit('lost');
      this.start();
    });
    this.emit('ready');
  }

  #end(reason) {
    if (this.#ended) return;
    this.stop();
    this.emit('ended', reason);
  }
}
