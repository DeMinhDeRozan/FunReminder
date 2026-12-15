/* FunReminder Basketball V2 · immersive/shotMeter.js (Phase 19). The timing meter of Immersive 3D shots.
 *
 * Space (or the touch Shoot button) starts the shot; an indicator rises up a bar; letting go inside the green window
 * (around the ideal point) is a good release. The window's width comes from immersive/shotTiming.js (distance,
 * movement, fadeaway, difficulty); the fill and the feedback are computed from event timestamps there, so this file
 * only draws: the bar, the green window, the ideal tick, the indicator and a short feedback label
 * ("Very Early" .. "Excellent" .. "Very Late"). "Show Shot Power Meter" off hides the bar; the timing and the shot
 * are exactly the same (the feedback label still tells the result). DOM only, no clock: the court calls it.
 */
const CSS = `
.hoop3d .h3-meter{position:absolute;left:calc(50% + 86px);bottom:24%;width:16px;height:150px;border-radius:8px;z-index:3;pointer-events:none;
  background:rgba(8,10,14,.62);border:1px solid rgba(255,255,255,.18);box-shadow:0 2px 10px rgba(0,0,0,.45);opacity:0;transition:opacity .12s}
.hoop3d .h3-meter.on{opacity:1}
.hoop3d .h3-meter[hidden]{display:none}
.hoop3d .h3-meter .w{position:absolute;left:1px;right:1px;background:rgba(61,220,132,.88);border-radius:3px}
.hoop3d .h3-meter .i{position:absolute;left:-4px;right:-4px;height:2px;margin-top:-1px;background:#fff;box-shadow:0 0 4px rgba(255,255,255,.8)}
.hoop3d .h3-meter .f{position:absolute;left:3px;right:3px;bottom:3px;border-radius:3px;background:linear-gradient(#ffd27a,#ff7a2f);height:0}
.hoop3d .h3-meter .k{position:absolute;left:-7px;right:-7px;height:4px;margin-bottom:-2px;border-radius:2px;background:#fff;bottom:0}
.hoop3d .h3-meter.done .f{opacity:.55}
.hoop3d .h3-meter.over .f{background:#ff4d4d}
.hoop3d .h3-fb{position:absolute;left:50%;bottom:calc(24% + 160px);transform:translateX(-50%);z-index:3;pointer-events:none;white-space:nowrap;
  font:800 17px/1 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:.02em;text-shadow:0 2px 6px rgba(0,0,0,.85);opacity:0;transition:opacity .18s}
.hoop3d .h3-fb.on{opacity:1}
.hoop3d .h3-fb.excellent{color:#3ddc84}.hoop3d .h3-fb.slightly_early,.hoop3d .h3-fb.slightly_late{color:#ffe066}
.hoop3d .h3-fb.early,.hoop3d .h3-fb.late{color:#ffa94d}.hoop3d .h3-fb.very_early,.hoop3d .h3-fb.very_late{color:#ff6b6b}
`;
function injectCss() {
    if (document.getElementById('hoop3d-meter-style')) return;
    const s = document.createElement('style'); s.id = 'hoop3d-meter-style'; s.textContent = CSS;
    document.head.appendChild(s);
}

/**
 * @param {HTMLElement} root the 3D screen's root (immersive/screen3d.js)
 */
export function createShotMeter(root) {
    injectCss();
    const el = document.createElement('div'); el.className = 'h3-meter'; el.id = 'hoopShotMeter'; el.setAttribute('aria-hidden', 'true');
    const win = document.createElement('i'); win.className = 'w';
    const fill = document.createElement('i'); fill.className = 'f';
    const ideal = document.createElement('i'); ideal.className = 'i';
    const knob = document.createElement('i'); knob.className = 'k';
    el.append(win, fill, ideal, knob);
    const fb = document.createElement('div'); fb.className = 'h3-fb'; fb.setAttribute('role', 'status'); fb.setAttribute('aria-live', 'polite');
    root.appendChild(el); root.appendChild(fb);
    let enabled = true, shown = false, lastFill = -1, fbTimer = 0, lastWin = '';
    const state = { shown: false, fill: 0, window: null, feedback: null };
    function paintWindow(w) {
        const k = w.from.toFixed(4) + w.to.toFixed(4);
        if (k === lastWin) return;
        lastWin = k;
        win.style.bottom = (w.from * 100) + '%'; win.style.height = (Math.max(0.006, w.to - w.from) * 100) + '%';
        ideal.style.top = ((1 - w.ideal) * 100) + '%';
    }
    return {
        el, feedbackEl: fb,
        /** a new attempt: the green window ({from, to, ideal} on 0..1 of the bar) */
        start(w) {
            el.classList.remove('done', 'over'); paintWindow(w); state.window = { ...w }; state.feedback = null;
            fb.classList.remove('on'); clearTimeout(fbTimer);
            shown = true; state.shown = true; lastFill = -1; this.set(0);
            el.hidden = !enabled; el.classList.toggle('on', enabled);
        },
        /** the indicator (0..1) */
        set(f) {
            f = Math.max(0, Math.min(1, f));
            state.fill = f;
            if (!shown || Math.abs(f - lastFill) < 0.002) return;
            lastFill = f;
            const p = (f * 100).toFixed(2) + '%';
            fill.style.height = 'calc(' + p + ' - 3px)'; knob.style.bottom = p;
        },
        /** Space came up: freeze the indicator, show the feedback ({ id, label, overcharged }) */
        result(ev, ms = 900) {
            el.classList.add('done'); el.classList.toggle('over', !!ev.overcharged);
            state.feedback = ev.label;
            fb.textContent = ev.label; fb.className = 'h3-fb on ' + ev.id;
            clearTimeout(fbTimer);
            fbTimer = setTimeout(() => { fb.classList.remove('on'); }, ms);
        },
        /** the attempt is over (released, cancelled, pranked) */
        hide() {
            shown = false; state.shown = false; el.classList.remove('on');
        },
        /** keep the bar beside the player on screen (CSS px in the screen: the point right of his chest) */
        place(x, y, w, h) {
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            const left = Math.max(8, Math.min(w - 24, x)), top = Math.max(8, Math.min(h - 158, y - 75));
            el.style.left = left.toFixed(0) + 'px'; el.style.top = top.toFixed(0) + 'px'; el.style.bottom = 'auto';
            fb.style.left = Math.max(70, Math.min(w - 70, x - 40)).toFixed(0) + 'px'; fb.style.top = Math.max(8, top - 28).toFixed(0) + 'px'; fb.style.bottom = 'auto';
        },
        clearFeedback() { clearTimeout(fbTimer); fb.classList.remove('on'); state.feedback = null; },
        setEnabled(on) { enabled = on !== false; el.hidden = !enabled; if (!enabled) el.classList.remove('on'); else if (shown) el.classList.add('on'); },
        get enabled() { return enabled; },
        get info() { return { ...state, enabled, visible: shown && enabled, feedbackShown: fb.classList.contains('on') }; },
        dispose() { clearTimeout(fbTimer); el.remove(); fb.remove(); }
    };
}
