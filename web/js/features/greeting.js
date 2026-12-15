/* Roo says hello on every visit, by name.
 *
 * Once per visit (one browser-tab session), ~2 s after the page settles, the "hello" cameo hops in
 * and greets the signed-in user by the name part of their email (sam.lee@… -> "sam.lee").
 * Guests get a nudge to log in. The line depends on the moment: late night, a long absence,
 * a quick return, Monday morning, Friday arvo, a ban in progress.
 *
 * The name comes from the Cognito ID token the inline script already keeps (window.currentUser()).
 * It is only ever put on screen as text (the cameo bubble uses textContent) and never sent anywhere.
 * Off switch: Settings > Kangaroo > "Hello on every visit" (mascot.greeting). Clean mode
 * (Rude gesture off) turns the finger into a fist shake, reduced motion gives a still card.
 */
import { store } from '../storage/localDataManager.js';
import { clock } from './clock.js';
import { pickLine } from './rooLines.js';

const SEEN_KEY = 'fr_greeted';          // sessionStorage: this tab already got its hello
const DELAY_MS = 2200;
const QUICK_MS = 30 * 60 * 1000;        // back within half an hour
const AWAY_DAYS = 3;
const MAX_NAME = 24;

/* "sam.lee+fr@example.com" -> "sam.lee". Falls back to the given name, then the first word of name. */
export function greetName(u) {
    if (!u) return null;
    let n = '';
    if (typeof u.email === 'string' && u.email.includes('@')) n = u.email.split('@')[0].split('+')[0];
    if (!n) n = String(u.given_name || u.name || '').trim().split(/\s+/)[0] || '';
    n = n.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
    if (!n) return null;
    return n.length > MAX_NAME ? n.slice(0, MAX_NAME - 1) + '…' : n;
}

/* which pool the line comes from */
export function greetingMoment({ name, now, prevSeen, banned, firstVisit }) {
    const h = now.getHours(), day = now.getDay();
    if (banned) return 'banned';
    if (!name) return 'guest';
    if (firstVisit) return 'first';
    if (h >= 23 || h < 5) return 'late';
    if (prevSeen && now.getTime() - prevSeen >= AWAY_DAYS * 86400000) return 'away';
    if (prevSeen && now.getTime() - prevSeen < QUICK_MS) return 'quick';
    if (day === 1 && h >= 5 && h < 12) return 'monday';
    if (day === 5 && h >= 15) return 'friday';
    if (h >= 5 && h < 10) return 'morning';
    return 'user';
}

function hm12(d) {
    const h = d.getHours() % 12 || 12;
    return h + ':' + String(d.getMinutes()).padStart(2, '0') + (d.getHours() < 12 ? 'am' : 'pm');
}

export function greetingLine(ctx, pick = pickLine) {
    const moment = greetingMoment(ctx);
    const raw = pick('hello', moment) || "G'day, {name}.";
    const days = ctx.prevSeen ? Math.floor((ctx.now.getTime() - ctx.prevSeen) / 86400000) : 0;
    return {
        moment,
        line: raw.replace(/\{name\}/g, ctx.name || 'mate').replace(/\{days\}/g, String(days)).replace(/\{time\}/g, hm12(ctx.now))
    };
}

function currentUser() {
    try { return typeof window.currentUser === 'function' ? window.currentUser() : null; } catch (e) { return null; }
}

function alreadyGreeted() { try { return sessionStorage.getItem(SEEN_KEY) === '1'; } catch (e) { return false; } }
function markGreeted() { try { sessionStorage.setItem(SEEN_KEY, '1'); } catch (e) {} }

/* prevSeen: when this browser last had the app open (read before this visit updates it) */
export function initGreeting({ prevSeen = 0, firstVisit = false } = {}) {
    if (!store.getPreference('mascot.greeting') || alreadyGreeted()) return;

    let tries = 0;
    const go = () => {
        if (document.hidden) {                       // opened in a background tab: wait until it's looked at
            document.addEventListener('visibilitychange', function once() {
                if (document.hidden) return;
                document.removeEventListener('visibilitychange', once);
                setTimeout(go, 600);
            });
            return;
        }
        if (alreadyGreeted() || typeof window.playCameo !== 'function') return;
        if (document.body.classList.contains('fr-tour-on')) {                 // the tour first, then hello
            window.addEventListener('fr:tour-end', () => setTimeout(go, 1200), { once: true });
            return;
        }
        const busy = window.FRCameos && FRCameos.isBusy && FRCameos.isBusy();
        const covered = document.body.classList.contains('fr-cm-on');            // Clock mode is up
        if ((busy || covered) && tries++ < 3) { setTimeout(go, 3000); return; }
        if (busy || covered) return;
        const { line, moment } = greetingLine({
            name: greetName(currentUser()),
            now: clock.zoned(new Date()),
            prevSeen,
            firstVisit,
            banned: document.body.classList.contains('is-banned')
        });
        markGreeted();
        document.body.dataset.frGreeting = moment;                                // for tests and curious devs
        window.playCameo('hello', { line, moment });
    };
    setTimeout(go, DELAY_MS);
}
