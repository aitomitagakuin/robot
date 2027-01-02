import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { hostname } from 'node:os';
import { WebSocketServer } from 'ws';
import { advertise, browse, localAddresses } from './discovery.js';
import { DEFAULT_PORT, newCode } from './protocol.js';
import { Receiver } from './receiver.js';
import { Sender, connect } from './sender.js';

/**
 * 画面(Edge)とこのプログラムをつなぐ、このPCの中だけのサーバー。
 * 他のWebページから操作されないよう、起動ごとの合言葉(token)を要求する。
 */
export async function startAppServer({ files, onIdle }) {
  const token = randomBytes(24).toString('base64url');
  const pages = {
    '/': ['text/html; charset=utf-8', files.html],
    '/app.js': ['text/javascript; charset=utf-8', files.js],
    '/sps.js': ['text/javascript; charset=utf-8', files.sps],
  };
  let origin;
  const server = http.createServer((request, response) => {
    const page = pages[new URL(request.url, origin).pathname];
    if (!page || request.headers.host !== new URL(origin).host) return response.writeHead(404).end();
    response.writeHead(200, {
      'Content-Type': page[0],
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src ${origin.replace('http', 'ws')}`,
      'X-Frame-Options': 'DENY',
    }).end(page[1]);
  });
  const sockets = new WebSocketServer({
    server,
    maxPayload: 8 * 1024 * 1024,
    verifyClient: ({ origin: from, req }) =>
      from === origin && new URL(req.url, origin).searchParams.get('token') === token,
  });
  let open = 0;
  sockets.on('connection', (socket) => {
    open += 1;
    const session = new Session(socket);
    socket.on('message', (data, isBinary) => session.receive(data, isBinary));
    socket.on('close', () => {
      session.reset();
      open -= 1;
      setTimeout(() => { if (open === 0) onIdle?.(); }, 3000);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    url: `${origin}/#${token}`,
    close() {
      for (const client of sockets.clients) client.terminate();
      server.close();
    },
  };
}

/** 1つの画面の状態。JSONは命令と状態、バイナリは映像フレーム。 */
class Session {
  #socket;
  #receiver = null;
  #sender = null;
  #cleanups = [];
  #found = [];
  #target = null;
  #generation = 0;

  constructor(socket) { this.#socket = socket; }

  reset() {
    this.#generation += 1;
    this.#cleanups.splice(0).forEach((cleanup) => cleanup());
    this.#receiver?.close();
    this.#sender?.stop();
    this.#receiver = this.#sender = this.#target = null;
  }

  receive(data, isBinary) {
    if (isBinary) return this.#sender?.send(data);
    const message = JSON.parse(data);
    switch (message.cmd) {
      case 'reset': return this.reset();
      case 'receive': return this.#startReceiving(message.name);
      case 'ack': return this.#receiver?.ack();
      case 'keyframe': return this.#receiver?.requestKeyframe();
      case 'disconnect': return this.#receiver?.disconnect();
      case 'browse': return this.#startBrowsing();
      case 'check': return this.#check(message);
      case 'send': return this.#startSending();
      case 'stopSending':
        this.#sender?.stop();
        this.#sender = null;
    }
  }

  #tell(event, details = {}) {
    if (this.#socket.readyState === 1) this.#socket.send(JSON.stringify({ event, ...details }));
  }

  async #startReceiving(requestedName) {
    this.reset();
    const generation = this.#generation;
    const name = requestedName?.trim().slice(0, 15) || hostname().slice(0, 15);
    const code = newCode();
    const receiver = new Receiver(code);
    this.#receiver = receiver;
    try {
      const port = await receiver.listen();
      if (generation !== this.#generation) return receiver.close();
      this.#cleanups.push(advertise(name, port));
      const addresses = localAddresses()
        .map((address) => (port === DEFAULT_PORT ? address : `${address}:${port}`));
      receiver.on('showing', () => this.#tell('showing'));
      receiver.on('waiting', () => this.#tell('waiting', { code, name, addresses }));
      receiver.on('frame', (body) => {
        if (this.#socket.readyState === 1) this.#socket.send(body, { binary: true });
      });
      this.#tell('waiting', { code, name, addresses });
    } catch (error) {
      console.error(error);
      this.#tell('failed');
    }
  }

  #startBrowsing() {
    this.reset();
    this.#found = [];
    this.#cleanups.push(browse((receivers) => {
      this.#found = receivers;
      this.#tell('receivers', { receivers: receivers.map(({ id, name }) => ({ id, name })) });
    }));
  }

  async #check({ id, address, code }) {
    const generation = this.#generation;
    const target = address ? parseAddress(address) : this.#found.find((item) => item.id === id);
    try {
      if (!target) throw new Error('not found');
      (await connect(target, code)).destroy();
      if (generation !== this.#generation) return;
      this.#target = { target, code };
      this.#tell('checked', { ok: true });
    } catch {
      if (generation === this.#generation) this.#tell('checked', { ok: false });
    }
  }

  #startSending() {
    if (!this.#target) return;
    this.#sender?.stop();
    const sender = new Sender(this.#target.target, this.#target.code);
    this.#sender = sender;
    sender.on('ready', () => this.#tell('ready'));
    sender.on('lost', () => this.#tell('lost'));
    sender.on('ack', () => this.#tell('ack'));
    sender.on('keyframe', () => this.#tell('keyframe'));
    sender.on('ended', (reason) => this.#tell('ended', { reason }));
    sender.start();
  }
}

/** 「192.168.1.5」または「192.168.1.5:50000」 */
export function parseAddress(text) {
  const match = /^([\w.-]+)(?::(\d{1,5}))?$/.exec(text.normalize('NFKC').trim());
  const port = Number(match?.[2] ?? DEFAULT_PORT);
  return match && port > 0 && port < 65536 ? { hosts: [match[1]], port } : null;
}
