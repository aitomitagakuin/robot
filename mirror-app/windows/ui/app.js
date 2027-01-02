'use strict';
const $ = (id) => document.getElementById(id);
const MAX_IN_FLIGHT = 6; // iOS版の MirrorSender と同じ

const socket = new WebSocket(`ws://${location.host}/?token=${location.hash.slice(1)}`);
socket.binaryType = 'arraybuffer';
const early = []; // 開いた直後、アプリ本体とつながる前に押されたボタンの分
const command = (cmd, details = {}) => {
  const text = JSON.stringify({ cmd, ...details });
  if (socket.readyState === WebSocket.CONNECTING) early.push(text);
  else socket.send(text);
};
socket.onopen = () => { for (const text of early.splice(0)) socket.send(text); };

function show(screen) {
  for (const id of ['home', 'waiting', 'sending', 'stage']) $(id).hidden = id !== screen;
}

// ---- フレームの形式 (Shared/Wire.swift の EncodedFrame と同じ) ----

function packFrame(orientation, parameterSets, data) {
  const size = 2 + parameterSets.reduce((sum, set) => sum + 2 + set.length, 0) + data.length;
  const out = new Uint8Array(size);
  out[0] = orientation;
  out[1] = parameterSets.length;
  let offset = 2;
  for (const set of parameterSets) {
    out[offset] = set.length >> 8;
    out[offset + 1] = set.length & 255;
    out.set(set, offset + 2);
    offset += 2 + set.length;
  }
  out.set(data, offset);
  return out;
}

function unpackFrame(buffer) {
  const bytes = new Uint8Array(buffer);
  const parameterSets = [];
  let offset = 2;
  for (let i = 0; i < bytes[1]; i += 1) {
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    parameterSets.push(bytes.slice(offset + 2, offset + 2 + length));
    offset += 2 + length;
  }
  return { orientation: bytes[0], parameterSets, data: bytes.subarray(offset) };
}

/** SPS/PPSから、デコーダーに渡すavcCを作る。 */
function makeAvcC(parameterSets) {
  const sps = parameterSets.filter((set) => (set[0] & 31) === 7).map(withoutReordering);
  const pps = parameterSets.filter((set) => (set[0] & 31) === 8);
  const withLength = (set) => [set.length >> 8, set.length & 255, ...set];
  return new Uint8Array([1, sps[0][1], sps[0][2], sps[0][3], 0xff,
    0xe0 | sps.length, ...sps.flatMap(withLength), pps.length, ...pps.flatMap(withLength)]);
}

function readAvcC(source) {
  const bytes = ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
  const sets = [];
  let offset = 5;
  for (const mask of [31, 255]) {
    const count = bytes[offset] & mask;
    offset += 1;
    for (let i = 0; i < count; i += 1) {
      const length = (bytes[offset] << 8) | bytes[offset + 1];
      sets.push(bytes.slice(offset + 2, offset + 2 + length));
      offset += 2 + length;
    }
  }
  return sets;
}

// ---- 受け取る側 ----

const viewer = {
  decoder: null,
  config: '',
  waitingForKey: true,
  orientations: new Map(),
  timestamp: 0,
  extraTurns: 0,

  reset() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    this.config = '';
    this.waitingForKey = true;
    this.orientations.clear();
  },

  receive(buffer) {
    command('ack');
    const frame = unpackFrame(buffer);
    const isKey = frame.parameterSets.length > 0;
    if (this.waitingForKey && !isKey) return;
    try {
      if (isKey) this.configure(frame.parameterSets);
      this.waitingForKey = false;
      this.timestamp += 1;
      this.orientations.set(this.timestamp, frame.orientation);
      this.decoder.decode(new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta', timestamp: this.timestamp, data: frame.data,
      }));
    } catch (error) {
      this.recover(error);
    }
  },

  configure(parameterSets) {
    const description = makeAvcC(parameterSets);
    if (this.decoder && this.config === description.join()) return;
    this.reset();
    const decoder = new VideoDecoder({
      output: (image) => {
        if (decoder === this.decoder) this.draw(image);
        image.close();
      },
      error: (error) => { if (decoder === this.decoder) this.recover(error); },
    });
    const hex = [...description.slice(1, 4)].map((value) => value.toString(16).padStart(2, '0')).join('');
    decoder.configure({ codec: `avc1.${hex}`, description, optimizeForLatency: true });
    this.decoder = decoder;
    this.config = description.join();
  },

  recover(error) {
    console.error(error);
    this.reset();
    command('keyframe');
  },

  draw(image) {
    const orientation = this.orientations.get(image.timestamp) ?? 1;
    for (const key of this.orientations.keys()) if (key <= image.timestamp) this.orientations.delete(key);
    const turns = (({ 6: 1, 3: 2, 8: 3 })[orientation] ?? 0) + this.extraTurns;
    const { displayWidth: width, displayHeight: height } = image;
    const canvas = $('canvas');
    const [outWidth, outHeight] = turns % 2 ? [height, width] : [width, height];
    if (canvas.width !== outWidth) canvas.width = outWidth;
    if (canvas.height !== outHeight) canvas.height = outHeight;
    const context = canvas.getContext('2d');
    context.setTransform(1, 0, 0, 1, outWidth / 2, outHeight / 2);
    context.rotate((turns * Math.PI) / 2);
    context.drawImage(image, -width / 2, -height / 2);
  },
};

let idleTimer;
function showControls() {
  $('stage').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => $('stage').classList.add('idle'), 3000);
}

const readName = () => localStorage.getItem('name') ?? '';
function startReceiving() {
  show('waiting');
  $('waitingBody').hidden = true;
  $('receiveFailed').hidden = true;
  command('receive', { name: readName() });
}

// 見せている途中でPCの画面が消えないようにする
let wakeLock;
async function keepAwake(on) {
  await wakeLock?.release().catch(() => {});
  wakeLock = on ? await navigator.wakeLock?.request('screen').catch(() => null) : null;
}

// ---- 見せる側 ----

const sharer = {
  track: null,
  encoder: null,
  size: '',
  latest: null,
  changed: false,
  needsKey: true,
  inFlight: 0,
  flushTimer: null,
  ready: false,

  async start() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1920 }, height: { max: 1920 }, frameRate: { max: 30 } }, audio: false,
      });
    } catch {
      return; // 選ぶのをやめた
    }
    this.stop();
    const [track] = stream.getVideoTracks();
    this.track = track;
    track.onended = () => { this.stop(); setSendStep('share'); };
    setSendStep('sharing');
    $('sharingStatus').textContent = 'つないでいます…';
    command('send');
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (track !== this.track) { value.close(); break; }
      this.latest?.close();
      this.latest = value;
      this.changed = true;
      this.pump();
    }
  },

  stop() {
    this.track?.stop();
    this.track = null;
    this.latest?.close();
    this.latest = null;
    this.ready = false;
    this.closeEncoder();
    command('stopSending');
  },

  closeEncoder() {
    clearTimeout(this.flushTimer);
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
    this.encoder = null;
    this.size = '';
    this.inFlight = 0;
    this.needsKey = true;
  },

  /** 画面に動きがなくても、手元の最新画像をキーフレームで送り直す。 */
  resend() {
    this.needsKey = true;
    this.changed = this.latest !== null;
    this.pump();
  },

  pump() {
    if (!this.ready || !this.changed || this.inFlight >= MAX_IN_FLIGHT) return;
    const width = this.latest.displayWidth & ~1;
    const height = this.latest.displayHeight & ~1;
    if (width < 2 || height < 2) return;
    if (`${width}x${height}` !== this.size) this.openEncoder(width, height);
    this.changed = false;
    this.inFlight += 1;
    const frame = new VideoFrame(this.latest, { timestamp: Math.round(performance.now() * 1000) });
    this.encoder.encode(frame, { keyFrame: this.needsKey });
    this.needsKey = false;
    frame.close();
    // 圧縮器が次の画像を待って溜め込んでも、画面が静止したら出し切らせる
    clearTimeout(this.flushTimer);
    const { encoder } = this;
    this.flushTimer = setTimeout(() => encoder.flush().catch(() => {}), 100);
  },

  openEncoder(width, height) {
    const inFlight = this.inFlight;
    this.closeEncoder();
    this.inFlight = inFlight;
    this.size = `${width}x${height}`;
    let parameterSets = [];
    const encoder = new VideoEncoder({
      output: (chunk, metadata) => {
        if (encoder !== this.encoder) return;
        if (metadata?.decoderConfig?.description) parameterSets = readAvcC(metadata.decoderConfig.description);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        socket.send(packFrame(1, chunk.type === 'key' ? parameterSets : [], data));
      },
      error: (error) => {
        if (encoder !== this.encoder) return;
        console.error(error);
        this.stop();
        finishSharing('画面を送れませんでした。もう一度試してください。');
      },
    });
    encoder.configure({
      codec: 'avc1.42E033', width, height, bitrate: 6_000_000, framerate: 30,
      latencyMode: 'realtime', avc: { format: 'avc' },
    });
    this.encoder = encoder;
  },
};

let selected = null;
function setSendStep(step) {
  for (const id of ['choose', 'share', 'sharing']) $(id).hidden = id !== step;
  $('ended').hidden = true;
}

function finishSharing(reason) {
  setSendStep('share');
  $('ended').textContent = reason;
  $('ended').hidden = false;
}

function updateCheckButton() {
  $('check').disabled = !(selected || $('address').value.trim()) || $('codeInput').value.length !== 6;
}

function renderReceivers(receivers) {
  if (!receivers.some((item) => item.id === selected)) selected = null;
  $('searching').hidden = receivers.length > 0;
  $('receivers').replaceChildren(...receivers.map(({ id, name }) => {
    const button = document.createElement('button');
    button.className = 'card';
    button.textContent = name;
    button.ariaPressed = String(id === selected);
    button.onclick = () => {
      selected = id;
      $('address').value = '';
      renderReceivers(receivers);
      $('codeInput').focus();
    };
    return button;
  }));
  updateCheckButton();
}

// ---- 画面の操作 ----

$('goReceive').onclick = startReceiving;
$('goSend').onclick = () => {
  show('sending');
  setSendStep('choose');
  selected = null;
  $('codeInput').value = '';
  $('checkError').hidden = true;
  renderReceivers([]);
  command('browse');
};
for (const button of document.querySelectorAll('.back')) {
  button.onclick = () => {
    sharer.stop();
    viewer.reset();
    command('reset');
    show('home');
  };
}
$('nameForm').onsubmit = (event) => {
  event.preventDefault();
  localStorage.setItem('name', $('nameInput').value.trim());
  startReceiving();
};
$('address').oninput = () => {
  for (const button of $('receivers').children) button.ariaPressed = 'false';
  selected = null;
  updateCheckButton();
};
$('codeInput').oninput = (event) => {
  if (event.isComposing) return;
  cleanCode();
};
$('codeInput').addEventListener('compositionend', cleanCode);
function cleanCode() {
  // 全角数字も受け付ける
  $('codeInput').value = $('codeInput').value.normalize('NFKC').replace(/\D/g, '').slice(0, 6);
  $('checkError').hidden = true;
  updateCheckButton();
}
$('codeForm').onsubmit = (event) => {
  event.preventDefault();
  $('check').disabled = true;
  $('checkError').hidden = true;
  command('check', { id: selected, address: selected ? '' : $('address').value, code: $('codeInput').value });
};
$('start').onclick = () => sharer.start();
$('stop').onclick = () => { sharer.stop(); setSendStep('share'); };
$('rotate').onclick = () => { viewer.extraTurns = (viewer.extraTurns + 1) % 4; command('keyframe'); };
$('full').onclick = () => (document.fullscreenElement
  ? document.exitFullscreen() : document.documentElement.requestFullscreen());
$('disconnect').onclick = () => command('disconnect');
$('stage').onmousemove = showControls;

const events = {
  waiting({ code, name, addresses }) {
    viewer.reset();
    keepAwake(false);
    show('waiting');
    $('waitingBody').hidden = false;
    $('code').textContent = code;
    $('name').textContent = name;
    $('nameInput').value = name;
    $('addresses').textContent = addresses.join(' / ') || 'なし(Wi-Fiを確認してください)';
  },
  showing() {
    viewer.reset();
    viewer.extraTurns = 0;
    const canvas = $('canvas');
    canvas.width = canvas.width; // 前の人の画面を消す
    show('stage');
    showControls();
    keepAwake(true);
  },
  failed() { $('receiveFailed').hidden = false; },
  receivers({ receivers }) { renderReceivers(receivers); },
  checked({ ok }) {
    updateCheckButton();
    if (ok) setSendStep('share'); else $('checkError').hidden = false;
  },
  ready() {
    sharer.ready = true;
    sharer.inFlight = 0;
    $('sharingStatus').textContent = '映しています。このウィンドウは小さくしても大丈夫です。';
    sharer.resend();
  },
  lost() {
    sharer.ready = false;
    $('sharingStatus').textContent = '接続が切れました。つなぎ直しています…';
  },
  ack() { sharer.inFlight = Math.max(0, sharer.inFlight - 1); sharer.pump(); },
  keyframe() { sharer.resend(); },
  ended({ reason }) { sharer.stop(); finishSharing(reason); },
};
socket.onmessage = ({ data }) => {
  if (typeof data !== 'string') return viewer.receive(data);
  const message = JSON.parse(data);
  events[message.event]?.(message);
};
socket.onclose = () => { document.body.textContent = 'アプリが終了しました。ウィンドウを閉じて、もう一度開いてください。'; };
