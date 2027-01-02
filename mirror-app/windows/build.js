// dist/MiseruMirror.exe を作る(Node本体を含む1ファイル)。
// Windows以外で作るときは、同じバージョンのWindows版node.exeの場所を引数で渡す。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { inject } from 'postject';

const exe = 'dist/MiseruMirror.exe';
mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['src/main.js'], bundle: true, platform: 'node', format: 'cjs', outfile: 'dist/main.cjs',
  define: { 'import.meta.dirname': '""' }, // exeの中では使わない(画面はassetsから読む)
});
writeFileSync('dist/sea.json', JSON.stringify({
  main: 'dist/main.cjs', output: 'dist/sea.blob', disableExperimentalSEAWarning: true,
  assets: { 'index.html': 'ui/index.html', 'app.js': 'ui/app.js', 'sps.js': 'ui/sps.js' },
}));
execFileSync(process.execPath, ['--experimental-sea-config', 'dist/sea.json'], { stdio: 'inherit' });

const binary = readFileSync(process.argv[2] ?? process.execPath);
if (binary.toString('latin1', 0, 2) === 'MZ') {
  // 黒いコンソール画面を出さないよう、種類を「コンソール」から「ウィンドウ」に変える
  const optionalHeader = binary.readUInt32LE(0x3c) + 24;
  binary.writeUInt16LE(2, optionalHeader + 68);
}
writeFileSync(exe, binary, { mode: 0o755 });
await inject(exe, 'NODE_SEA_BLOB', readFileSync('dist/sea.blob'), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
});
