import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { parseAddress } from '../src/app-server.js';
import { advertise, browse } from '../src/discovery.js';
import { MessageParser, encodeMessage } from '../src/protocol.js';
import { Receiver } from '../src/receiver.js';
import { Sender, connect } from '../src/sender.js';

const frame = (...bytes) => Buffer.from([1, 0, ...bytes]);
async function startReceiver(t, code = '123456') {
  const receiver = new Receiver(code);
  const port = await receiver.listen(0);
  t.after(() => receiver.close());
  return { receiver, target: { hosts: ['127.0.0.1'], port } };
}

test('細切れのデータからメッセージを組み立てる', () => {
  const parser = new MessageParser();
  const data = Buffer.concat([encodeMessage(1, Buffer.from([1, 2, 3])), encodeMessage(2), encodeMessage(3)]);
  const messages = [...data].flatMap((byte) => parser.append(Buffer.from([byte])));
  assert.deepEqual(messages.map((m) => [m.type, [...m.body]]), [[1, [1, 2, 3]], [2, []], [3, []]]);
  const whole = new MessageParser().append(data);
  assert.equal(whole.length, 3);
});

test('不正なデータを拒否する', () => {
  for (const bytes of [[255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 0, 1, 99]]) {
    assert.throws(() => new MessageParser().append(Buffer.from(bytes)));
  }
});

test('正しいコードのときだけつながる', async (t) => {
  const { target } = await startReceiver(t);
  (await connect(target, '123456')).destroy();
  await assert.rejects(connect(target, '654321'));
});

test('フレームとackが往復し、受信側から終了できる', async (t) => {
  const { receiver, target } = await startReceiver(t);
  const sender = new Sender(target, '123456');
  t.after(() => sender.stop());
  sender.start();
  await once(sender, 'ready');
  sender.send(frame(7, 8));
  const [body] = await once(receiver, 'frame');
  assert.deepEqual([...body], [1, 0, 7, 8]);
  const acked = once(sender, 'ack');
  receiver.ack();
  await acked;
  const ended = once(sender, 'ended');
  receiver.disconnect();
  await ended;
});

test('2人目が始めると切り替わり、1人目は再接続しない', async (t) => {
  const { receiver, target } = await startReceiver(t);
  const [first, second] = [new Sender(target, '123456'), new Sender(target, '123456')];
  t.after(() => { first.stop(); second.stop(); });
  first.start();
  await once(first, 'ready');
  first.send(frame(1));
  await once(receiver, 'frame');
  second.start();
  await once(second, 'ready');
  const ended = once(first, 'ended');
  second.send(frame(2));
  await ended;
  second.send(frame(3));
  assert.equal((await once(receiver, 'frame'))[0][2], 3);
});

test('受信側が消えたら、待ってからあきらめる', async (t) => {
  const { receiver, target } = await startReceiver(t);
  const sender = new Sender(target, '123456', 1500);
  sender.start();
  await once(sender, 'ready');
  const ended = once(sender, 'ended');
  receiver.close();
  await ended;
});

test('公開した名前を見つけられる', { timeout: 20_000 }, async (t) => {
  const stopAdvertising = advertise('教室のPC', 47999);
  t.after(stopAdvertising);
  await new Promise((resolve) => {
    const stop = browse((items) => {
      const item = items.find(({ name }) => name === '教室のPC');
      if (!item) return;
      assert.equal(item.port, 47999);
      assert.ok(item.hosts.length > 0);
      t.after(stop);
      resolve();
    });
  });
});

test('アドレス入力を読み取る', () => {
  assert.deepEqual(parseAddress(' 192.168.1.5 '), { hosts: ['192.168.1.5'], port: 47810 });
  assert.deepEqual(parseAddress('１０.0.0.2:5000'), { hosts: ['10.0.0.2'], port: 5000 });
  assert.equal(parseAddress('a b'), null);
  assert.equal(parseAddress('1.1.1.1:99999'), null);
});
