// Run in apps/api of a build, with the key and the voice in the environment. Finds the voice and lets the app's own speech
// code say one sentence. Prints no key and no voice ID, except that `find` writes the voice ID to the given file.
const fs = require('fs');
const [mode, out] = process.argv.slice(2), key = process.env.ELEVENLABS_API_KEY || '';
const NAME = 'Dan - Friendly, Relaxed & Real', API = process.env.TRY_VOICE_API || 'https://api.elevenlabs.io';
const stop = (text) => { console.log(text); process.exit(1); };
async function find() {
  const r = await fetch(`${API}/v1/shared-voices?page_size=100&search=${encodeURIComponent('Dan Friendly Relaxed Real')}`, { headers: { 'xi-api-key': key } });
  if (!r.ok) stop(`the voice list answers ${r.status}: the key is wrong or may not read voices`);
  const same = ((await r.json()).voices || []).filter((v) => v.name === NAME);
  if (same.length !== 1) stop(`expected one voice with the chosen name, found ${same.length}`);
  fs.writeFileSync(out, same[0].voice_id, { mode: 0o600 }); console.log('the chosen voice was found');
}
async function speak() {
  const { ElevenLabsSpeechService } = require(process.cwd() + '/dist/modules/realtime/elevenlabs-speech.service.js');
  const settings = { 'elevenlabs.apiKey': key, 'elevenlabs.model': process.env.ELEVENLABS_MODEL || undefined, 'elevenlabs.baseUrl': process.env.TRY_VOICE_WS };
  const metrics = { now: () => Date.now(), observe() {}, increment() {} };
  const s = new ElevenLabsSpeechService({ get: (k) => settings[k] }, metrics);
  let bytes = 0, first, t;
  const result = new Promise((resolve) => {
    setTimeout(() => resolve('timeout'), 20000).unref();
    s.open('try', fs.readFileSync(out, 'utf8').trim(), {
      onAudio: (_id, payload) => { first ??= Date.now() - t; bytes += Buffer.from(payload, 'base64').length; return true; },
      onDone: () => resolve('ok'), onFailure: (code) => resolve(code),
    }).then((ready) => { if (!ready) return resolve('no connection'); t = Date.now(); s.say('try', 'one', '[cheerful] Hey there! It is great to finally talk to you.'); s.finish('try', 'one'); });
  });
  const end = await result; s.close('try');
  if (end !== 'ok' || bytes < 8000) stop(`the voice did not speak (${end}, ${bytes} bytes)`);
  console.log(`the voice spoke ${(bytes / 8000).toFixed(1)} seconds, first sound after ${first} ms`); process.exit(0);
}
(mode === 'find' ? find() : speak()).catch((e) => stop(`voice check failed: ${e.name}`));
