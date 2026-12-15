/* FunReminder Basketball V2 · audio/audioOutput.js (Phase 11). The playback adapter: runs the SoundDirector's
 * commands with WebAudio, or with an HTMLAudioElement when a file cannot be fetched/decoded (file://, a blocked
 * fetch, a decoder that refuses the format).
 *
 * - URLs come from the manifest, resolved against this module's own URL (web/assets/audio/...), so the app also
 *   works under a sub-path. Nothing lists a directory and nothing guesses a file name: when the JSON cannot be
 *   fetched, the generated table in manifestFallback.js (same generator, compared by a test) is used.
 * - Output: the app's AudioContext and its master gain (Settings > Sound volume / on-off) when the page hands them
 *   over (host.audioOutput()); otherwise a context of its own whose gain follows host.volume(). Two buses, 'sfx'
 *   and 'commentary', feed that master. The app's bell / TTS player is never touched.
 * - A file that fails both ways is skipped with ONE console.warn; the game and the other files go on.
 */
import { AUDIO_MANIFEST } from './manifestFallback.js';

const BASE = new URL('../../../assets/audio/', import.meta.url);
export const MANIFEST_URL = new URL('audio-manifest.json', BASE).href;
export const fileUrl = file => new URL(file, BASE).href;

/** the manifest from the repo JSON, or the generated fallback table when that fetch is blocked */
export async function loadManifest(fetchFn = (typeof fetch === 'function' ? fetch : null)) {
    try {
        if (!fetchFn) throw new Error('no fetch');
        const r = await fetchFn(MANIFEST_URL);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const m = await r.json();
        if (!m || !Array.isArray(m.files)) throw new Error('bad manifest');
        return { manifest: m, source: 'json' };
    } catch (e) {
        return { manifest: AUDIO_MANIFEST, source: 'fallback' };
    }
}

/**
 * @param {{ host: Object, manifest: Object }} o
 */
export function createAudioOutput(o) {
    const host = o.host || {};
    let manifest = o.manifest || AUDIO_MANIFEST;
    const byId = new Map();
    // Phase 18: files outside the shot manifest (Roo's prank), kept across manifest swaps; decoded with the rest
    const extras = [];
    const index = () => { byId.clear(); for (const f of manifest.files) byId.set(f.id, f); for (const f of extras) byId.set(f.id, f); };
    index();
    const bytes = new Map();       // id -> Promise<ArrayBuffer|null>
    const buffers = new Map();     // id -> AudioBuffer
    const html = new Map();        // id -> HTMLAudioElement (fallback path, ready to play)
    const failed = new Set(), warned = new Set();
    const voices = new Map();      // key -> { stop(at, fade) }
    let ctx = null, master = null, own = false, bus = null, disposed = false, touched = false;

    const OFFLINE = Symbol('offline'), pending = new Set();
    const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
    function warnOnce(id, why) {
        failed.add(id);
        if (warned.has(id)) return;
        warned.add(id);
        try { console.warn('[hoop audio] skipped ' + id + ': ' + why); } catch (e) {}
    }
    /** take the app's context (or make one) and build the two buses; null until the page has been touched */
    function ensure() {
        if (disposed) return null;
        if (!ctx) {
            let out = null;
            try { out = host.audioOutput ? host.audioOutput() : null; } catch (e) { out = null; }
            if (out && out.ctx && out.master) { ctx = out.ctx; master = out.master; own = false; }
            else {
                const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
                if (!AC || !o.allowOwnContext || !touched) return null;      // never before a user gesture
                try { ctx = new AC(); master = ctx.createGain(); master.connect(ctx.destination); own = true; } catch (e) { ctx = null; return null; }
            }
            bus = { sfx: ctx.createGain(), commentary: ctx.createGain() };
            bus.sfx.connect(master); bus.commentary.connect(master);
        }
        if (own) { try { master.gain.value = Math.max(0, Math.min(1, +host.volume() || 0)); } catch (e) {} }
        if (ctx.state === 'suspended') { try { ctx.resume().catch(() => {}); } catch (e) {} }
        return ctx;
    }
    function fetchBytes(id) {
        if (bytes.has(id)) return bytes.get(id);
        const f = byId.get(id);
        const p = (async () => {
            try {
                if (typeof fetch !== 'function') throw new Error('no fetch');
                const r = await fetch(fileUrl(f.file));
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return await r.arrayBuffer();
            } catch (e) {
                if (offline()) { bytes.delete(id); return OFFLINE; }     // not cached yet and no network: try again when online
                return null;
            }
        })();
        bytes.set(id, p);
        return p;
    }
    async function decode(id) {
        if (buffers.has(id) || html.has(id) || failed.has(id) || !ctx || pending.has(id)) return;
        pending.add(id);
        const data = await fetchBytes(id);
        pending.delete(id);
        if (data === OFFLINE) return;                                    // no warning, not failed: preload() retries online
        if (disposed || buffers.has(id) || html.has(id)) return;
        if (data) {
            try {
                const buf = await new Promise((res, rej) => {
                    const pr = ctx.decodeAudioData(data.slice(0), res, rej);
                    if (pr && pr.then) pr.then(res, rej);
                });
                if (buf) { buffers.set(id, buf); return; }
            } catch (e) { /* fall through to the element */ }
        }
        viaElement(id);
    }
    /** same file through an <audio> element (no fetch needed: works where fetch is blocked) */
    function viaElement(id) {
        if (typeof Audio !== 'function') { warnOnce(id, 'no decoder and no <audio>'); return; }
        const f = byId.get(id);
        let el;
        try { el = new Audio(); } catch (e) { warnOnce(id, 'no <audio>'); return; }
        el.preload = 'auto';
        const done = ok => { el.oncanplaythrough = el.onerror = null; if (ok) html.set(id, el); else warnOnce(id, 'cannot load ' + f.file); };
        el.oncanplaythrough = () => done(true);
        el.onerror = () => done(false);
        el.src = fileUrl(f.file);
        try { el.load(); } catch (e) { done(false); }
    }
    /** load and decode every enabled file; only once there is a context (i.e. after the first gesture), and not while
     *  the browser is offline (files not cached yet would only fail; the glue calls this again on 'online') */
    function preload() {
        if (!ctx || offline()) return;
        // release lines first: they are needed the moment the ball leaves the hand (a shot never waits for audio)
        const first = new Set(((manifest.commentary && manifest.commentary.lines) || []).filter(l => l.trigger === 'release').map(l => l.id));
        const order = manifest.files.filter(f => first.has(f.id)).concat(manifest.files.filter(f => !first.has(f.id)), extras);
        for (const f of order) if (f.enabled !== false && !failed.has(f.id)) decode(f.id);
    }
    const now = () => (ctx ? ctx.currentTime : (typeof performance !== 'undefined' ? performance.now() / 1000 : 0));
    const running = () => !!ctx && ctx.state === 'running';
    const ready = id => !failed.has(id) && (buffers.has(id) || html.has(id));

    function play(c) {
        const f = byId.get(c.id);
        if (!f || !ready(c.id)) return false;
        const t = now();
        if (buffers.has(c.id) && ctx) {
            const src = ctx.createBufferSource(), g = ctx.createGain();
            src.buffer = buffers.get(c.id);
            src.playbackRate.value = c.rate;
            g.gain.value = c.gain;
            src.connect(g); g.connect(bus[c.bus] || bus.sfx);
            const at = Math.max(c.at, t), late = Math.max(0, t - c.at) * c.rate;   // a slightly late start skips, never delays
            const off = (c.offset || 0) + late, dur = c.duration !== null && c.duration !== undefined ? Math.max(0.01, c.duration - late) : undefined;
            try { dur !== undefined ? src.start(at, off, dur) : src.start(at, off); } catch (e) { return false; }
            const v = {
                stop(when, fade) {
                    const s = Math.max(when, now());
                    try { g.gain.cancelScheduledValues(s); g.gain.setValueAtTime(g.gain.value, s); g.gain.linearRampToValueAtTime(0, s + fade); src.stop(s + fade + 0.01); } catch (e) {}
                }
            };
            voices.set(c.key, v);
            src.onended = () => { voices.delete(c.key); try { g.disconnect(); } catch (e) {} };
            return true;
        }
        const proto = html.get(c.id);
        if (!proto) return false;
        const el = proto.cloneNode(true);
        let timer = 0, endTimer = 0, fadeTimer = 0;
        const masterVol = () => { try { return Math.max(0, Math.min(1, +host.volume())); } catch (e) { return 0.7; } };
        const begin = () => {
            timer = 0;
            try {
                el.currentTime = c.offset || 0; el.playbackRate = c.rate; el.preservesPitch = false;
                el.volume = Math.max(0, Math.min(1, c.gain * masterVol()));
                const pr = el.play(); if (pr && pr.catch) pr.catch(() => {});
            } catch (e) {}
            if (c.duration) endTimer = setTimeout(() => { try { el.pause(); } catch (e) {} voices.delete(c.key); }, c.duration / c.rate * 1000);
        };
        const wait = Math.max(0, c.at - t);
        if (wait > 0.004) timer = setTimeout(begin, wait * 1000); else begin();
        voices.set(c.key, {
            stop(when, fade) {
                clearTimeout(timer); clearTimeout(endTimer); clearTimeout(fadeTimer);
                const s = Math.max(0, when - now()) * 1000;
                fadeTimer = setTimeout(() => { try { el.pause(); } catch (e) {} voices.delete(c.key); }, s + fade * 1000);
            }
        });
        return true;
    }
    /** run director commands; returns the ones that really started (for the debug log) */
    function run(cmds) {
        const started = [];
        for (const c of cmds) {
            if (c.op === 'play') { if (play(c)) started.push(c); }
            else if (c.op === 'stop') { const v = voices.get(c.key); if (v) v.stop(c.at, c.fade); }
            else if (c.op === 'stopAll') stopAll(c.fade);
        }
        return started;
    }
    function stopAll(fade = 0.02) { const t = now(); for (const v of [...voices.values()]) v.stop(t, fade); voices.clear(); }
    return {
        ensure, preload, run, stopAll, now, running, ready,
        /** a user gesture happened (a context of our own may now be made if the page has none to share) */
        touch() { touched = true; },
        get context() { return ctx; },
        get ownContext() { return own; },
        get manifest() { return manifest; },
        setManifest(m) { manifest = m; index(); },
        /** Phase 18: a file that is not in the shot manifest ({ id, file (relative to assets/audio), bus }) */
        addExtra(f) { if (!extras.some(x => x.id === f.id)) { extras.push({ enabled: true, bus: 'sfx', ...f }); index(); if (ctx && !offline()) decode(f.id); } },
        playing(key) { return voices.has(key); },
        get loaded() { return [...buffers.keys()].concat([...html.keys()].map(k => k + ' (element)')); },
        get failed() { return [...failed]; },
        get voices() { return voices.size; },
        dispose() {
            stopAll(0.01); disposed = true;
            try { if (bus) { bus.sfx.disconnect(); bus.commentary.disconnect(); } } catch (e) {}
            if (own && ctx) { try { ctx.close(); } catch (e) {} }
            ctx = null; bus = null;
        }
    };
}
