// macOS上で、シミュレータのiOS版とこのWindows版の画面を両方向につなぐ。
// 使い方: node test/interop.js <xcodebuildに渡す引数...>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { STILL_FRAME, colors, launch, waitFor } from './browser.js';

const IOS_PORT = 47820;
// シミュレータの起動だけで1分以上かかることがある。つながった後の制限時間はiOS側のテストが持つ。
const STARTUP_LIMIT = 240_000;
mkdirSync('dist/shots', { recursive: true });
const cleanups = [];
const { open } = await launch({ after: (cleanup) => cleanups.push(cleanup) });
let failed = false;
let tests;
try {
  // このMacのデコーダーが、印なしの静止画1枚を表示できるかを記録する
  for (const marked of [false, true]) {
    const page = await open();
    await page.evaluate(([frame, mark]) => {
      if (!mark) globalThis.withoutReordering = (sps) => sps;
      viewer.receive(Uint8Array.from(atob(frame), (char) => char.charCodeAt(0)).buffer);
    }, [STILL_FRAME, marked]);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    console.log(`静止画1枚 (並べ替えなしの印: ${marked}):`, JSON.stringify(await colors(page)));
  }
  const receiver = await open();
  await receiver.click('#goReceive');
  await receiver.waitForSelector('#waitingBody:not([hidden])');
  const code = await receiver.textContent('#code');
  const port = /:(\d+)/.exec(await receiver.textContent('#addresses'))?.[1] ?? '47810';

  tests = spawn('xcodebuild', [...process.argv.slice(2), '-only-testing:MirrorTests/InteropTests', 'test-without-building'], {
    stdio: 'inherit',
    env: { ...process.env, TEST_RUNNER_INTEROP_PORT: port, TEST_RUNNER_INTEROP_CODE: code, TEST_RUNNER_INTEROP_IOS_PORT: String(IOS_PORT) },
  });
  const exited = new Promise((resolve) => tests.on('exit', resolve));
  const beforeExit = (promise) => Promise.race([
    promise,
    exited.then((status) => { throw new Error(`iOS側のテストが先に終わった (${status})`); }),
  ]);

  await Promise.all([
    (async () => {
      // 左上だけ白い横長の画像を、時計回りに90度回して表示できたか
      const shown = waitFor(async () => {
        assert.deepEqual(await colors(receiver), { size: [360, 640], corners: ['000', '111', '000', '000'] });
        return true;
      }, STARTUP_LIMIT);
      try {
        await beforeExit(shown);
      } catch (error) {
        console.log('受信の状態:', await receiver.evaluate(() => JSON.stringify({
          config: viewer.config, frames: viewer.timestamp, queue: viewer.decoder?.decodeQueueSize,
          state: viewer.decoder?.state, stage: !document.getElementById('stage').hidden,
        })));
        throw error;
      }
      console.log('iOS → Windows: OK');
      await receiver.mouse.move(300, 300);
      await receiver.click('#disconnect');
    })(),
    (async () => {
      const sender = await open();
      await sender.evaluate(() => {
        // どこで時間がかかったかをログに残す
        const { ready, ack } = events;
        events.ready = () => { console.log('送信: 接続した', sharer.latest !== null); ready(); };
        events.ack = () => { console.log('送信: 相手が受け取った'); ack(); };
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (typeof data !== 'string') console.log('送信: 圧縮できた', data.length);
          send(data);
        };
        navigator.mediaDevices.getDisplayMedia = async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 640; canvas.height = 360;
          const stream = canvas.captureStream();
          const context = canvas.getContext('2d');
          context.fillRect(0, 0, 640, 360);
          context.fillStyle = '#fff';
          context.fillRect(0, 0, 320, 180);
          return stream;
        };
      });
      await sender.click('#goSend');
      await sender.click('#choose summary');
      await sender.fill('#address', `127.0.0.1:${IOS_PORT}`);
      await sender.fill('#codeInput', code);
      await beforeExit(waitFor(async () => {
        if (await sender.isVisible('#start')) return true;
        if (await sender.isEnabled('#check')) await sender.click('#check');
        await new Promise((resolve) => setTimeout(resolve, 500));
        return sender.isVisible('#start');
      }, STARTUP_LIMIT));
      await sender.click('#start');
    })(),
  ]);
  assert.equal(await exited, 0, 'iOS側のテストが失敗');
  console.log('Windows → iOS: OK');
} catch (error) {
  console.error(error);
  failed = true;
  tests?.kill();
}
for (const cleanup of cleanups) await cleanup();
process.exit(failed ? 1 : 0);
