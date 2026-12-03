/* Hide mode: the background, with or without the clock.
 *
 * Two variants, one <body> class apart:
 *   'all'    body.fr-hide-on                  everything on top of the background goes - the
 *                                             chat column (header clock and ban banner with
 *                                             it), whichever of the nine clock faces is on,
 *                                             the Today column, the rail, both dock pills,
 *                                             the edge button, the profile avatar and the
 *                                             kangaroo stage. Only the background is left.
 *   'clock'  body.fr-hide-on.fr-hide-clock    the same, except the clock face stays and takes
 *                                             the screen at full strength - whichever face is
 *                                             picked in Settings > Clock type, all nine of
 *                                             them, including the two that live in .clock-svg.
 *
 * The CSS block in app.css does the hiding; this file owns the overlay, its two controls and
 * the listeners. The variant can be switched without leaving the mode (the Clock button), and
 * which one the rail's Hide button opens is remembered in `ui.hideClock` so the next tap
 * repeats the last choice. Everything else is session-only state in this module, so a reload
 * still comes back to the normal app.
 *
 * What it must not break:
 *   - the chat's own GET /check polling keeps running (nothing here touches it), so an
 *     alarm set earlier still fires while the background is up;
 *   - a fired alarm and a ban are both surfaced (a toast, and the exit control comes back),
 *     so the user is never left staring at a pretty picture while something happens;
 *   - nothing in this file posts anything: there is no fetch in it at all.
 *
 * Decoupling: it listens for the ban block's `fr-ban` event and watches the chat log for
 * a fired alarm with a MutationObserver, exactly as the basketball court does. It reaches
 * into no other module's variables, and it announces itself with a `fr-hide` CustomEvent
 * (detail: { open, mode }) so anything else that cares can follow along.
 */
import { store } from '../storage/localDataManager.js';
import { h, iconEl, toast } from '../core/ui.js';
import { reducedMotion } from './scenes.js';

const IDLE = 3200;          // ms of no input before the controls fade out
const TAP = 10;             // px: a pointer that moved less than this was a tap, not a drag

let overlay = null, ctl = null, clockBtn = null, idle = null, watcher = null;
let onKey = null, onMove = null, onDown = null, onUp = null, onBan = null;
let lastFocus = null, downAt = null, alarmToast = null;
let mode = null;            // 'all' | 'clock' while open, null while closed

export function hideModeOpen() { return !!overlay; }
/* 'all' | 'clock' while the mode is up, null when it is not (handy in tests and the console) */
export function hideMode() { return mode; }

/* the rail calls action(id), so anything that is not one of the two names means
   "whichever the user chose last" */
function normalize(m) { return (m === 'all' || m === 'clock') ? m : null; }
function remembered() { return store.getPreference('ui.hideClock') ? 'clock' : 'all'; }

function emit(open) {
    try { document.dispatchEvent(new CustomEvent('fr-hide', { detail: { open, mode } })); } catch (e) {}
}

/* any input brings the controls back and restarts their countdown */
function bump() {
    if (!ctl) return;
    ctl.classList.remove('idle');
    clearTimeout(idle);
    idle = setTimeout(() => { if (ctl) ctl.classList.add('idle'); }, IDLE);
}

/* an alarm fired while the background was up: say so, and bring the controls back */
function surface(msg) {
    bump();
    if (alarmToast) { try { alarmToast(); } catch (e) {} }
    alarmToast = toast(msg, { tone: 'warn', iconName: 'bell', timeout: 14000 });
}

function watchChat() {
    const box = document.getElementById('chatBox');
    if (!box || !window.MutationObserver) return null;
    const mo = new MutationObserver(muts => muts.forEach(m => m.addedNodes.forEach(n => {
        if (n.nodeType !== 1 || !n.classList.contains('remind-alert')) return;
        const task = n.querySelector('.alarm-task');
        // textContent, not innerText: the chat column is visibility:hidden while this mode is
        // up, and innerText only reports text that is actually being rendered (it returns '')
        surface('Alarm: ' + ((task && task.textContent.trim()) || 'your reminder just went off.'));
    })));
    mo.observe(box, { childList: true });
    return mo;
}

/* put a variant on screen. `remember` is false for the very first apply inside
   openHideMode when the mode came from the preference anyway. */
export function setHideMode(next, { remember = true } = {}) {
    const m = normalize(next);
    if (!m || !overlay) return;
    mode = m;
    document.body.classList.toggle('fr-hide-clock', m === 'clock');
    if (clockBtn) {
        const keeping = m === 'clock';
        clockBtn.setAttribute('aria-pressed', keeping ? 'true' : 'false');
        clockBtn.title = keeping ? 'Hide the clock as well' : 'Keep the clock on screen';
        clockBtn.setAttribute('aria-label', clockBtn.title);
    }
    if (remember) store.setPreference('ui.hideClock', m === 'clock');
    bump();
    emit(true);
}

export function openHideMode(opt) {
    if (overlay) { setHideMode(normalize(opt)); return; }   // already up: just switch variant
    // one full-screen view at a time
    if (window.FR) {
        if (FR.closeClockMode) FR.closeClockMode();
        if (FR.closeFocusMode) FR.closeFocusMode();
        if (FR.closePanel) FR.closePanel();
    }
    lastFocus = document.activeElement;
    const asked = normalize(opt);
    mode = asked || remembered();

    const exit = h('button', {
        class: 'fr-btn fr-hide-exit', type: 'button',
        title: 'Show the app again (Esc)', 'aria-label': 'Show the app again',
        onclick: closeHideMode
    }, iconEl('eye'), h('span', null, 'Show'));
    // switch variants without leaving: the clock comes and goes, everything else stays hidden
    clockBtn = h('button', {
        class: 'fr-btn fr-hide-clockbtn', type: 'button', 'aria-pressed': 'false',
        onclick: () => setHideMode(mode === 'clock' ? 'all' : 'clock')
    }, iconEl('clock'), h('span', null, 'Clock'));
    ctl = h('div', { class: 'fr-hide-ctl' }, exit, clockBtn);
    overlay = h('div', {
        class: 'fr-hide', role: 'dialog', 'aria-modal': 'true',
        'aria-label': 'Background only. Press Escape or tap the screen to come back.'
    }, ctl);
    overlay.classList.toggle('still', reducedMotion());

    document.body.appendChild(overlay);
    document.body.classList.add('fr-hide-on');
    // only write the preference when the caller actually picked a variant
    setHideMode(mode, { remember: !!asked });
    requestAnimationFrame(() => overlay && overlay.classList.add('in'));

    onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); closeHideMode(); } else bump(); };
    onMove = () => bump();
    // a tap anywhere comes back; a drag (someone selecting, or a stray swipe) does not.
    // Pointer events on the controls bubble up to the overlay, so they are skipped here -
    // otherwise pressing Clock would toggle the clock AND close the whole mode.
    onDown = e => {
        bump();
        downAt = (e.target && e.target.closest && e.target.closest('.fr-hide-ctl'))
            ? null : [e.clientX, e.clientY];
    };
    onUp = e => {
        if (!downAt) return;
        if (e.target && e.target.closest && e.target.closest('.fr-hide-ctl')) { downAt = null; return; }
        const far = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > TAP;
        downAt = null;
        if (!far) closeHideMode();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('touchstart', onMove, { passive: true });
    overlay.addEventListener('pointerdown', onDown);
    overlay.addEventListener('pointerup', onUp);

    onBan = e => { if (e.detail && e.detail.active) surface("You're in the sin bin, mate. Tap to see it."); };
    document.addEventListener('fr-ban', onBan);
    watcher = watchChat();

    // a ban that was already on when the mode opened still deserves a word
    if (document.body.classList.contains('is-banned')) surface("You're in the sin bin, mate. Tap to see it.");
    // Original is the no-background option: say so rather than show a near-empty screen.
    // Keeping the clock is a fair thing to want on a plain background, so only 'all' warns.
    else if (mode === 'all' && store.getPreference('scene') === 'original') {
        toast('No background picked yet - choose one in Settings > Appearance.', { timeout: 6000 });
    }

    if (!matchMedia('(pointer: coarse)').matches) exit.focus({ preventScroll: true });
    bump();
}

export function closeHideMode() {
    if (!overlay) return;
    const o = overlay; overlay = null;
    clearTimeout(idle); idle = null;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('touchstart', onMove);
    o.removeEventListener('pointerdown', onDown);
    o.removeEventListener('pointerup', onUp);
    if (onBan) { document.removeEventListener('fr-ban', onBan); onBan = null; }
    if (watcher) { watcher.disconnect(); watcher = null; }
    onKey = onMove = onDown = onUp = null;
    ctl = null; clockBtn = null; downAt = null; mode = null;
    document.body.classList.remove('fr-hide-on', 'fr-hide-clock');
    o.classList.remove('in');
    setTimeout(() => o.remove(), 320);
    if (lastFocus && lastFocus.focus) try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
    lastFocus = null;
    emit(false);
}
