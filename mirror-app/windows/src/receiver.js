import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import { DEFAULT_PORT, MessageParser, MessageType, encodeMessage, tlsOptions } from './protocol.js';

/**
 * 画面を受け取る側。
 * イベント: 'frame'(body) / 'showing' / 'waiting'
 */
export class Receiver extends EventEmitter {
  #server;
  #sockets = new Set();
  #active = null;

  constructor(code) {
    super();
    const options = tlsOptions(code);
    this.#server = tls.createServer({ ...options.common, ...options.server, handshakeTimeout: 8000 });
    this.#server.on('secureConnection', (socket) => this.#accept(socket));
    this.#server.on('tlsClientError', () => {}); // コード違いなど。相手側に表示される
  }

  /** 決まったポートが使えなければ、空いているポートを使う。 */
  async listen(port = DEFAULT_PORT) {
    const attempt = (value) => new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(value, () => {
        this.#server.off('error', reject);
        resolve(this.#server.address().port);
      });
    });
    try {
      return await attempt(port);
    } catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
      return attempt(0);
    }
  }

  /** 画面側が1フレーム処理したら呼ぶ。送信側はこれを見て送る量を調節する。 */
  ack() { this.#active?.write(encodeMessage(MessageType.ack)); }
  requestKeyframe() { this.#active?.write(encodeMessage(MessageType.requestKeyframe)); }

  /** 今映している相手の共有を終わらせる。 */
  disconnect() {
    if (!this.#active) return;
    this.#dismiss(this.#active);
    this.#active = null;
    this.emit('waiting');
  }

  close() {
    this.#server.close();
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    this.#active = null;
  }

  #accept(socket) {
    this.#sockets.add(socket);
    const parser = new MessageParser();
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 2000);
    socket.on('error', () => {});
    socket.on('close', () => {
      this.#sockets.delete(socket);
      if (this.#active === socket) {
        this.#active = null;
        this.emit('waiting');
      }
    });
    socket.on('data', (chunk) => {
      if (socket.dismissed) return;
      try {
        for (const message of parser.append(chunk)) {
          if (message.type === MessageType.frame) this.#show(message.body, socket);
        }
      } catch {
        socket.destroy();
      }
    });
  }

  #show(body, socket) {
    if (this.#active !== socket) {
      // 後から始めた人に切り替える
      if (this.#active) this.#dismiss(this.#active);
      this.#active = socket;
      this.emit('showing');
    }
    this.emit('frame', body);
  }

  /** 「終了」を伝えてから切る。単に切ると、送信側が再接続してきてしまう。 */
  #dismiss(socket) {
    socket.dismissed = true;
    socket.write(encodeMessage(MessageType.stop));
    setTimeout(() => socket.destroy(), 1000).unref();
  }
}
