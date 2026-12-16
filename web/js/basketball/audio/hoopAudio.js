/* FunReminder Basketball V2 · audio/hoopAudio.js (Phase 11). Glue between the court in use (Classic 2D or Immersive
 * 3D, the same shot lifecycle contract) and the sound: shotEvents -> SoundDirector -> audioOutput.
 * Owned by classic/hoopMode.js (initHoopMode): attach(court) on every court swap, detach() on close.
 *
 * Gate, for both buses: host.soundOn() (Settings > Sound on + Effects), the tab visible, no alarm / TTS reminder
 * playing (host.alarmAudioActive / host.onAlarmAudio). The commentary bus also needs host.commentaryOn()
 * (Settings > Sound > Commentary, `sound.commentary`). Going silent stops both buses at once and drops what was
 * scheduled; afterwards only NEW sounds play (no catch-up).
 * Debug overlay with ?hoopdebug=1: last ball id, real contact sequence (N net touch, S score), played files, covered
 * contacts. It takes no pointer events and sits in the top-left corner, away from the pull area and the meter.
 */
import { createSoundDirector } from './soundDirector.js';
import { attachShotEvents } from './shotEvents.js';
import { createAudioOutput, loadManifest } from './audioOutput.js';
import { AUDIO_MANIFEST } from './manifestFallback.js';

export function createHoopAudio(host, opts = {}) {
    const call = (fn, d) => { try { return fn(); } catch (e) { return d; } };
    const soundOn = () => call(() => (host.soundOn ? !!host.soundOn() : true), true);
    const commentaryOn = () => call(() => (host.commentaryOn ? host.commentaryOn() !== false : true), true);
    const alarmOn = () => call(() => (host.alarmAudioActive ? !!host.alarmAudioActive() : false), false);
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const out = createAudioOutput({ host, manifest: AUDIO_MANIFEST, allowOwnContext: opts.allowOwnContext !== false });
    // Phase 18: Roo's prank line (assets/audio/fx/troll.wav, 3.12 s), through the same output, gate and volume
    const PRANK = { id: 'roo_troll', file: 'fx/troll.wav', bus: 'sfx', duration: 3.12 };
    out.addExtra(PRANK);
    // Phase 21.1 (DeMinh): commentary lines with trigger 'prank' (tools/resource_importer: "Troll user (bóng nổ)") join
    // troll.wav; each burst picks one at random, never the one just heard when another is ready. They are commentary
    // files, so they need the commentary switch too; with it off (or none loaded) only troll.wav is left.
    const prankRandom = typeof opts.random === 'function' ? opts.random : Math.random;
    let manifest = AUDIO_MANIFEST, lastPrank = null;
    let manifestSource = 'fallback', director = null, detachEvents = null, court = null, timer = 0, wasOpen = false;
    const played = [];            // test / debug log of started commands
    const muted = [];
    const map = new Map();        // ballId -> { t0, a0 } (sim time -> audio clock of the current frame)

    const open = bus => soundOn() && !hidden() && !alarmOn() && out.running() && (bus !== 'commentary' || commentaryOn());
    function build(manifest) {
        director = createSoundDirector({ manifest, rng: Math.random, canPlay: open, available: id => out.ready(id) });
    }
    build(AUDIO_MANIFEST);
    let manifestAsked = false;
    function askManifest() {                                            // first court open: the repo JSON (or the table)
        if (manifestAsked) return;
        manifestAsked = true;
        loadManifest().then(r => { manifestSource = r.source; if (r.source === 'json') { manifest = r.manifest; out.setManifest(r.manifest); director.setManifest(r.manifest); } if (court) out.preload(); });
        // (setManifest, never a new director: the first ball may already be in flight with its category and line)
    }

    function run(cmds) {
        if (!cmds.length) return;
        const started = out.run(cmds);
        for (const c of started) { played.push({ id: c.id, bus: c.bus, ballId: c.ballId, at: +c.at.toFixed(3), gain: +c.gain.toFixed(3), rate: +c.rate.toFixed(3), why: c.why }); }
        for (const c of cmds) if (c.op !== 'play') played.push({ op: c.op, key: c.key, ballId: c.ballId, why: c.why || '' });
        while (played.length > 200) played.shift();
        paint();
    }
    /* simulation time -> audio clock, frame by frame (a synchronous run of frames, e.g. a reduced-motion instant
       shot, continues the previous mapping instead of piling every sound onto "now") */
    const sink = {
        dribble(speed) { run(director.dribble(out.now(), speed)); },
        takeoff(p) { run(director.takeoff(p.attemptId, p.style, out.now())); },
        cancelTakeoff(p) { run(director.cancelTakeoff(p.attemptId, out.now())); },
        release(o) {
            const a = out.now();
            map.set(o.ballId, { t0: 0, a0: a });
            if (map.size > 8) map.delete(map.keys().next().value);
            run(director.release(o.ballId, { trace: o.trace, category: o.category, audioT: a, timeScale: 1 }));   // + the release line
        },
        frame(ballId, t0) {
            const m = map.get(ballId) || { t0: 0, a0: out.now() };
            const a = Math.max(out.now(), m.a0 + (t0 - m.t0));
            map.set(ballId, { t0, a0: a });
            director.frame(ballId, t0, a, 1);
        },
        events(list) { run(director.process(list, out.now())); },
        cancel(ballId) { run(director.cancelBall(ballId, out.now())); }
    };
    function check() {
        if (court && !out.context && out.ensure()) out.preload();      // the page was touched elsewhere: load now
        const isOpen = open('sfx');
        if (wasOpen && !isOpen) {                                     // sound off / tab hidden / alarm: silence now
            muted.push({ why: !soundOn() ? 'sound off' : hidden() ? 'hidden' : alarmOn() ? 'alarm' : 'context', at: +out.now().toFixed(3) });
            run(director.muteAll(out.now(), muted[muted.length - 1].why));
        }
        wasOpen = isOpen;
        run(director.tick(out.now()));
    }
    const onVis = () => check();
    let offAlarm = null;
    function unlock() {
        call(() => host.unlockSound && host.unlockSound());
        out.touch();
        if (out.ensure()) out.preload();
    }
    function onOnline() { if (court && out.ensure()) out.preload(); }
    function attach(c) {
        detach();
        court = c;
        askManifest();
        detachEvents = attachShotEvents(c.lifecycle, sink);
        if (out.ensure()) out.preload();                              // nothing is fetched before the page was touched
        wasOpen = open('sfx');
        if (!timer) timer = setInterval(check, 40);
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
        if (typeof window !== 'undefined') window.addEventListener('online', onOnline);   // files skipped offline load later
        if (!offAlarm && host.onAlarmAudio) offAlarm = call(() => host.onAlarmAudio(() => check()), null);
        const st = host.stage;
        if (st) { st.addEventListener('pointerdown', unlock, true); st.addEventListener('keydown', unlock, true); }
        if (host.courtEl) host.courtEl.addEventListener('keydown', unlock, true);
        paint();
    }
    /** court swapped or closed: the old court's balls lose every pending command */
    function detach() {
        if (detachEvents) { detachEvents(); detachEvents = null; }
        if (court) run(director.muteAll(out.now(), 'court closed'));
        court = null; map.clear();
        if (timer) { clearInterval(timer); timer = 0; }
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
        if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
        if (offAlarm) { call(() => offAlarm()); offAlarm = null; }
        const st = host.stage;
        if (st) { st.removeEventListener('pointerdown', unlock, true); st.removeEventListener('keydown', unlock, true); }
        if (host.courtEl) host.courtEl.removeEventListener('keydown', unlock, true);
        paint();
    }

    /* ---------- ?hoopdebug=1 overlay ---------- */
    const debugOn = call(() => /[?&]hoopdebug=1\b/.test(location.search), false);
    let overlay = null;
    function paint() {
        if (!debugOn || !host.stage) return;
        if (!overlay) {
            overlay = document.createElement('pre');
            overlay.id = 'hoopAudioDebug';
            overlay.setAttribute('aria-hidden', 'true');
            overlay.style.cssText = 'position:absolute;left:4px;top:4px;margin:0;max-width:44%;max-height:38%;overflow:hidden;z-index:6;' +
                'pointer-events:none;font:10px/1.25 ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.55);padding:4px 6px;border-radius:6px;white-space:pre-wrap';
        }
        if (!court) { overlay.remove(); return; }
        if (overlay.parentNode !== host.stage) host.stage.appendChild(overlay);
        const id = director.lastBallId, i = id !== null ? director.info(id) : null;
        const lines = ['ball ' + (id ?? '-') + '  ' + (i ? (i.seq || '-') : '-') + (i && i.predicted ? '  pred ' + i.predicted + (i.predOK ? '' : ' ✗') : '')];
        if (i) {
            lines.push('played: ' + (i.played.map(p => p.id + (p.gain < 0.999 ? '×' + p.gain.toFixed(2) : '')).join(', ') || '-'));
            if (i.blocked.length) lines.push('covered: ' + i.blocked.join(', ') + (i.clip ? ' by ' + i.clip.id : ''));
            if (i.deviations.length) lines.push('diverged: ' + i.deviations.join('; '));
        }
        lines.push((out.running() ? 'audio on' : 'audio locked') + ' · ' + manifestSource + (out.failed.length ? ' · failed ' + out.failed.join(',') : ''));
        overlay.textContent = lines.join('\n');
    }

    function prankPool() {
        const pool = [];
        if (out.ready(PRANK.id)) pool.push({ id: PRANK.id, bus: 'sfx', duration: PRANK.duration });
        if (!open('commentary')) return pool;
        const files = new Map(((manifest && manifest.files) || []).map(f => [f.id, f]));
        for (const l of (manifest && manifest.commentary && manifest.commentary.lines) || []) {
            const f = files.get(l.id);
            if (l.trigger !== 'prank' || !f || f.enabled === false || !out.ready(l.id)) continue;
            pool.push({ id: l.id, bus: 'commentary', duration: Number.isFinite(f.duration) && f.duration > 0 ? f.duration : PRANK.duration });
        }
        return pool;
    }

    return {
        attach, detach, unlock,
        get director() { return director; },
        get output() { return out; },
        get played() { return played.slice(); },
        get muted() { return muted.slice(); },
        get manifestSource() { return manifestSource; },
        get attached() { return !!court; },
        get timers() { return timer ? 1 : 0; },
        info: id => director.info(id === undefined ? director.lastBallId : id),
        /** Phase 18: Roo's prank line, once: only through the same gate as every court sound (sound on, tab visible, no
         *  alarm / TTS), never on top of itself; { started, duration, id } (not started: the prank goes on silently).
         *  Phase 21.1: one of troll.wav and the manifest's 'prank' lines (see prankPool) */
        playPrank() {
            const pool = open('sfx') && !out.playing('prank') ? prankPool() : [];
            if (!pool.length) {
                played.push({ id: null, op: 'prank-skipped', why: !open('sfx') ? 'closed' : out.playing('prank') ? 'already playing' : 'not loaded' });
                return { started: false, duration: PRANK.duration, id: null };
            }
            const fresh = pool.length > 1 ? pool.filter(p => p.id !== lastPrank) : pool;
            const pick = fresh[Math.min(fresh.length - 1, Math.floor(prankRandom() * fresh.length))];
            run([{ op: 'play', id: pick.id, bus: pick.bus, key: 'prank', at: out.now(), gain: 1, rate: 1, offset: 0, duration: null, ballId: null, why: 'prank' }]);
            const started = out.playing('prank');
            if (started) lastPrank = pick.id;
            return { started, duration: pick.duration, id: pick.id };
        },
        /** the lines a burst may pick now: troll.wav, then each enabled, loaded 'prank' line (commentary switch on) */
        get prankLines() { return prankPool().map(p => p.id); },
        stopPrank() { run([{ op: 'stop', key: 'prank', at: out.now(), fade: 0.15 }]); },
        log: () => director.log,
        open
    };
}
