// Runs the app's own speech code (try-voice.cjs) and prints the kinds, sizes and times of its messages. No text, key or ID.
const WebSocket = require(require.resolve('ws', { paths: [process.cwd()] })); let n = 0; const t0 = Date.now(), at = () => Date.now() - t0;
const send = WebSocket.prototype.send, emit = WebSocket.prototype.emit;
WebSocket.prototype.send = function (d, ...a) { this.n ??= ++n; const m = JSON.parse(d); console.log(`trace ${at()} ms #${this.n} send ${Object.keys(m).join(',')}${m.inputs ? ' chars ' + m.inputs[0].text.length : ''}`); return send.call(this, d, ...a); };
WebSocket.prototype.emit = function (e, ...a) { this.n ??= ++n; if (e === 'message') { let m = {}; try { m = JSON.parse(a[0].toString()); } catch {} console.log(`trace ${at()} ms #${this.n} got ${Object.keys(m).join(',')}${m.audio ? ' bytes ' + Buffer.from(m.audio, 'base64').length : ''}${m.error ? ' ' + String(m.error).slice(0, 60) + ' ' + m.code : ''}`); } else if (e === 'open' || e === 'close') console.log(`trace ${at()} ms #${this.n} ${e} ${e === 'close' ? a[0] : ''}`); return emit.call(this, e, ...a); };
require('./try-voice.cjs');
