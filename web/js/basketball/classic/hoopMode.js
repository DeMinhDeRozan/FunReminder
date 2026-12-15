/* FunReminder Basketball V2 · classic/hoopMode.js (Phase 03). HOOP MODE controller for the Classic court.
 *
 * Moved out of the inline HOOP MODE script in index.html. index.html keeps only a thin host bridge that hands
 * over the page's own pieces (input, send button, chat log, the original handleSend, isBanLocked, pickLine,
 * sounds, reduced motion). Behaviour kept from the old court: the pill + mate_hoop_mode, OK/Enter arms the
 * ball with the typed text, a make (after a short celebration) or "Just save it" / "Confirm and save" sends
 * through the page's OWN handleSend() (same validation, POST /reminder, history, ringing), Edit/Esc/toggle-off
 * and a ban give the text back, ban free play (fr_hoop_prev parking, unlimited shots, nothing sent), Roo lines.
 *
 * Reminder submission: ONLY the Reminder Mode adapter (adapters/reminderSubmit.js) can call the host send
 * action, and only this closure holds it. It is keyed to the armId (one armed reminder may take several
 * missed shots), claims the armId before sending, and re-checks the current arm, mode and ban state at call
 * time, so a make, its delayed celebration callback, "Just save it", reduced-motion confirmation and repeated
 * input converge on ONE submission. Free play never reaches it. Gameplay is local: no network in this file.
 *
 * Phase 05 game modes (mode picker #hoopMode, default Reminder, in memory only):
 *   reminder  the only mode that holds the submit adapter (above).
 *   free      Free Play: no reminder text, unlimited attempts, nothing sent.
 *   challenge a local ten-shot round (core/rules/challenge.js): attempts + score, final result, restart.
 *   moving    Moving Hoop: the basket oscillates (core/movingHoop.js), unlimited attempts, nothing sent.
 * A ban overrides the picker (ban free play, picker disabled; Reminder again afterwards). A mode change cancels
 * pending callbacks and the shot in flight (its result is 'cancelled' and counts nowhere), releases pointer capture
 * and gives an armed reminder's text back to the input for editing. Under reduced motion the game modes offer
 * "Have a go": one deterministic attempt (fixed per-attempt speed table, real physics, no animation).
 *
 * Phase 06 personal records (core/rules/stats.js): the release event binds { mode, spot, assisted, eligible } to the
 * releaseId; the single completed result is counted once against that tag (never reclassified by later UI changes).
 * Ban free play is not eligible; cancelled/superseded results only drop the tag; a direct save is not a shot.
 * Aggregates persist through the host's store (FR.store state 'hoopStats'), memory only when unavailable.
 * One result sound per result (swish for a make, achievement for a streak milestone / new Challenge best),
 * through the page's sfx (Settings > Sound). Commentary goes to the say row; a fired alarm keeps priority.
 */
import { createClassicCourt } from './court2d.js';
import { createReminderSubmitter } from '../adapters/reminderSubmit.js';
import { getPosition, POSITIONS } from '../core/positions.js';
import { DIFFICULTIES, DIFFICULTY_IDS, DEFAULT_DIFFICULTY, getDifficulty } from '../core/difficulty.js';
import { createChallengeRound } from '../core/rules/challenge.js';
import { createStoredStats } from '../core/rules/stats.js';
import { THEMES, THEME_IDS, QUALITY_IDS, QUALITY_NAMES, defaultHoopPrefs, normalizeHoopPrefs, stageBackground } from '../core/themes.js';
import { createHoopAudio } from '../audio/hoopAudio.js';
import { createPrankDice } from '../core/prankRules.js';

export const HOOP_KEY = 'mate_hoop_mode';
export const HOOP_PREV_KEY = 'fr_hoop_prev';
export const TIMING = Object.freeze({ celebrationMs: 1300, freeResetMs: 950 });
export const MODES = Object.freeze([
    Object.freeze({ id: 'reminder', name: 'Reminder' }),
    Object.freeze({ id: 'free', name: 'Free Play' }),
    Object.freeze({ id: 'challenge', name: 'Challenge (10 shots)' }),
    Object.freeze({ id: 'moving', name: 'Moving Hoop' })
]);
export const DEFAULT_MODE = 'reminder';
/** Classic 2D offers exactly these five spots, in this order (every mode). All 11 registered positions stay in the
 *  shared core for the 3D renderer; an unsupported id falls back to the free throw. */
export const CLASSIC_POSITIONS = Object.freeze([
    Object.freeze({ id: 'ft', name: 'Free Throw' }),
    Object.freeze({ id: 'mid_range', name: 'Two-Pointer' }),
    Object.freeze({ id: 'three_top', name: 'Three-Pointer' }),
    Object.freeze({ id: 'logo', name: 'Logo' }),
    Object.freeze({ id: 'full_court', name: 'Full Court' })
]);
export const CLASSIC_DEFAULT_POSITION = 'ft';
/** Phase 07: the optional Immersive 3D court, imported only after the player picks it (never by chat or Classic) */
export const IMMERSIVE_MODULE = '../immersive/court3d.js';
export const RENDERERS = Object.freeze([{ id: 'classic', name: 'Classic 2D' }, { id: '3d', name: 'Immersive 3D' }]);
/** a cheap WebGL2 probe BEFORE anything 3D is requested (the throwaway context is released at once) */
export function webgl2Available() {
    try {
        const c = document.createElement('canvas'), gl = c.getContext('webgl2');
        if (!gl) return false;
        const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
        return true;
    } catch (e) { return false; }
}
export const classicPositionId = id => (CLASSIC_POSITIONS.some(p => p.id === id) && getPosition(id) ? id : CLASSIC_DEFAULT_POSITION);
/** reduced motion, game modes: the solved make scaled by this table, attempt by attempt (deterministic, no RNG) */
export const REDUCED_SPEED_TABLE = Object.freeze([1.0, 1.035, 0.985, 0.95, 1.0, 1.06, 0.97, 1.01, 0.93, 1.0]);
export const PERFECT_LINES = [
    "Perfect Swish. Didn't even touch the sides.",
    "Nothin' but net. Not a whisker of rim.",
    "Pure. Silk. Perfect Swish, mate.",
    "That one never touched iron. Beauty."
];
/** {n} = the streak */
export const STREAK_LINES = [
    "That's {n} in a row. On fire, mate!",
    "{n} straight. Someone call the scouts.",
    "{n} on the trot. Don't get cocky.",
    "Streak's at {n}. The rim's scared of ya."
];
export const BEST_LINES = [
    "New personal best, legend!",
    "That's a record. Frame it.",
    "Best round yet. Ripper!"
];
export const IMMERSIVE_LINES = [
    "Whoa, full 3D. Mind the rafters.",
    "Big court now. Same rim, same rules.",
    "Fancy. Walk it in, hold Space, let 'er rip."
];
export const GAME_SCORE_LINES = [
    "Cash. Nothin' but net, mate.",
    "Ripper! Do it again.",
    "Buckets. Too easy.",
    "Bang. That's the good stuff.",
    "Fair dinkum, that was clean.",
    "In it goes. Rack 'em up."
];

/* Roo's sledging when a shot misses (never the same one twice in a row, through the page's pickLine) */
export const MISS_LINES = [
    "Airball. Even the net's embarrassed for ya.",
    "Oi, the hoop's the orange one. Just so we're clear.",
    "Ya should watch more NBA, ey.",
    "Ya threw that like it owed ya money.",
    "Nice arc, mate. Wrong postcode.",
    "Rim said nah, not today.",
    "That's goin' straight on the blooper reel, champ.",
    "All backboard, no dignity.",
    "Me nan shoots better than that, and she's a kangaroo.",
    "Bricked it. Have another crack, the ball's still warm.",
    "Swing and a miss. Wrong sport, legend.",
    "That ball's got more bounce than your effort, mate."
];
/* FREE PLAY pools (ban only): separate so a tease during a ban is never mistaken for a real miss */
export const FREE_MISS_LINES = [
    "Still in the bin, and still can't shoot. Rough arvo.",
    "Ya got nowhere to be, mate, and ya still rushed it.",
    "All the time in the world. Maybe use some of it.",
    "Bricked it. Nobody's even watchin', which is worse.",
    "That one went to the servo and didn't come back.",
    "Strewth. The backboard's filin' a complaint.",
    "Fair dinkum, that was a dunny shot.",
    "Even the bin chicken would've sunk that one.",
    "Ya nan's got a better release, and she's on smoko.",
    "Ball's embarrassed. It's hidin' over there.",
    "Crikey. Nice arc, wrong postcode.",
    "Miss. Clock's not movin' any faster, ey.",
    "Ya shootin', or just throwin' things? Hard to tell.",
    "Rim said nah. Rim says nah a lot to you.",
    "Off the shed, off the fence, off into the paddock.",
    "That's a snag off the barbie, mate. Straight on the ground.",
    "Air. Just air. Beautiful, empty air.",
    "Ya had one job and the ball had other plans.",
    "She'll be right. Eventually. Not that shot though.",
    "Miss number too-many. Have a bikkie and reset.",
    "Ya threw that like it owed ya money. Again.",
    "That arc was a cry for help, mate.",
    "Backboard's gettin' more touches than the net.",
    "No worries, plenty of balls left. Infinite, actually."
];
export const FREE_SCORE_LINES = [
    "Cracker shot, mate. Still in the bin though.",
    "Swish. Doesn't shorten the clock, but nice.",
    "Ripper! Dead-set ripper. Now do it again.",
    "Nothin' but net. Nothin' but time, either.",
    "Beauty. Roo approves. Roo can't unban ya.",
    "Bang. That's the good stuff.",
    "Fair dinkum, that was clean.",
    "Money. Shame it won't buy ya out of the bin.",
    "Oi! Look at that. Bench player of the year.",
    "Buckets. Keep warm, yer nearly out.",
    "She'll be right, that one went straight down.",
    "Too easy. Rack 'em up again."
];

/**
 * @param {Object} host from the index.html bridge: DOM elements + page capabilities
 *   { userInput, sendBtn, chatBox, courtEl, stage, canvas, statusEl, sayEl, btnShoot, btnSkip, btnEdit, toggleBtn,
 *     posSel, levelSel, assistBox, assistWrap, send, isBanLocked, pickLine, unlockSound, updateSendBtn,
 *     appendMessage, reducedMotion, playSfx,
 *     Phase 11 sound: soundOn, commentaryOn, volume, audioOutput, alarmAudioActive, onAlarmAudio }
 */
export function initHoopMode(host) {
    const { userInput, sendBtn, chatBox, courtEl, statusEl, sayEl, btnShoot, btnSkip, btnEdit, toggleBtn } = host;
    const body = document.body;
    const origPlaceholder = userInput.placeholder;
    const pick = a => a[Math.floor(Math.random() * a.length)];          // cosmetic status lines only

    let on = false, armed = false, armId = 0, nextArmId = 0, text = '', reduced = false, free = false, sayTimer = 0;
    let fullscreen = false;                                             // Phase 12: the 3D screen is fullscreen (play only)
    const MOTION_LINE = "Motion is set to reduced, so dragging the ball is off. Hit Have a go to shoot, or set Settings › Motion to Follow my device.";
    const MOTION_LINE_3D = "Motion is set to reduced, so timed Space shots are off. Hit Have a go to shoot, or set Settings › Motion to Follow my device.";
const NO_BALL_LINE = "No reminder on the ball yet. Type one below and hit OK, or pick Free Play to just shoot.";
const FULLSCREEN_LINE = "Fullscreen is just for fun: nothing gets sent from here. Exit fullscreen to save your reminder.";
    let celebration = null, freeReset = null;                           // pending timers, invalidated on any change
    let mode = DEFAULT_MODE, attemptNo = 0, lastResult = null;                             // game mode (memory only) + reduced-motion attempt index
    const round = createChallengeRound();
    const { modeSel, hudEl, btnRestart } = host;
    const gameMode = () => !free && mode !== 'reminder';                // Free Play / Challenge / Moving Hoop (not the ban)
    const roundOver = () => mode === 'challenge' && round.done;
    let stopMotionWatch = null;                                         // live reduced-motion subscription while the court is open

    const sfxLog = [];                                                  // test hook: sounds actually requested
    const soundOn = () => { try { return host.soundOn ? !!host.soundOn() : true; } catch (e) { return true; } };
    const sfx = n => {
        if (!soundOn()) return;                                         // Settings > Sound (the page's sfx checks it too)
        sfxLog.push(n); if (sfxLog.length > 200) sfxLog.shift();
        try { host.playSfx(n); } catch (e) {}
    };
    const rooPref = k => { try { return host.rooPref ? host.rooPref(k) !== false : true; } catch (e) { return true; } };

    /* ---------- Phase 06: personal records ---------- */
    const statsStore = host.statsStore || null;
    const statsPersist = createStoredStats(statsStore && {
        ready: () => !statsStore.available || statsStore.available(),
        load: () => statsStore.load(),
        save: v => statsStore.save(v)
    });
    const recorder = statsPersist.recorder, ensureStats = () => statsPersist.ensure();

    /* ---------- Phase 08: display preferences (court theme, 3D graphics quality), FR.store state 'hoopPrefs' ----------
       Read once the store is ready; a choice made before that wins over what is stored. When storage is missing or
       a write fails the choice still applies for this visit. Nothing here touches stats, alarms or reminder text. */
    const prefsStore = host.prefsStore || null;
    let prefs = defaultHoopPrefs(), prefsLoaded = false, prefsWriteFailed = false;
    const prefsDirty = new Set();
    const prefsReady = () => { try { return !!prefsStore && (!prefsStore.available || prefsStore.available()); } catch (e) { return false; } };
    function loadPrefs() {
        if (prefsLoaded || !prefsReady()) return prefs;
        let stored = defaultHoopPrefs();
        try { stored = normalizeHoopPrefs(prefsStore.load()); } catch (e) {}
        for (const k of prefsDirty) stored[k] = prefs[k];
        prefs = stored; prefsLoaded = true;
        if (prefsDirty.size) savePrefs();
        try { applyAim(); } catch (e) {}                                // Phase 13: a late store brings the saved Aim correction (no-op before setup)
        return prefs;
    }
    function savePrefs() {
        if (!prefsReady()) return;
        try { prefsStore.save({ v: prefs.v, theme: prefs.theme, quality: prefs.quality, aim: prefs.aim === true, meter: prefs.meter !== false, pranks: prefs.pranks !== false }); prefsWriteFailed = false; prefsDirty.clear(); }
        catch (e) { prefsWriteFailed = true; }
    }
    let prefsRetry = 0, prefsTries = 0;
    function setPref(k, v) {
        loadPrefs(); prefs[k] = v; prefsDirty.add(k);
        if (prefsLoaded) { savePrefs(); return; }
        if (!prefsRetry && prefsStore) {                                // the store is not up yet: keep trying for ~30 s
            prefsTries = 0;
            const again = () => { prefsRetry = 0; loadPrefs(); if (!prefsLoaded && ++prefsTries < 60) prefsRetry = setTimeout(again, 500); };
            prefsRetry = setTimeout(again, 500);
        }
    }
    let challengeLogged = -1, lastCount = null;

    /* ---------- the optional stats view (outside the playable stage) ---------- */
    const { statsEl, statsBtn } = host;
    let statsOpen = false;
    if (statsBtn && statsEl) {
        statsEl.hidden = true; statsBtn.setAttribute('aria-expanded', 'false');
        statsBtn.addEventListener('click', () => {
            statsOpen = !statsOpen; statsEl.hidden = !statsOpen; statsBtn.setAttribute('aria-expanded', statsOpen ? 'true' : 'false');
            renderStats();
        });
    }
    /** the five Classic spots, then any 3D-only spot that has records */
    function statsSpotIds() {
        const ids = CLASSIC_POSITIONS.map(p => p.id), raw = recorder.snapshot().pos;
        for (const p of POSITIONS) if (!ids.includes(p.id) && raw[p.id] && (raw[p.id].m[0] || raw[p.id].a[0])) ids.push(p.id);
        return ids;
    }
    const spotName = id => { const c = CLASSIC_POSITIONS.find(p => p.id === id); if (c) return c.name; const p = getPosition(id); return p ? p.name : id; };
    const pct = x => (x === null ? '–' : (Math.round(x) === x ? x : x.toFixed(1)) + '%');
    function renderStats() {
        if (!statsEl || !statsOpen) return;
        ensureStats();
        const v = recorder.view(statsSpotIds());
        const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
        statsEl.textContent = '';
        const head = el('div', 'court-stats-head');
        head.appendChild(el('strong', null, 'Your shooting'));
        head.appendChild(el('span', null, v.total.attempts ? v.total.makes + '/' + v.total.attempts + ' made · ' + pct(v.total.pct) : 'No shots yet'));
        statsEl.appendChild(head);
        const t = el('table', 'court-stats-table');
        t.appendChild(el('caption', null, 'Your own shots by spot. Assisted = Shoot for me, Have a go or aim correction, counted separately.'));
        const hr = el('tr');
        for (const h of ['Spot', 'Shots', 'Made', '%', 'Streak', 'Best', 'Perfect', 'Assisted']) { const th = el('th', null, h); th.scope = 'col'; hr.appendChild(th); }
        const thead = el('thead'); thead.appendChild(hr); t.appendChild(thead);
        const tb = el('tbody');
        v.rows.forEach((r, i) => {
            const tr = el('tr'), m = r.manual, a = r.assisted;
            const th = el('th', null, spotName(r.positionId)); th.scope = 'row'; tr.appendChild(th);
            for (const c of [m.attempts, m.makes, pct(m.pct), m.streak, m.bestStreak, m.perfect]) tr.appendChild(el('td', null, String(c)));
            tr.appendChild(el('td', null, a.attempts ? a.makes + '/' + a.attempts : '–'));
            tb.appendChild(tr);
        });
        t.appendChild(tb); statsEl.appendChild(t);
        statsEl.appendChild(el('div', 'court-stats-foot', 'Challenge best: ' + (v.challengeRounds ? pts(v.challengeBest) : '–') +
            (statsPersist.persistent && !statsPersist.writeFailed ? ' · Saved on this device' : ' · Kept for this visit (saving unavailable)')));
    }
    const setStatus = s => { statusEl.textContent = s; };
    const banned = () => { try { return !!host.isBanLocked(); } catch (e) { return true; } };

    /* ---------- Reminder Mode adapter: the only reference to the host send action ---------- */
    const submitter = createReminderSubmitter({
        send: () => {
            const t = text;
            unarm(false);
            userInput.value = t; host.updateSendBtn();         // the page's own flow does the rest
            host.send();
        },
        currentArmId: () => (armed ? armId : null),
        allowed: () => on && !free && !banned() && !fullscreen       // Phase 12: fullscreen is for play only
    });

    function cancelTimers() {
        if (celebration) { clearTimeout(celebration.timer); celebration = null; }
        if (freeReset) { clearTimeout(freeReset.timer); freeReset = null; }
    }

    /* ---------- the court ---------- */
    const courtHooks = {
            canAim: () => on && (armed || free || (gameMode() && !roundOver())),
            reduced: () => reduced,
            ballInNet: () => reduced && armed && mode === 'reminder',
            label: () => (armed ? text : null),
            onRelease: ({ auto, assistUsed, releaseId, positionId }) => {
                prankDice.attemptCompleted();                              // Phase 18: the prank's warm-up / cool-down count real shots
                lastReleaseMeta = { auto: auto === true, assistUsed: assistUsed === true, releaseId };
                ensureStats();
                recorder.tagRelease({ releaseId, positionId, mode, assisted: auto === true || assistUsed === true,
                                      eligible: on && !free });          // bound NOW: later UI changes cannot reclassify it
                setStatus(auto ? 'Here goes nothing…' : '…');
            },
            onResult: (p) => {
                lastResult = p;
                const st = recorder.record(p); lastCount = st;
                if (p.made) scored(p); else missed(p);
                afterResult(p, st);
            },
            onDropped: p => { recorder.record(p); },
            /* Phase 13: a grab on the ball that cannot shoot says why (it used to be silent: "Shots 0" with no clue) */
            refused: why => {
                if (why === 'reduced') setStatus(renderer === '3d' ? MOTION_LINE_3D : MOTION_LINE);
                else if (why === 'not-live') setStatus(roundOver() ? 'Round over. Hit Restart for another ten.'
                    : mode === 'reminder' && !free ? NO_BALL_LINE : 'Hang on, the ball is not ready yet.');
            },
            aimBlockedHint: () => (roundOver() ? 'Round over: Restart for another ten'
                : mode === 'reminder' && !free && !armed ? 'Reminder mode: type a reminder below and hit OK to load the ball · or pick Free Play to just shoot' : null),
            /* Phase 18: Roo's prank. One roll per eligible manual attempt: Free Play only (not a reminder, a ban, a Challenge,
               the Moving Hoop), Roo's pranks on, no tour on screen; a forced one (dev) skips the dice but not those rules */
            prankRoll: ({ manual }) => {
                if (!manual || !prankEligible()) return false;
                return prankDice.roll();
            },
            prankAudio: () => hoopAudio.playPrank(),
            prankEvent: (kind) => {
                prankLog.push(kind);
                if (kind === 'abort' || kind === 'done') { try { hoopAudio.stopPrank(); } catch (e) {} }
                if (kind === 'done' || kind === 'abort') syncControls();
            },
            debugInfo: () => {
                const v = recorder.view(statsSpotIds());
                const n = v.rows.reduce((a, r) => a + r.manual.attempts + r.assisted.attempts, 0);
                return 'mode ' + mode + (free ? ' (ban)' : '') + ' · armed ' + armed + ' · stats ' + n + ' shots on these spots · store '
                    + (statsPersist.persistent ? (statsPersist.writeFailed ? 'WRITE FAILED' : 'saved') : 'not ready (kept in memory)');
            },
            onRest: ({ onRack, missed }) => {
                if (roundOver()) return;                                // the final result stays on screen
                const loose = free || gameMode();
                if (missed) { setStatus(loose ? 'Back on your spot. Have another crack.' : 'Back on your spot. Shoot again.'); return; }
                setStatus(onRack
                    ? (loose ? "It rolled off, so it's back on your spot. Have another crack." : "It rolled off, so it's back on your spot. Shoot again.")
                    : (loose ? "Ball's live where it lies. Have another crack."
                             : "Ball's live where it lies. Shoot from there, or let me fetch it."));
            },
            keyShoot: () => {
                if (!on || !(armed || free || gameMode()) || court.state !== 'aim') return false;
                autoThrow(); return true;
            },
            sfx, status: setStatus,
            idleText: () => (roundOver() ? 'Round over. Play again?' : null),
            stateChange: () => syncControls(),
            onFatal: reason => { setTimeout(() => fallBackToClassic(reason), 0); },  // 3D only: context lost
            /* Phase 12 (3D screen): the page's controls it shows, its Back to Classic button, its fullscreen state */
            screenParts: () => [
                { el: posSel && posSel.closest('.court-opts'), slot: 'shot' },
                { el: modeSel && modeSel.closest('.court-modes'), slot: 'game' },
                { el: btnShoot.closest('.court-actions'), slot: 'play' },
                { el: statusEl, slot: 'msg' }, { el: sayEl, slot: 'msg' },
                { el: statsEl, slot: 'stats' }
            ].filter(p => p.el),
            backToClassic: () => { setRenderer('classic'); },
            fullscreenChange: on2 => {
                fullscreen = !!on2;
                body.classList.toggle('hoop-fs', fullscreen);
                if (fullscreen && celebration) { clearTimeout(celebration.timer); celebration = null; }   // nothing sends from here
                if (fullscreen) setStatus(armed ? FULLSCREEN_LINE : "Fullscreen. Esc or Exit fullscreen to come back.");
                else if (on && armed) paintArmControls(false);
            }
    };
    /* Phase 11: one sound system for both courts (contacts, net, floor, commentary) */
    const hoopAudio = createHoopAudio(host);
    // its own dice (the browser's crypto), nothing to do with the shot: the physics has no randomness at all
    const cryptoRandom = () => { try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; } catch (e) { return Math.random(); } };
    const prankDice = createPrankDice({ random: cryptoRandom });
    const prankLog = [];
    function prankEligible() {
        if (prefs.pranks === false || !on || free || armed || mode !== 'free' || renderer !== '3d') return false;
        try { if (document.body.classList.contains('fr-tour-on')) return false; } catch (e) {}
        return true;
    }
    try { if (/[?&]hoopprank=1\b/.test(location.search)) prankDice.forceNext(); } catch (e) {}   // dev: the next eligible shot
    let lastReleaseMeta = null;
    loadPrefs();
    const classicCourt = createClassicCourt({ stage: host.stage, canvas: host.canvas, hooks: courtHooks, theme: prefs.theme });
    let court = classicCourt, renderer = 'classic', switchToken = 0, loading3d = false, lastFallback = null, courts3d = 0;

    /* ---------- spot / level controls ---------- */
    const { posSel, levelSel, assistBox, assistWrap } = host;
    const meterBox = host.meterBox || null, pranksBox = host.pranksBox || null;
    if (posSel) {
        fillSpots(CLASSIC_DEFAULT_POSITION);
        posSel.addEventListener('change', () => { const id = spotIdFor(posSel.value); posSel.value = id; court.setPosition(id); syncControls(); revealBall(); });
    }
    /** Classic: exactly the five spots. Immersive 3D: all 11 registered positions (wings, corners, elbows included). */
    function spotList() { return renderer === '3d' ? POSITIONS.map(p => ({ id: p.id, name: spotName(p.id) })) : CLASSIC_POSITIONS; }
    function spotIdFor(id) { return renderer === '3d' ? (getPosition(id) ? id : CLASSIC_DEFAULT_POSITION) : classicPositionId(id); }
    function fillSpots(selected) {
        if (!posSel) return;
        posSel.textContent = '';
        for (const p of spotList()) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; posSel.appendChild(o); }
        posSel.value = spotIdFor(selected);
    }
    const currentSpot = () => (posSel ? posSel.value : court.position.id);

    /* ---------- renderer: Classic 2D (initial) or Immersive 3D (lazy) ---------- */
    const { viewSel } = host;
    if (viewSel) {
        viewSel.textContent = '';
        for (const r of RENDERERS) { const o = document.createElement('option'); o.value = r.id; o.textContent = r.name; viewSel.appendChild(o); }
        viewSel.value = 'classic';
        viewSel.addEventListener('change', () => { setRenderer(viewSel.value); });
    }
    /* ---------- Phase 08: court theme (both renderers) and 3D graphics quality ---------- */
    const { themeSel, qualitySel, qualityWrap } = host;
    if (themeSel) {
        themeSel.textContent = '';
        for (const id of THEME_IDS) { const o = document.createElement('option'); o.value = id; o.textContent = THEMES[id].name; themeSel.appendChild(o); }
        themeSel.addEventListener('change', () => setTheme(themeSel.value));
    }
    if (qualitySel) {
        qualitySel.textContent = '';
        for (const id of QUALITY_IDS) { const o = document.createElement('option'); o.value = id; o.textContent = QUALITY_NAMES[id]; qualitySel.appendChild(o); }
        qualitySel.addEventListener('change', () => setQuality(qualitySel.value));
    }
    /** colours only: a shot in the air keeps flying, its result is unchanged */
    function setTheme(id) {
        id = THEME_IDS.includes(id) ? id : 'default';
        setPref('theme', id);
        applyPrefs();
    }
    /** 3D only: Auto / Low / High (Classic has nothing to scale); the simulation is never rebuilt */
    function setQuality(q) {
        q = QUALITY_IDS.includes(q) ? q : 'auto';
        setPref('quality', q);
        applyPrefs();
    }
    function applyPrefs() {
        loadPrefs();
        try { host.stage.style.background = renderer === '3d' ? '#040507' : stageBackground(prefs.theme); } catch (e) {}
        classicCourt.setTheme(prefs.theme);                             // Phase 12: themes are Classic's only
        if (court !== classicCourt && court.setQuality) court.setQuality(prefs.quality);
        if (themeSel) { themeSel.value = prefs.theme; const w = themeSel.closest('label'); if (w) w.hidden = renderer === '3d'; }
        if (qualitySel) qualitySel.value = prefs.quality;
        if (qualityWrap) qualityWrap.hidden = renderer !== '3d';
    }
    applyPrefs();

    /** move everything the player chose onto the next court; the old one is cancelled and disposed first */
    function swapCourt(next, name) {
        cancelTimers();                                                 // a pending celebration can never send after this
        const old = court, wasMounted = old.mounted, spot = currentSpot();
        if (wasMounted) { old.reset(); old.dispose(); }                 // cancels its shot (counted nowhere) and frees it
        court = next; renderer = name;
        if (on && wasMounted) hoopAudio.attach(court); else hoopAudio.detach();
        if (viewSel) viewSel.value = name;
        fillSpots(spot);                                                // back in Classic, a side spot maps to ft
        court.setPosition(posSel ? posSel.value : spotIdFor(spot));
        court.setDifficulty(levelSel ? levelSel.value : old.difficulty);
        court.setAimCorrection(old.aimCorrection && getDifficulty(court.difficulty).aimCorrection.available === true);
        if (court.setPowerMeter) court.setPowerMeter(prefs.meter !== false);   // Phase 18: the same choice on either court
        body.classList.toggle('hoop-3d', name === '3d');
        applyPrefs();
        if (on && wasMounted) {
            court.mount();                                              // 3D: may throw (no context); the caller falls back
            court.setMovingHoop(mode === 'moving');                     // also resets the ball (armed text stays on it)
        } else court.setMovingHoop(mode === 'moving');
        syncControls(); revealBall();
    }
    /** @returns {Promise<string>} the renderer in use afterwards */
    async function setRenderer(want) {
        want = want === '3d' ? '3d' : 'classic';
        const token = ++switchToken;
        if (want === 'classic') {
            loading3d = false;
            if (renderer !== 'classic') { swapCourt(classicCourt, 'classic'); if (on) setStatus('Back on the Classic court.'); }
            else if (viewSel) viewSel.value = 'classic';
            return renderer;
        }
        if (renderer === '3d') return renderer;
        if (!webgl2Available()) { fallBackToClassic('no-webgl2'); return renderer; }   // nothing 3D is requested
        loading3d = true;
        if (on) setStatus('Loading the 3D court…');
        let mod;
        try { mod = await import(IMMERSIVE_MODULE); }
        catch (e) { if (token === switchToken) { loading3d = false; fallBackToClassic('load-failed'); } return renderer; }
        if (token !== switchToken) return renderer;                     // superseded by a later choice
        loading3d = false;
        try {
            courts3d++;
            loadPrefs();
            const c3 = mod.createImmersiveCourt({ stage: host.stage, canvas2d: host.canvas, hooks: courtHooks,
                                                 firstReleaseId: courts3d * 1e6 + 1,       // ids never repeat across courts
                                                 quality: prefs.quality, modelUrl: host.courtModelUrl });
            swapCourt(c3, '3d');
            if (on) setStatus(armed ? (renderer === '3d' ? 'Same reminder, new court. Hold Space and let go in the green.' : 'Same reminder, new court. Pull the ball down and let go.') : modeIntro());
            showSay(host.pickLine('hoop3d', IMMERSIVE_LINES));
        } catch (e) { fallBackToClassic('start-failed'); }
        return renderer;
    }
    /** missing WebGL2, failed import, failed start or a lost context: playable Classic, typed words kept */
    function fallBackToClassic(reason) {
        lastFallback = reason;
        if (renderer !== 'classic') {
            const dead = court;
            renderer = 'classic'; court = classicCourt;                 // never leave a broken court in charge
            hoopAudio.detach();
            try { dead.dispose(); } catch (e) {}
            cancelTimers();
            body.classList.remove('hoop-3d');
            applyPrefs();
            fillSpots(currentSpot());
            court.setPosition(posSel ? posSel.value : CLASSIC_DEFAULT_POSITION);
            court.setMovingHoop(mode === 'moving');
            if (on && !court.mounted) { court.mount(); court.reset(); }
            if (on) hoopAudio.attach(court);
        }
        if (viewSel) viewSel.value = 'classic';
        syncControls();
        const why = reason === 'no-webgl2' ? "This device can't run the 3D court (no WebGL2)."
            : reason === 'context-lost' ? 'The 3D court stopped (graphics reset).'
            : "The 3D court didn't load.";
        if (on) { setStatus(why + ' Back on Classic. Your words are safe.'); showSay(why + ' Classic it is, mate.'); }
    }

    if (levelSel) {
        levelSel.textContent = '';
        for (const id of DIFFICULTY_IDS) { const o = document.createElement('option'); o.value = id; o.textContent = DIFFICULTIES[id].name; levelSel.appendChild(o); }
        levelSel.value = DEFAULT_DIFFICULTY;
        levelSel.addEventListener('change', () => {
            court.setDifficulty(levelSel.value);
            applyAim();                                                 // Realistic forces 0; leaving it restores the saved choice
            syncControls();
        });
    }
    /* Phase 13: Aim correction on Easy, Normal and Hard (opt-in, saved in the court prefs); Realistic is always 0 and
       the switch is hidden there. The saved choice is never overwritten by a Realistic visit. */
    function aimAllowed() { return getDifficulty(court.difficulty).aimCorrection.available === true; }
    function applyAim() {
        loadPrefs();
        const want = prefs.aim === true;
        if (assistBox) assistBox.checked = want;
        court.setAimCorrection(want && aimAllowed());
        if (assistWrap) assistWrap.hidden = !aimAllowed();
        applyExtras();
    }
    /* Phase 18: "Show Shot Power Meter" and "Roo's Random Pranks" (saved with the court prefs, live) */
    function applyExtras() {
        if (meterBox) meterBox.checked = prefs.meter !== false;
        if (pranksBox) pranksBox.checked = prefs.pranks !== false;
        try { court.setPowerMeter && court.setPowerMeter(prefs.meter !== false); } catch (e) {}
        try { classicCourt.setPowerMeter && classicCourt.setPowerMeter(prefs.meter !== false); } catch (e) {}
    }
    function setPowerMeterPref(onOff) { setPref('meter', onOff !== false); applyExtras(); }
    function setPranksPref(onOff) { setPref('pranks', onOff !== false); applyExtras(); }
    if (meterBox) meterBox.addEventListener('change', () => setPowerMeterPref(meterBox.checked));
    if (pranksBox) pranksBox.addEventListener('change', () => setPranksPref(pranksBox.checked));
    if (assistBox) {
        assistBox.checked = false;                                      // off by default
        assistBox.addEventListener('change', () => {
            if (!aimAllowed()) { assistBox.checked = false; court.setAimCorrection(false); return; }
            setPref('aim', assistBox.checked === true);
            court.setAimCorrection(assistBox.checked && aimAllowed());
        });
    }
    applyAim();
    function syncControls() {
        const busyShot = !(court.state === 'idle' || court.state === 'aim');
        if (modeSel) modeSel.disabled = free;                           // a ban overrides the picker
        if (posSel) posSel.disabled = busyShot;
        if (levelSel) levelSel.disabled = court.state === 'drag';
        if (assistWrap) assistWrap.hidden = !aimAllowed();
        // a level change by any route: Realistic is 0, any other level takes the saved choice back
        const aimWant = prefs.aim === true && aimAllowed();
        if (court.aimCorrection !== aimWant) court.setAimCorrection(aimWant);
        if (assistBox && assistBox.checked !== (prefs.aim === true)) assistBox.checked = prefs.aim === true;
        try { court.refreshHint && court.refreshHint(); } catch (e) {}
    }

    /* ---------- game mode picker (Phase 05) ---------- */
    if (modeSel) {
        modeSel.textContent = '';
        for (const m of MODES) { const o = document.createElement('option'); o.value = m.id; o.textContent = m.name; modeSel.appendChild(o); }
        modeSel.value = DEFAULT_MODE;
        modeSel.addEventListener('change', () => setMode(modeSel.value));
    }
    if (btnRestart) btnRestart.addEventListener('click', () => { if (mode === 'challenge' && !free) startRound(); });
    function modeName(id) { const m = MODES.find(x => x.id === id); return m ? m.name : id; }
    const pts = n => n + (n === 1 ? ' pt' : ' pts');
    function paintHud() {
        const show = on && !free && mode === 'challenge';
        if (hudEl) {
            hudEl.hidden = !show;
            hudEl.textContent = !show ? '' : round.done
                ? 'Final: ' + pts(round.score) + ' · ' + round.makes + '/' + round.shots + ' made'
                : 'Shot ' + Math.min(round.attempts + 1, round.shots) + ' of ' + round.shots + ' · ' + pts(round.score);
        }
        if (btnRestart) { btnRestart.hidden = !show; btnRestart.textContent = round.done ? 'Play again' : 'Restart round'; }
    }
    function paintGameControls() {
        body.classList.toggle('hoop-game', gameMode());
        if (!gameMode()) { paintHud(); return; }
        btnSkip.disabled = true; btnEdit.disabled = true;
        btnShoot.disabled = roundOver();
        btnShoot.textContent = reduced ? 'Have a go' : 'Shoot for me';
        paintHud();
    }
    function modeIntro() {
        if (mode === 'free') return reduced ? 'Free Play. Hit Have a go as often as ya like. Nothing gets sent.'
                                            : 'Free Play. Shoot as often as ya like. Nothing gets sent.';
        if (mode === 'challenge') return reduced ? 'Challenge: 10 goes. Hit Have a go. Nothing gets sent.'
                                                 : 'Challenge: 10 shots, score as many points as ya can. Nothing gets sent.';
        if (mode === 'moving') return reduced ? 'Moving Hoop. It shifts after every go under reduced motion. Hit Have a go.'
                                              : 'Moving Hoop. Time your shot. Nothing gets sent.';
        return reduced ? 'Type your reminder below, then hit OK.' : 'Type your reminder below, then hit OK to load the ball.';
    }
    function startRound() {
        cancelTimers();
        round.restart(); attemptNo = 0;
        court.reset();
        paintGameControls();
        setStatus(modeIntro());
    }
    /** switch game mode: cancel pending callbacks and the shot in flight, release the pointer, keep typed words */
    function setMode(next) {
        if (!MODES.some(m => m.id === next)) next = DEFAULT_MODE;
        if (free) { if (modeSel) modeSel.value = 'reminder'; return false; }   // the ban owns the court
        if (next === mode) return false;
        cancelTimers();
        if (armed) unarm(true);                                         // the armed reminder goes back to the box for editing
        mode = next; attemptNo = 0;
        if (modeSel && modeSel.value !== mode) modeSel.value = mode;
        if (mode === 'challenge') round.restart();
        court.setMovingHoop(mode === 'moving');                         // also cancels any shot and resets the ball
        paintGameControls();
        if (on) setStatus(modeIntro());
        syncControls();
        revealBall();
        return true;
    }
    /** back to Reminder without ceremony (toggle off, ban) */
    function quietReminder() {
        if (mode === 'reminder') return;
        mode = 'reminder'; attemptNo = 0;
        if (modeSel) modeSel.value = 'reminder';
        court.setMovingHoop(false);
        paintGameControls();
    }

    /* ---------- the option pill, remembered like mate_voice_mode ---------- */
    try { on = localStorage.getItem(HOOP_KEY) === 'on'; } catch (e) {}

    function renderMode() {
        body.classList.toggle('hoop-on', on);
        if (toggleBtn) { toggleBtn.setAttribute('aria-pressed', on ? 'true' : 'false'); toggleBtn.textContent = on ? 'Basketball: on' : 'Basketball'; }
        if (!banned()) userInput.placeholder = on ? 'Your reminder, then OK to load the ball…' : origPlaceholder;
        sendBtn.setAttribute('aria-label', on ? 'OK: put this reminder on the ball' : 'Send');
        sendBtn.title = on ? 'OK: put this reminder on the ball' : '';
    }
    function toggle() {
        if (free) { setStatus("Yer in the bin, mate. Court stays open till the clock runs out."); return; }
        if (on && armed) unarm(true);                                   // never swallow something already typed
        cancelTimers();
        if (on) quietReminder();                                        // a fresh visit to the court starts in Reminder
        on = !on;
        try { localStorage.setItem(HOOP_KEY, on ? 'on' : 'off'); } catch (e) {}
        renderMode();
        if (on) openCourt();
        else { closeCourt(); hideSay(); host.appendMessage("Back to plain old chat, mate.", 'bot', null, false); }
    }
    /* OK / Enter: load the ball instead of sending. Banned or off: the page's own flow (Roo talks back). */
    function handleSend() {
        if (!on || banned()) return host.send();
        if (fullscreen) { setStatus(FULLSCREEN_LINE); return; }         // Phase 12: no reminder from fullscreen
        if (gameMode()) {                                               // only Reminder puts words on the ball; keep them
            setStatus(modeName(mode) + " doesn't send anything. Switch Mode to Reminder to put this on the ball.");
            return;
        }
        if (armed) { setStatus('One ball at a time, mate. Shoot it, or hit Edit text.'); return; }
        const t = userInput.value.trim();
        if (!t) return;
        host.unlockSound();
        arm(t);
    }

    /* ---------- court open / close / arm / unarm ---------- */
    function readReduced() {
        try { reduced = !!host.reducedMotion(); } catch (e) { reduced = false; }
        body.classList.toggle('hoop-reduced', reduced);
    }
    function openCourt() {
        readReduced();
        applyPrefs();                                                   // the store may have become ready since start
        if (!stopMotionWatch && host.watchMotion) stopMotionWatch = host.watchMotion(onMotionChange);
        try { court.mount(); court.reset(); hoopAudio.attach(court); }
        catch (e) { fallBackToClassic('start-failed'); }               // 3D could not come back up: Classic, words kept
        paintGameControls();
        setStatus(modeIntro());
        syncControls();
        revealBall();
    }
    /** short phones: the court box scrolls; keep the ball (and the room to pull it back) in view */
    function revealBall() {
        try {
            if (!court.mounted || courtEl.scrollHeight <= courtEl.clientHeight + 1) return;
            // Phase 08: keep the top of the stage (board and rim) AND the ball with room to pull in view when both fit
            const c = courtEl.getBoundingClientRect(), st = host.stage.getBoundingClientRect(), a = court.anchor();
            const ballY = st.top + a.y, top = st.top + 4, bottom = ballY + 28;
            if (bottom - top <= c.height) {
                if (bottom > c.bottom) courtEl.scrollTop += bottom - c.bottom;
                else if (top < c.top) courtEl.scrollTop -= c.top - top;
            } else if (bottom > c.bottom) courtEl.scrollTop += bottom - c.bottom;
        } catch (e) {}
    }
    /* Phase 08: rotation / window resize keeps the court framed (the courts re-lay themselves out) */
    let revealTimer = 0;
    window.addEventListener('resize', () => { if (!on) return; clearTimeout(revealTimer); revealTimer = setTimeout(() => { if (on && court.mounted) revealBall(); }, 120); });
    function closeCourt() {
        cancelTimers(); hoopAudio.detach(); court.dispose();
        if (stopMotionWatch) { stopMotionWatch(); stopMotionWatch = null; }
    }
    /* Live reduced motion (OS setting or Settings › Motion, i.e. the app's effective preference). Turning it on
       stops any drag or flight, keeps the arm (same armId and text) and offers "Confirm and save"; nothing is
       sent automatically, and a pending celebration is cancelled so its timer can never submit afterwards. */
    function onMotionChange() {
        if (!on || !court.mounted) return;
        const was = reduced;
        readReduced();
        if (reduced === was) return;
        cancelTimers();
        court.reset();                                                  // ball to the net (reduced + armed) or the spot
        if (free) {
            btnShoot.disabled = false;
            btnShoot.textContent = reduced ? 'Have a go' : 'Shoot for me';
            setStatus(reduced ? 'Reduced motion is on. Hit Have a go as often as ya like — nothing gets sent.'
                              : 'Motion is back. Free throws till the clock runs out — nothing gets sent.');
        } else if (armed) paintArmControls(false);
        else { paintGameControls(); setStatus(modeIntro()); }
        syncControls();
    }
    function paintArmControls(focus) {
        btnSkip.disabled = false; btnEdit.disabled = false; btnShoot.disabled = reduced;
        if (reduced) {
            btnSkip.textContent = 'Confirm and save'; btnSkip.setAttribute('aria-label', 'Confirm and save'); btnSkip.classList.add('primary');
            setStatus('Reduced motion is on, so there is nothing to throw. Confirm to save it.');
            if (focus) btnSkip.focus();
        } else {
            btnSkip.textContent = 'Just save it'; btnSkip.setAttribute('aria-label', 'Save without shooting'); btnSkip.classList.remove('primary');
            setStatus('Drag the ball back and let go. Space shoots for you.');
            if (focus) host.stage.focus({ preventScroll: true });
        }
    }
    function arm(t) {
        readReduced();                                                  // a Settings › Motion change applies to the next ball
        cancelTimers();
        armed = true; armId = ++nextArmId; text = t; body.classList.add('hoop-armed');
        userInput.value = ''; host.updateSendBtn();                     // the text is on the ball now
        court.reset(); court.pop();
        paintArmControls(true);
        revealBall();
        sfx('tap');
    }
    /* take the ball away. giveBack = put the words back in the input (cancel), false = they were saved */
    function unarm(giveBack) {
        cancelTimers();                                                 // a stale celebration can never send
        if (giveBack && text) { userInput.value = text; host.updateSendBtn(); }
        armed = false; text = ''; body.classList.remove('hoop-armed');
        btnShoot.disabled = btnSkip.disabled = btnEdit.disabled = true;
        court.reset();
        setStatus(giveBack ? 'Righto, your words are back in the box.' : 'Type your next reminder below, then hit OK.');
    }
    /* Phase 09: offline, nothing can reach the server. Say so and KEEP the reminder armed (no claim, no send),
       so the player can save it again once back online instead of believing it was set. */
    const OFFLINE_LINE = "You're offline, so nothing was saved. Your reminder's still on the ball: try again once you're back online.";
    const offline = () => { try { return !!(host.isOffline && host.isOffline()); } catch (e) { return false; } };
    function submitArm(id) {
        if (offline()) {
            setStatus(OFFLINE_LINE);
            if (court.state === 'scored') court.reset();
            return 'offline';
        }
        return submitter.submit(id);
    }
    /** "Just save it" / "Confirm and save" / the celebration callback: one submission per armId */
    function saveCurrent() { return armed ? submitArm(armId) : 'invalid'; }

    /* ---------- results ---------- */
    function scheduleRack(p, still) {
        const rel = p.releaseId;
        if (freeReset) clearTimeout(freeReset.timer);
        freeReset = { timer: setTimeout(() => {
            freeReset = null;
            if (!still() || court.releaseId !== rel || court.state !== 'scored') return;
            court.reset(); court.pop();
            if (!roundOver()) setStatus("Rack's loaded. Go again, mate.");
        }, TIMING.freeResetMs) };
    }
    /** Free Play / Challenge / Moving Hoop: the ONE result of a release, consumed once. Never reaches the submitter. */
    function gameResult(p) {
        const m = mode;
        if (m === 'challenge') {
            round.record(p);
            if (round.done && challengeLogged !== round.round) {        // a completed round, logged once
                challengeLogged = round.round;
                newBest = recorder.challengeFinished(round.score).best && round.score > 0;
            }
            paintGameControls();
        }
        if (p.made) {
            showSay(p.perfectSwish ? host.pickLine('hoopPerfect', PERFECT_LINES) : host.pickLine('hoopGameScore', GAME_SCORE_LINES));
            const plus = p.points ? ' +' + p.points : '';
            setStatus((p.perfectSwish ? 'Perfect Swish!' : p.kind === 'bank' ? 'Off the glass!' : 'In it goes!') + (m === 'challenge' ? plus : ' Nothing sent.'));
            scheduleRack(p, () => gameMode() && mode === m);
        } else {
            showSay(host.pickLine('hoopMiss', MISS_LINES));
            if (m !== 'challenge' || !round.done) setStatus(p.reason === 'timeout' ? 'Took too long. That one counts as a miss.' : 'Missed. Have another crack.');
        }
        if (m === 'challenge' && round.done) {
            const best = newBest ? ' New personal best!' : '';
            setStatus('Round over: ' + pts(round.score) + ', ' + round.makes + ' of ' + round.shots + ' made.' + best + ' Hit Play again.');
        }
    }
    /** one result sound, streak commentary and the stats view, once per completed result */
    let newBest = false;
    function afterResult(p, st) {
        const counted = st && st.status === 'counted';
        const milestone = counted && st.milestone && rooPref('mascot.celebrations');
        if (milestone) showSay(host.pickLine('hoopStreak', STREAK_LINES).replace('{n}', st.milestone));
        else if (newBest && rooPref('mascot.celebrations')) showSay(host.pickLine('hoopBest', BEST_LINES));
        // Phase 11: the make's net sound is the ball's own (audio/hoopAudio.js, from the real contact); only the
        // achievement chime (streak milestone / new best) is a separate UI effect
        if (milestone || newBest) sfx('achievement');
        newBest = false;
        renderStats();
    }
    function scored(p) {
        if (free) {                                                     // FREE PLAY: swish + confetti + a line, and that is all
            showSay(host.pickLine('hoopFreeScore', FREE_SCORE_LINES));
            setStatus(p.perfectSwish ? 'Perfect Swish! Nothing sent, nothing saved.'
                : pick(['Swish! Nothing sent, nothing saved.', 'In it goes. Still in the bin, mate.', 'Clean. Clock keeps tickin\' though.']));
            scheduleRack(p, () => free);
            return;
        }
        if (gameMode()) return gameResult(p);
        if (!armed) return;
        if (fullscreen) {                                               // Phase 12: a make in fullscreen sends nothing
            setStatus((p.perfectSwish ? 'Perfect Swish! ' : 'Swish! ') + 'Nothing sent from fullscreen. Exit it to save your reminder.');
            scheduleRack(p, () => armed && on);
            return;
        }
        setStatus(p.perfectSwish ? 'Perfect Swish! Locking it in…'
            : pick(['Nothing but net! Locking it in…', 'Swish! Saving that one…', 'Buckets! Setting it now…']));
        const id = armId;
        if (celebration) clearTimeout(celebration.timer);
        celebration = { armId: id, timer: setTimeout(() => {
            celebration = null;
            // re-check everything NOW: the arm may have been edited/saved, the mode switched, or a ban arrived
            if (!armed || armId !== id || !on || free || banned() || fullscreen) return;
            submitArm(id);
        }, TIMING.celebrationMs) };
    }
    function missed(p) {
        if (gameMode()) return gameResult(p);
        showSay(free ? host.pickLine('hoopFreeMiss', FREE_MISS_LINES) : host.pickLine('hoopMiss', MISS_LINES));
    }
    /** reduced motion, game modes: one deterministic attempt through the real lifecycle (no animation) */
    function gameHaveAGo() {
        if (!gameMode() || !reduced || roundOver() || court.state !== 'aim') return 0;
        const f = REDUCED_SPEED_TABLE[attemptNo % REDUCED_SPEED_TABLE.length];
        attemptNo++;
        return court.instantShot(f);
    }
    function autoThrow() {
        if (free && reduced) return freeHaveAGo();                      // nothing to watch: one button, one result
        if (gameMode() && reduced) return gameHaveAGo();
        if ((!armed && !free && !gameMode()) || reduced || court.state !== 'aim') return;
        if (court.autoThrow() && court.state === 'return') setStatus('Righto, give it here…');
    }

    /* ---------- what Roo says, while the chat log is behind the court ---------- */
    function showSay(txt, alarm) {
        if (!on || !txt) return;
        if (sayEl.classList.contains('alarm') && !alarm) return;         // a fired alarm stays put until the next real message
        sayEl.textContent = txt; sayEl.classList.toggle('alarm', !!alarm); sayEl.classList.add('show');
        try { if (alarm) sayEl.scrollTop = 0; } catch (e) {}
        clearTimeout(sayTimer);
        if (!alarm) sayTimer = setTimeout(hideSay, 9000);
    }
    function hideSay() { sayEl.classList.remove('show'); }
    new MutationObserver(muts => {                                      // created once for the page's lifetime
        if (!on) return;
        muts.forEach(m => m.addedNodes.forEach(n => {
            if (n.nodeType !== 1) return;
            if (n.classList.contains('remind-alert')) {
                const task = n.querySelector('.alarm-task');
                if (task) showSay('Alarm: ' + task.innerText.trim(), true);
                return;
            }
            if (!n.classList.contains('bot')) return;
            const msg = n.querySelector('.msg');
            const t = msg && msg.innerText.trim();
            if (t) showSay(t);
        }));
    }).observe(chatBox, { childList: true });

    /* ---------- buttons and keys (page-lifetime elements, registered once) ---------- */
    btnShoot.addEventListener('click', autoThrow);
    btnSkip.addEventListener('click', () => { if (armed) saveCurrent(); });
    btnEdit.addEventListener('click', () => { if (armed) { unarm(true); userInput.focus(); } });
    courtEl.addEventListener('keydown', e => {
        if (e.key === 'Escape' && armed) { e.preventDefault(); e.stopPropagation(); unarm(true); userInput.focus(); }
    });
    userInput.addEventListener('keydown', e => { if (on && e.key === 'Escape' && armed) { e.preventDefault(); unarm(true); } });

    /* ---------- FREE PLAY while banned ----------
       The ban forces the court on. The ball carries NO prompt label, shots are unlimited, and the Reminder Mode
       adapter refuses (allowed() is false while free or banned). `mate_hoop_mode` is NOT written during the ban;
       the user's own choice is parked in sessionStorage `fr_hoop_prev`. */
    function freeHaveAGo() {
        if (!free) return;
        if (Math.random() < 0.5) {                                      // reduced motion + ban only (documented V13)
            court.celebrate(); sfx('swish');
            showSay(host.pickLine('hoopFreeScore', FREE_SCORE_LINES));
            setStatus('Swish. Nothing sent, nothing saved.');
        } else {
            showSay(host.pickLine('hoopFreeMiss', FREE_MISS_LINES));
            setStatus('Off the rim. Have another go.');
        }
    }
    function enterFree() {
        if (free) return;
        if (armed) unarm(true);                                         // never swallow something already typed
        cancelTimers();
        quietReminder();                                                // the ban overrides the picked game mode
        try { sessionStorage.setItem(HOOP_PREV_KEY, on ? 'on' : 'off'); } catch (e) {}
        free = true;
        body.classList.remove('hoop-game'); paintHud(); syncControls();
        body.classList.add('hoop-free');
        if (!on) { on = true; renderMode(); }                           // forced for the ban, deliberately NOT saved
        btnSkip.disabled = true; btnEdit.disabled = true;
        openCourt();
        btnShoot.disabled = false;
        btnShoot.textContent = reduced ? 'Have a go' : 'Shoot for me';
        setStatus(reduced
            ? 'Yer in the bin, mate. Hit Have a go as often as ya like — nothing gets sent.'
            : 'Yer in the bin, mate. Free throws till the clock runs out — nothing gets sent.');
        showSay("Nothin' else to do, so have a shot. Unlimited goes, mate.");
    }
    function leaveFree() {
        if (!free) return;
        free = false;
        cancelTimers();
        body.classList.remove('hoop-free');
        btnShoot.textContent = 'Shoot for me';
        /* Decision (PROJECT_PLAN, V14): the court STAYS on after the ban and is the real sending mechanism again */
        if (!on) on = true;
        try { localStorage.setItem(HOOP_KEY, 'on'); } catch (e) {}
        renderMode();
        btnShoot.disabled = true; btnSkip.disabled = true; btnEdit.disabled = true;
        quietReminder();
        openCourt();                                                    // resets the ball: free-play state never leaks
        setStatus(reduced ? 'Yer out. Type your reminder below, then hit OK.'
                          : 'Yer out. Type your reminder below, then hit OK to load the ball.');
        showSay("Righto, yer out. Court's live — sink one and it sends.");
    }
    document.addEventListener('fr-ban', e => { if (e.detail && e.detail.active) enterFree(); else leaveFree(); });

    /* ---------- start ---------- */
    renderMode();
    if (banned()) enterFree();                                          // already painted from cache before this ran
    else if (on) requestAnimationFrame(() => { if (on && !court.mounted) openCourt(); });

    /* ---------- test hook (same shape as the old court, pixels; plus V2 fields) ---------- */
    window.__hoop = {
        get state() { return court.state; }, get armed() { return armed; }, get on() { return on; },
        get looping() { return court.looping; }, get free() { return free; },
        get armId() { return armId; }, get mounted() { return court.mounted; }, get listeners() { return court.listeners; },
        get submissions() { return submitter.sent; }, get celebrationPending() { return !!celebration; },
        get releaseId() { return court.releaseId; }, get reduced() { return reduced; },
        get motionWatching() { return !!stopMotionWatch; }, get frames() { return court.frames; }, get shots() { return court.lifecycle.releaseId; },
        get ball() { return court.ball; }, auto: () => court.auto(), anchor: () => court.anchor(), layout: () => court.testLayout(),
        trial: (x, y) => court.trial(x, y), perfectPull: () => court.perfectPull(),
        setPosition: id => { id = spotIdFor(id); if (posSel) posSel.value = id; court.setPosition(id); syncControls(); },
        setDifficulty: id => { if (levelSel) levelSel.value = id; court.setDifficulty(id); syncControls(); },
        misses: () => MISS_LINES.length, freeMisses: () => FREE_MISS_LINES.length, freeScores: () => FREE_SCORE_LINES.length,
        haveAGo: freeHaveAGo, get previewStats() { return court.preview.stats; },
        get mode() { return mode; }, get round() { return round.summary(); }, get roundLog() { return round.log; },
        get attemptNo() { return attemptNo; }, get lastResult() { return lastResult; },
        get stats() { ensureStats(); return recorder.view(statsSpotIds()); }, get statsRaw() { return recorder.snapshot(); },
        get lastCount() { return lastCount; }, get sfxLog() { return sfxLog.slice(); }, get statsPersistent() { return statsPersist.persistent; }, get statsWriteFailed() { return statsPersist.writeFailed; }, get banner() { return court.banner; },
        hoopInfo: () => court.hoopInfo(), movingSolutions: () => court.movingSolutions(), shootVelocity: v => court.shootVelocity(v),
        get renderer() { return renderer; }, get loading3d() { return loading3d; }, get lastFallback() { return lastFallback; },
        get canvas() { return court.canvas || host.canvas; }, get spots() { return spotList().map(p => p.id); }, get spot() { return currentSpot(); },
        setRenderer, get court3d() { return renderer === '3d' ? court : null; },
        /* Phase 13: aim correction state (effective on the court, the saved choice) and the live aim readout of a pull */
        get aim() { return { on: court.aimCorrection, saved: prefs.aim === true, now: court.aimNow ? court.aimNow() : null,
                             bar: !!(court.aimBar && court.aimBar.visible), text: court.aimBar ? court.aimBar.el.textContent : '' }; },
        get lastReleaseMeta() { return lastReleaseMeta; },
        get classicMounted() { return classicCourt.mounted; },
        setTheme, setQuality, get prefs() { return { ...prefs }; }, get prefsLoaded() { return prefsLoaded; }, get prefsWriteFailed() { return prefsWriteFailed; },
        get classicTheme() { return classicCourt.theme; },
        get fullscreen() { return fullscreen; },
        gameHaveAGo, audio: hoopAudio,
        /* Phase 18 */
        setPowerMeter: setPowerMeterPref, setPranks: setPranksPref,
        get powerMeter() { return { saved: prefs.meter !== false, court: court.powerMeterShown !== false, classic: classicCourt.powerMeterShown !== false }; },
        forcePrank: () => { prankDice.forceNext(); return prankEligible(); },
        get prankDice() { return prankDice.state; }, get prankEligible() { return prankEligible(); }, get prankLog() { return prankLog.slice(); },
        cancelShot: () => (court.cancelShot ? court.cancelShot('api') : false)
    };
    return { handleSend, toggle, get on() { return on; } };
}
