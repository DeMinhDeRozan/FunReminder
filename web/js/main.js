/* FunReminder · app bootstrap (ES module, loaded after the original inline script).
 *
 * Local-first: everything here runs in the browser. The only network calls in
 * the page are the ORIGINAL chat ones (POST /reminder, GET /check, Cognito),
 * which this file does not touch.
 *
 * window.FR is the small bridge the inline script uses (clock, mascot, motion).
 */
import { store } from './storage/localDataManager.js';
import { registerPanel, mountShell, openPanel, closePanel, currentPanel, toast } from './core/ui.js';
import { initClock, clock } from './features/clock.js';
import { initScenes, reducedMotion, sceneById } from './features/scenes.js';
import { initAudio, playSfx, audioOutput } from './audio/audioManager.js';
import { renderTasksPanel, startDueChecker } from './features/tasks.js';
import { initFocus, renderFocusPanel, openFocusMode, closeFocusMode } from './features/focus.js';
import { renderStatsPanel, scheduleEvaluation, evaluate, maybeWeeklyNudge } from './features/stats.js';
import { renderEventsPanel } from './features/countdowns.js';
import { renderSettingsPanel } from './features/settings.js';
import { renderToday, mountTodayColumn, openTodayView } from './features/today.js';
import { initClockFace, clockFace } from './features/clockface.js';
import { initViews } from './features/views.js';
import { initMascot, mascot } from './features/mascot.js';
import { initGreeting } from './features/greeting.js';
import { openClockMode, closeClockMode } from './features/clockmode.js';
import { openHideMode, closeHideMode, setHideMode, hideMode } from './features/hidemode.js';
import { openMore, openQuickClock, mountZoneChip } from './features/navmenus.js';
import { initCheckins } from './features/checkin.js';
import { initTour, startTour } from './features/tour.js';
import { initPwa } from './pwa.js';

const FR = window.FR = window.FR || {};
FR.version = '2.10.0';

// the inline script may already be ticking: give it the clock right away
FR.clock = clock;
FR.clockFace = clockFace;
FR.reducedMotion = reducedMotion;
FR.mascot = mascot;
FR.sceneAmbient = () => {
    const s = sceneById(store.getPreference('scene'));
    if (s.id !== 'lakeside') return s.ambient;
    const h = (clock.zoned(new Date())).getHours();          // the lake sounds different after dark
    return (h >= 6 && h < 19) ? 'meadow' : 'crickets';
};
FR.alarmVolume = () => store.getPreference('sound.alarmVolume');
FR.playSfx = playSfx;   // used by the basketball alarm mode in index.html (respects Settings > Sound)
FR.audioOutput = audioOutput;   // Phase 11: basketball court samples share this context + master volume
FR.openPanel = openPanel; FR.closePanel = closePanel; FR.currentPanel = currentPanel;
FR.openFocusMode = openFocusMode; FR.closeFocusMode = closeFocusMode;
FR.openClockMode = openClockMode; FR.closeClockMode = closeClockMode;
FR.openHideMode = openHideMode; FR.closeHideMode = closeHideMode;
FR.setHideMode = setHideMode;   // 'all' (background only) or 'clock' (keep the clock face)
FR.hideMode = hideMode;         // which one is up, or null
FR.store = store;   // handy in the console: await FR.store.getTasks()

async function boot() {
    initScenes();          // visual first, so the page settles quickly
    initClock();
    initClockFace();
    await store.init();
    initAudio();
    initFocus();

    registerPanel({ id: 'today', title: 'Today', icon: 'today', render: renderToday, action: openTodayView });
    registerPanel({ id: 'tasks', title: 'Tasks', icon: 'tasks', render: renderTasksPanel });
    registerPanel({ id: 'focus', title: 'Focus', icon: 'focus', render: renderFocusPanel });
    registerPanel({ id: 'events', title: 'Countdowns', short: 'Events', icon: 'events', render: renderEventsPanel, desk: true });
    registerPanel({ id: 'stats', title: 'Progress', short: 'Stats', icon: 'stats', render: renderStatsPanel });
    registerPanel({ id: 'settings', title: 'Settings', icon: 'settings', render: renderSettingsPanel, desk: true });
    // 2026-12-10: quick switches for the clock and place, and a More menu (Progress + outside links)
    registerPanel({ id: 'clock', title: 'Clock and place', short: 'Clock', icon: 'globe', action: openQuickClock });
    registerPanel({ id: 'more', title: 'More', icon: 'more', action: openMore });
    // 2026-12-10: the guided tour, any time (on the phone bar it lives in More)
    registerPanel({ id: 'help', title: 'How it works', short: 'Guide', icon: 'info', action: () => startTour({ from: 'rail' }), desk: true });
    // the rail entry that used to say "Clock" now says "Hide": it hides the chat and
    // everything else, leaving the background - and, if that is how it was last used, the
    // clock face on top of it. Clock mode lives in Settings > Clock.
    registerPanel({ id: 'hide', title: 'Hide', short: 'Hide', icon: 'eye-off', action: () => openHideMode(), desk: true });
    // planning first, then the view switches, then the rarely used stuff at the bottom.
    // Stats moved into More (streaks are nice, not daily); on the phone bar Events/Hide/Settings do too.
    mountShell(['today', 'tasks', 'focus', 'events', '|', 'clock', 'hide', '~', 'help', 'more', 'settings']);
    mountZoneChip();
    mountTodayColumn();
    initViews();

    // read before initMascot marks the visit as onboarded and before the due checker updates lastSeenAt
    const visit = { prevSeen: store.getPreference('lastSeenAt') || 0, firstVisit: !store.getPreference('onboarded') };
    initMascot();
    initGreeting(visit);   // Roo says hello by name, once per visit
    initCheckins();        // ...and checks in now and then, without taking any responsibility
    initTour();            // first look: coach marks once (Guide in the rail brings them back)
    startDueChecker();

    window.addEventListener('fr:task-completed', () => scheduleEvaluation());
    window.addEventListener('fr:focus-completed', () => scheduleEvaluation(800));
    evaluate();                 // catches anything earned while away (e.g. an imported backup)
    maybeWeeklyNudge();

    if (!store.persistent) {
        toast('This browser is blocking local storage, so tasks and settings will only last until you close the tab.', { tone: 'warn', timeout: 10000 });
    }
    document.body.classList.add('fr-ready');
    initPwa();
}

boot().catch(e => {
    // the original chat keeps working even if the new layer fails
    console.error('[FunReminder] new features failed to start:', e);
});
