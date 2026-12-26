// Shows what ElevenLabs answers for the chosen voice. The log is public: only field names, sizes, times and error texts without IDs are printed.
const WebSocket = require('ws'); const key = process.env.ELEVENLABS_API_KEY.trim(), NAME = 'Dan - Friendly, Relaxed & Real', API = 'https://api.elevenlabs.io';
const h = { 'xi-api-key': key }; const clean = (t) => String(t).replaceAll(key, '<key>').replace(/[A-Za-z0-9]{20,}/g, '<id>').replace(/\S+@\S+/g, '<email>').slice(0, 300);
const TEXT = 'Hey there! It is great to finally talk to you today.';
function ws(label, id, o = {}) {
  return new Promise((done) => {
    const q = new URLSearchParams({ model_id: o.model || 'eleven_v4_turbo', output_format: o.format || 'ulaw_8000', ...(o.norm === false ? {} : { apply_text_normalization: 'on' }) });
    const s = new WebSocket(`wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?${q}`, { headers: h }); let t = Date.now(), bytes = 0, first, seen = [];
    const end = (why) => { clearTimeout(timer); s.terminate(); console.log(`${label}: ${why}; ${bytes} bytes, first sound ${first ?? '-'} ms, total ${Date.now() - t} ms; messages ${[...new Set(seen)].join(' | ')}`); done(bytes); };
    const timer = setTimeout(() => end('timeout'), 25000);
    s.on('open', () => { t = Date.now(); const send = (m) => s.send(JSON.stringify(m));
      send({ voices: [id], ...(o.settings === false ? {} : { voice_settings: { stability: 0.4 } }) }); send({ inputs: [{ text: o.text || TEXT, voice_id: id }] }); if (o.flush !== false) send({ flush: true }); send({ close_socket: true }); });
    s.on('message', (d) => { let m = {}; try { m = JSON.parse(d); } catch {} if (m.audio) { first ??= Date.now() - t; bytes += Buffer.from(m.audio, 'base64').length; } seen.push(Object.keys(m).join(',')); if (m.error) seen.push(clean(`${m.error} ${m.code} ${m.message}`)); });
    s.on('unexpected-response', (_q, r) => { let b = ''; r.on('data', (c) => (b += c)).on('end', () => end(`http ${r.statusCode} ${clean(b)}`)); });
    s.on('close', (c, r) => end(`closed ${c} ${clean(r)}`)); s.on('error', (e) => seen.push(clean(e.message)));
  });
}
(async () => {
  const find = await (await fetch(`${API}/v1/shared-voices?page_size=100&search=${encodeURIComponent('Dan Friendly Relaxed Real')}`, { headers: h })).json();
  const v = find.voices.find((x) => x.name === NAME), id = v.voice_id; console.log('voice:', v.category, 'free users:', v.free_users_allowed, 'already added:', v.is_added_by_user, 'models:', (v.verified_languages || []).map((l) => l.model_id).filter((x, i, a) => a.indexOf(x) === i).join(','));
  const mine = await fetch(`${API}/v1/voices/${id}`, { headers: h }); console.log('voice in the account:', mine.status, mine.ok ? '' : clean(await mine.text()));
  const sub = await fetch(`${API}/v1/user/subscription`, { headers: h }); if (sub.ok) { const j = await sub.json(); console.log('plan:', j.tier, j.status, 'credits left:', j.character_limit - j.character_count > 1000 ? 'enough' : 'few'); } else console.log('plan: not readable with this key', sub.status);
  await ws('as the app', id, { text: '[cheerful] ' + TEXT });
  await ws('no tag', id); await ws('no flush', id, { flush: false }); await ws('no settings', id, { settings: false, norm: false }); await ws('mp3', id, { format: 'mp3_44100_128' });
  await ws('v4', id, { model: 'eleven_v4' });
  const r = await fetch(`${API}/v1/text-to-speech/${id}/stream?output_format=ulaw_8000`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ text: TEXT, model_id: 'eleven_flash_v2_5' }) });
  console.log('plain speech, flash:', r.status, r.ok ? (await r.arrayBuffer()).byteLength + ' bytes' : clean(await r.text()));
})().catch((e) => { console.log('failed', e.name, clean(e.message)); process.exit(1); });
