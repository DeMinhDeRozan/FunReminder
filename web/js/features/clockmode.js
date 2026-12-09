/* Clock mode: the whole screen becomes a clock, on nothing but black.
 *
 * It takes the entire screen - no chat, no Today column, no rail, no pills, no kangaroo,
 * no sections of any kind - and the background (scene, GIF or video) is NOT shown: the
 * point is a clock you can read across a dark room, and #000 is the only backdrop that
 * doesn't glow at 3am. The browser's own Fullscreen API is requested on the way in so the
 * address bar and the OS chrome go too; where that is refused (iOS Safari will not take a
 * <div> fullscreen) the overlay alone is the fallback and looks the same, minus the chrome.
 *
 * Leaving - Esc, the Exit button, or the browser dropping out of fullscreen - puts the
 * scene and the layout back exactly as they were: nothing is torn down on the way in, the
 * body class alone does the hiding.
 *
 * Each digit is a column of numbers that slides so the current one sits in the
 * middle; its neighbours stay faintly visible above and below. It follows the
 * clock settings (12/24h, seconds, timezone) and shows what's next so a phone
 * propped up on the desk is still useful.
 *
 * The big digital readout can be switched off (preference 'clock.modeDigits',
 * the button in the corner, or Settings > Clock). With it off the chosen clock
 * type - dial, nixie, words, sundial, whichever - has the screen to itself,
 * with only the date and the next line underneath it.
 */
import { store } from '../storage/localDataManager.js';
import { h, iconEl } from '../core/ui.js';
import { icon } from '../core/icons.js';
import { fmtWhen, dayKey, DAY } from '../core/time.js';
import { reducedMotion } from './scenes.js';
import { countdownParts } from './countdowns.js';

let overlay = null, timer = null, wakeLock = null, onKey = null, onVis = null, onPref = null;
let onFull = null, wasFull = false;

/* ---- native fullscreen, with every vendor spelling and every refusal swallowed ---- */
const fullEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
function enterFull(el) {
    const fn = el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen;
    if (!fn) return Promise.resolve(false);              // iOS Safari: no fullscreen for a <div>
    try {
        const r = fn.call(el, { navigationUI: 'hide' });
        return (r && r.then) ? r.then(() => true, () => false) : Promise.resolve(true);
    } catch (e) { return Promise.resolve(false); }
}
function leaveFull() {
    if (!fullEl()) return;
    const fn = document.exitFullscreen || document.webkitExitFullscreen;
    try { const r = fn && fn.call(document); if (r && r.catch) r.catch(() => {}); } catch (e) {}
}

export const digitsOn = () => store.getPreference('clock.modeDigits') !== false;
export function setDigits(on) { store.setPreference('clock.modeDigits', !!on); }

const clock = () => (window.FR && FR.clock) || null;
const now = () => { const c = clock(); return c ? c.zoned(new Date()) : new Date(); };

/* One digit = a column of numbers that slides so the current one sits in the middle.
 * Like an odometer, the column carries one extra "0" after its last digit: 9 -> 0 rolls FORWARD
 * onto that spare 0 and then snaps (no transition) to the real 0 at the top, which looks the same.
 * Before 2026-12-10 it slid back up through every digit, with the springy overshoot carrying it
 * past 0, so every 10 s the seconds jumped out of line (and the minutes every 10 min). */
function column(range) {
    const stack = h('div', { class: 'fr-cm-stack' },
        ...Array.from({ length: range + 2 }, (_, n) => h('span', { class: 'fr-cm-d' }, String(n % (range + 1)))));
    const col = h('div', { class: 'fr-cm-col' }, stack);
    let cur = null, snapTimer = null;
    const light = pos => [...stack.children].forEach((el, i) => {
        const d = Math.abs(i - pos);
        el.className = 'fr-cm-d' + (d === 0 ? ' on' : d === 1 ? ' near' : d === 2 ? ' far' : ' dim');
    });
    const jump = pos => {                                  // move with no animation
        stack.classList.add('snap');                       // no slide, and no opacity cross-fade either
        stack.style.transform = `translateY(${-pos}em)`;
        light(pos);
        void stack.offsetHeight;                           // commit before the transitions come back
        stack.classList.remove('snap');
    };
    col._set = v => {
        if (v === cur) return;
        clearTimeout(snapTimer);
        const wrap = cur === range && v === 0;
        cur = v;
        if (wrap && !col.closest('.still')) {
            stack.style.transform = `translateY(${-(range + 1)}em)`;   // roll on to the spare 0...
            light(range + 1);
            snapTimer = setTimeout(() => jump(0), 450);                 // ...then swap to the real one
            return;
        }
        stack.style.transform = `translateY(${-v}em)`;
        light(v);
    };
    col._jump = v => { clearTimeout(snapTimer); cur = v; jump(v); };
    col._cur = () => cur;
    return col;
}

async function requestWakeLock() {
    try {
        if ('wakeLock' in navigator && !wakeLock) {
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => { wakeLock = null; });
        }
    } catch (e) { /* battery saver, or not allowed: the clock still works */ }
}

/* the one thing worth knowing while the clock is up */
async function nextLine() {
    if (!store.ready) return '';
    const t = Date.now();
    const [tasks, events] = await Promise.all([store.getTasks(), store.getCountdowns()]);
    const next = tasks.filter(x => x.status === 'open' && x.due).sort((a, b) => a.due - b.due)
        .find(x => x.due > t - DAY);
    if (next) {
        const hour12 = !!(clock() && clock().hour12());
        return (next.due < t ? 'Overdue: ' : 'Next: ') + next.title + ' · ' + fmtWhen(next.due, hour12);
    }
    const ev = events.filter(e => e.at > t).sort((a, b) => a.at - b.at)[0];
    if (ev) {
        const p = countdownParts(ev.at, t, ev.allDay);
        return ev.title + ' · ' + (p.today ? 'today' : p.big + (p.unit ? ' ' + p.unit : '') + ' to go');
    }
    return '';
}

export function openClockMode() {
    if (overlay) return;
    if (window.FR) {
        if (FR.closeHideMode) FR.closeHideMode();
        if (FR.closeFocusMode) FR.closeFocusMode();
        if (FR.closePanel) FR.closePanel();
    }

    const cols = {
        h1: column(2), h2: column(9),
        m1: column(5), m2: column(9),
        s1: column(5), s2: column(9)
    };
    const sep = () => h('span', { class: 'fr-cm-sep' }, ':');
    const secWrap = h('div', { class: 'fr-cm-group fr-cm-secs' }, sep(), cols.s1, cols.s2);
    const ampm = h('span', { class: 'fr-cm-ampm' });
    const time = h('div', { class: 'fr-cm-time', 'aria-hidden': 'true' },
        h('div', { class: 'fr-cm-group' }, cols.h1, cols.h2),
        h('div', { class: 'fr-cm-group' }, sep(), cols.m1, cols.m2),
        secWrap, ampm);
    const date = h('div', { class: 'fr-cm-date' });
    const next = h('div', { class: 'fr-cm-next' });
    const live = h('div', { class: 'fr-sr-only', role: 'timer', 'aria-live': 'polite' });

    const digitsBtn = h('button', { class: 'fr-icon-btn', type: 'button', onclick: () => setDigits(!digitsOn()) });

    /* fullscreen is asked for automatically below; this is the retry for when it was
     * refused, so it only ever goes IN - coming out is what closes the whole mode. */
    const fsBtn = h('button', { class: 'fr-icon-btn', type: 'button', 'aria-label': 'Full screen', title: 'Full screen',
        html: icon('expand'), onclick: () => enterFull(overlay) });

    overlay = h('div', { class: 'fr-cm', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Clock' },
        h('div', { class: 'fr-cm-top' },
            digitsBtn, fsBtn,
            h('button', { class: 'fr-btn', type: 'button', onclick: closeClockMode }, iconEl('close'), 'Exit')),
        time, live, date, next);

    /* digits on: the sliding columns own the screen and the clock face stays out
     * of the way. Digits off: the opposite, so the chosen face is unobstructed. */
    const applyDigits = () => {
        const on = digitsOn();
        time.hidden = !on;
        overlay.classList.toggle('bare', !on);
        document.body.classList.toggle('fr-cm-bare', !on);
        digitsBtn.innerHTML = icon(on ? 'face-digital' : 'face-digital-off');
        const label = on ? 'Hide the digital readout' : 'Show the digital readout';
        digitsBtn.title = label;
        digitsBtn.setAttribute('aria-label', label);
        digitsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };

    let lastMin = -1, lastNext = 0;
    const paint = async () => {
        const d = now();
        const c = clock();
        const hour12 = !!(c && c.hour12());
        const hh = hour12 ? (d.getHours() % 12 || 12) : d.getHours();
        const str = String(hh).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + String(d.getSeconds()).padStart(2, '0');
        cols.h1._set(+str[0]); cols.h2._set(+str[1]);
        cols.m1._set(+str[2]); cols.m2._set(+str[3]);
        cols.s1._set(+str[4]); cols.s2._set(+str[5]);
        // 12-hour time reads "9:05", not "09:05"
        cols.h1.classList.toggle('blank', hour12 && str[0] === '0');
        ampm.textContent = hour12 ? (d.getHours() < 12 ? 'AM' : 'PM') : '';
        if (d.getMinutes() !== lastMin) {
            lastMin = d.getMinutes();
            date.textContent = c ? c.date(d) : d.toDateString();
            live.textContent = (c ? c.hm(d) : '') + ' ' + ampm.textContent;
            if (Date.now() - lastNext > 30000) { lastNext = Date.now(); nextLine().then(t => { next.textContent = t; next.hidden = !t; }); }
        }
    };
    overlay.classList.toggle('still', reducedMotion());
    secWrap.hidden = !store.getPreference('clock.seconds');
    applyDigits();
    document.body.appendChild(overlay);
    document.body.classList.add('fr-cm-on');
    paint();
    Object.values(cols).forEach(c => c._jump(c._cur()));   // open on the right digits, no spin-up
    requestAnimationFrame(() => overlay.classList.add('in'));
    timer = setInterval(paint, 250);

    onKey = e => { if (e.key === 'Escape' && !document.fullscreenElement) closeClockMode(); };
    document.addEventListener('keydown', onKey);
    onVis = () => { if (!document.hidden) { requestWakeLock(); paint(); } };
    document.addEventListener('visibilitychange', onVis);
    onPref = e => {
        if (e.detail.key === 'clock.modeDigits' || e.detail.key === '*') applyDigits();
        if (e.detail.key === 'clock.seconds' || e.detail.key === '*') secWrap.hidden = !store.getPreference('clock.seconds');
    };
    store.addEventListener('pref', onPref);

    /* the browser leaving fullscreen - Esc, F11, the OS, the swipe - leaves the mode too */
    const o = overlay;
    onFull = () => {
        const inFull = fullEl() === o;
        fsBtn.hidden = inFull;
        if (wasFull && !inFull) closeClockMode();
        wasFull = inFull;
    };
    document.addEventListener('fullscreenchange', onFull);
    document.addEventListener('webkitfullscreenchange', onFull);
    enterFull(overlay).then(ok => { if (overlay) { wasFull = ok && fullEl() === overlay; fsBtn.hidden = wasFull; } });

    requestWakeLock();
    // the background has nothing to show while this is up, so it can stop decoding frames
    try { document.dispatchEvent(new CustomEvent('fr-clockmode', { detail: { open: true } })); } catch (e) {}
    if (!matchMedia('(pointer: coarse)').matches) overlay.querySelector('.fr-btn').focus({ preventScroll: true });
}

export function closeClockMode() {
    if (!overlay) return;
    const o = overlay; overlay = null;
    clearInterval(timer); timer = null;
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVis);
    if (onPref) { store.removeEventListener('pref', onPref); onPref = null; }
    if (onFull) {
        document.removeEventListener('fullscreenchange', onFull);
        document.removeEventListener('webkitfullscreenchange', onFull);
        onFull = null;
    }
    wasFull = false;
    leaveFull();
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
    // the scene comes back: let it start moving again
    try { document.dispatchEvent(new CustomEvent('fr-clockmode', { detail: { open: false } })); } catch (e) {}
    document.body.classList.remove('fr-cm-on', 'fr-cm-bare');
    o.classList.remove('in');
    setTimeout(() => o.remove(), 300);
}

export function clockModeOpen() { return !!overlay; }
