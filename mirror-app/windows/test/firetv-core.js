// Fire TV版の通信部分(Java)と、この送信部を実際につなぐ。
// 使い方: node test/firetv-core.js <クラスパス>   (gradle -q -PcoreOnly :core:testClasspath で得る)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import { Sender, connect } from '../src/sender.js';
import { STILL_FRAME } from './browser.js';

const java = spawn('java', ['-cp', process.argv[2], 'jp.miserumirror.core.ReceiverMain', '123456'], { stdio: ['pipe', 'pipe', 'inherit'] });
setTimeout(() => { console.error('timeout'); java.kill(); process.exit(1); }, 45_000).unref();
const lines = new EventEmitter();
const seen = [];
createInterface(java.stdout).on('line', (line) => { seen.push(line); lines.emit('line', line); });
async function expectLine(text) {
  while (!seen.some((line) => line.startsWith(text))) await once(lines, 'line');
  return seen.splice(0, seen.findIndex((line) => line.startsWith(text)) + 1).at(-1);
}
const target = { hosts: ['127.0.0.1'], port: Number((await expectLine('port ')).slice(5)) };
const body = Buffer.from(STILL_FRAME, 'base64');

await assert.rejects(connect(target, '654321'));
const [first, second] = [new Sender(target, '123456'), new Sender(target, '123456')];
for (const sender of [first, second]) {
  const previousEnded = sender === second && once(first, 'ended');
  sender.start();
  await once(sender, 'ready');
  const acked = once(sender, 'ack');
  sender.send(body);
  await expectLine('showing');
  assert.equal(await expectLine('frame'), `frame 1 2 ${body.length - 2 - (2 + 10) - (2 + 6)}`);
  await acked;
  await previousEnded; // 2人目に切り替わり、1人目は終わる
}
await once(second, 'keyframe'); // 静止中も生存確認が来る
const ended = once(second, 'ended');
java.stdin.write('\n');
await ended;
await expectLine('waiting');
java.stdin.end();
assert.equal((await once(java, 'exit'))[0], 0);
console.log('Windows → Fire TV(通信): OK');
