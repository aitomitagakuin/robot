// AndroidエミュレータのFire TV版に、この送信部から静止画を1枚だけ送り、正しい向きで映るか確かめる。
// 使い方: node test/firetv-emulator.js <apk> [baseline]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Sender, connect } from '../src/sender.js';
import { STILL_FRAME, STILL_FRAMES_BASELINE, waitFor } from './browser.js';

const PACKAGE = 'jp.miserumirror.tv';
const adb = (...args) => execFileSync('adb', args, { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
mkdirSync('dist/shots', { recursive: true });
const shot = (name) => writeFileSync(`dist/shots/firetv-${name}.png`, adb('exec-out', 'screencap', '-p'));

/** 画面の位置(0〜1)が白ければ1、黒ければ0。 */
function screen(points) {
  const raw = adb('exec-out', 'screencap');
  const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)];
  const header = raw.length - width * height * 4;
  return points.map(([x, y]) => {
    const offset = header + (Math.floor(height * y) * width + Math.floor(width * x)) * 4;
    return raw[offset] > 200 && raw[offset + 2] > 200 ? 1 : 0;
  });
}

/** 画面を32x18の文字で表す(#が明るい、+が中間、.が暗い)。 */
function map() {
  const raw = adb('exec-out', 'screencap');
  const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)];
  const header = raw.length - width * height * 4;
  const lines = [`${width}x${height}`];
  for (let y = 0; y < 18; y += 1) {
    let line = '';
    for (let x = 0; x < 32; x += 1) {
      const offset = header + (Math.floor((y + .5) * height / 18) * width + Math.floor((x + .5) * width / 32)) * 4;
      const value = raw[offset + 1];
      line += value > 200 ? '#' : value > 10 ? '+' : '.';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

let sender;
try {
  adb('install', '-r', process.argv[2]);
  adb('logcat', '-c');
  console.log(adb('shell', 'am', 'start', '-W', '-n', `${PACKAGE}/.MainActivity`).toString());
  let ui = '';
  const code = await waitFor(() => {
    const result = adb('shell', 'uiautomator', 'dump', '/data/local/tmp/ui.xml').toString();
    ui = result + adb('shell', 'cat', '/data/local/tmp/ui.xml').toString();
    const found = /content-desc="code (\d{6})"/.exec(ui)?.[1];
    if (!found) throw new Error(`コードが見つからない: ${ui.slice(0, 3000)}`);
    return found;
  }, 60_000);
  shot('waiting');
  console.log(map());
  const local = Number(adb('forward', 'tcp:0', 'tcp:47810').toString());
  const target = { hosts: ['127.0.0.1'], port: local };
  await assert.rejects(connect(target, code === '000000' ? '111111' : '000000', 15_000));

  sender = new Sender(target, code);
  // 左上だけ白い16:9
  const bodies = (process.argv[3] === 'baseline' ? STILL_FRAMES_BASELINE : [STILL_FRAME])
    .map((text) => Buffer.from(text, 'base64'));
  let orientation = 1;
  let count = 0;
  const sendStill = () => {
    const body = Buffer.from(bodies[count % bodies.length]);
    body[0] = orientation;
    count += 1;
    sender.send(body);
  };
  sender.on('keyframe', sendStill);
  sender.start();
  await once(sender, 'ready');
  const quadrants = [[.25, .25], [.75, .25], [.25, .75], [.75, .75]];
  sendStill();
  await waitFor(() => { assert.deepEqual(screen(quadrants), [1, 0, 0, 0]); return true; }, 30_000);
  shot('landscape');
  console.log('横長: OK');

  // 横向きのiPhoneと同じく「時計回りに90度」の印を付けると、縦長になって右上が白くなる
  orientation = 6;
  sendStill();
  const rotated = [[.45, .25], [.55, .25], [.45, .75], [.55, .75], [.2, .25]];
  await waitFor(() => { assert.deepEqual(screen(rotated), [0, 1, 0, 0, 0]); return true; }, 30_000);
  shot('rotated');
  console.log('回転: OK');

  const ended = once(sender, 'ended');
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await ended;
  console.log('Fire TV(エミュレータ): OK');
} catch (error) {
  console.error(error);
  try { console.error(map()); shot('failed'); console.error(adb('logcat', '-d', '-s', 'MiseruMirror', 'AndroidRuntime:E', 'MediaCodec:W', 'ACodec:W').toString().slice(-7000)); } catch { /* 端末ごと止まった */ }
  process.exitCode = 1;
} finally {
  sender?.stop();
}
