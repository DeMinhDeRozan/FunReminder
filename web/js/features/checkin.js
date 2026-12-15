/* Roo checks in now and then (2026-12-10).
 *
 * Every so often (first after 9-14 min, then every 18-30 min of the tab actually being looked at)
 * the "hello" Roo hops in and asks if you're alright - then makes it very clear he is not
 * available to help. A running joke, so it has to stay rare and polite about timing:
 *   - never while you are typing (any key in the last 25 s), or with a panel, menu, focus mode,
 *     clock mode or hide mode open, or while another cameo is on stage, or in a hidden tab;
 *   - at most 4 per tab session; the timer only counts visible time;
 *   - off switch: Settings > Kangaroo > "Check-ins" (mascot.checkins).
 * Lines live in rooLines.js (LINES.checkin) like every other Roo line.
 */
import { store } from '../storage/localDataManager.js';
import { pickLine } from './rooLines.js';

const FIRST_MIN = [9, 14], NEXT_MIN = [18, 30];
const MAX_PER_SESSION = 4;
const QUIET_AFTER_KEY_MS = 25000;
const COUNT_KEY = 'fr_checkins';         // sessionStorage: how many this tab has had
const TICK_MS = 5000;

const rand = ([a, b]) => (a + Math.random() * (b - a)) * 60000;
let lastKey = 0;

function count() { try { return +sessionStorage.getItem(COUNT_KEY) || 0; } catch (e) { return 0; } }
function bump() { try { sessionStorage.setItem(COUNT_KEY, String(count() + 1)); } catch (e) {} }

/* why not now? (null = go). Exported for tests. */
export function blockedReason(now = Date.now()) {
    const b = document.body.classList;
    if (!store.getPreference('mascot.checkins')) return 'off';
    if (document.hidden) return 'hidden';
    if (count() >= MAX_PER_SESSION) return 'enough';
    if (typeof window.playCameo !== 'function') return 'no-cameo';
    if (window.FRCameos && FRCameos.isBusy && FRCameos.isBusy()) return 'busy';
    if (b.contains('fr-sheet-open') || document.querySelector('.fr-pop, dialog[open]')) return 'panel';
    if (b.contains('fr-cm-on') || b.contains('fr-focus-on') || b.contains('fr-hide-on') || b.contains('fr-tour-on')) return 'mode';
    if (now - lastKey < QUIET_AFTER_KEY_MS) return 'typing';
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.value) return 'typing';
    return null;
}

export function checkIn() {
    const line = pickLine('checkin');
    if (!line) return false;
    bump();
    document.body.dataset.frCheckin = String(count());       // for tests and curious devs
    window.playCameo('hello', { line, moment: 'checkin' });
    return true;
}

export function initCheckins() {
    addEventListener('keydown', () => { lastKey = Date.now(); }, true);
    let due = rand(FIRST_MIN);                                // ms of visible time left
    setInterval(() => {
        if (document.hidden) return;                          // only visible time counts
        due -= TICK_MS;
        if (due > 0) return;
        if (blockedReason()) { due = 20000; return; }         // try again a little later
        checkIn();
        due = rand(NEXT_MIN);
    }, TICK_MS);
    // console / tests: FR.rooCheckIn() forces one now (still respects the off switch)
    window.FR = window.FR || {};
    FR.rooCheckIn = () => (store.getPreference('mascot.checkins') && typeof window.playCameo === 'function') ? checkIn() : false;
}
