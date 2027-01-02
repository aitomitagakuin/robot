import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as sea from 'node:sea';
import { startAppServer } from './app-server.js';

const read = (name) => (sea.isSea()
  ? sea.getAsset(name, 'utf8') : readFileSync(path.join(import.meta.dirname, '../ui', name), 'utf8'));

// 一時的な通信エラーなどで全体が落ちないようにする
process.on('uncaughtException', (error) => console.error(error));

const showWindow = !process.argv.includes('--no-window');
startAppServer({
  files: { html: read('index.html'), js: read('app.js'), sps: read('sps.js') },
  onIdle: () => { if (showWindow) process.exit(0); }, // ウィンドウを閉じたら終了
}).then(({ url }) => (showWindow ? openWindow(url) : console.log(url)));

function openWindow(url) {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map((folder) => path.join(folder, 'Microsoft/Edge/Application/msedge.exe'))
    .find(existsSync);
  if (!edge) {
    spawn('mshta', ["javascript:alert('Microsoft Edgeが見つかりません。Edgeを入れてからもう一度開いてください。');close()"]);
    setTimeout(() => process.exit(1), 2000);
    return;
  }
  spawn(edge, [
    `--app=${url}`,
    `--user-data-dir=${path.join(process.env.LOCALAPPDATA ?? tmpdir(), 'MiseruMirror', 'edge')}`,
    '--no-first-run',
    '--window-size=1000,760',
    // 見せている間にウィンドウが隠れても止まらないようにする
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ], { stdio: 'ignore' });
}
