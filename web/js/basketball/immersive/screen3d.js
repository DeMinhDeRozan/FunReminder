/* FunReminder Basketball V2 · immersive/screen3d.js (Phase 12, Phase 21 UI cleanup).
 * The Immersive 3D screen: its own container in the court stage, laid out after the reference page:
 * the WebGL canvas fills it (#gl), a decorative HUD layer over it that lets every pointer through (#hud),
 * and a frosted control panel in a corner (#panel). Dark tone, the reference's accent. CSS is injected once
 * and scoped to `.hoop3d`.
 *
 * The page's own controls (mode, spot, level, graphics, camera, stats, status line, Roo's line, the action buttons)
 * are MOVED in while the 3D screen is mounted and put back exactly where they were when it goes (adopt / restoreAll),
 * so their listeners, values and ids stay the page's.
 *
 * Fullscreen: requestFullscreen() on this container, called straight from the button's click (a user gesture).
 * State follows `fullscreenchange` (Esc included). Where the API is missing or refuses, a CSS fallback fills the
 * viewport (fixed, safe-area padded) with a visible exit button. Leaving restores layout, page scroll and focus, and
 * exits the real fullscreen only if this screen entered it.
 */
// Reserve the folded column's width, including the longer fullscreen label.
const COMPACT_CSS = `
  .hoop3d .h3-in{--fold-width:96px}
  .hoop3d.fs .h3-in{--fold-width:112px}
  .hoop3d .h3-panel.collapsed{width:var(--fold-width)}
  .hoop3d .h3-msg.h3-folded{left:calc(8px + var(--fold-width) + 6px);right:10px;width:auto;transform:none;align-items:flex-start;top:34px;gap:4px}
  .hoop3d .h3-msg .court-status,.hoop3d .h3-msg .court-say{font-size:11px;white-space:nowrap;text-align:left;display:block;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;max-width:100%}
  .hoop3d.fs .h3-msg .court-status,.hoop3d.h3-drive .h3-msg .court-status{white-space:normal;border-radius:12px}
  .hoop3d .h3-msg .court-say{max-height:28px;padding-top:3px;padding-bottom:3px}
`;
const CSS = `
.hoop3d{--h3-bg:#040507;--h3-panel:rgba(14,16,20,.78);--h3-line:rgba(255,255,255,.1);--h3-text:#e9ecef;--h3-muted:#9aa3ad;--h3-accent:#ff7a2f;
  position:absolute;inset:0;background:var(--h3-bg);color:var(--h3-text);overflow:hidden;font:500 13px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  touch-action:none;user-select:none;-webkit-user-select:none;contain:layout paint;container:hoop-court / inline-size}
.hoop3d *{box-sizing:border-box}
.hoop3d .h3-gl{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
.hoop3d .h3-gl canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
.hoop3d .h3-hud{position:absolute;inset:0;pointer-events:none;z-index:2}
.hoop3d .h3-hud>*{pointer-events:none}
.hoop3d .h3-stats{position:absolute;left:14px;top:12px;font:600 13px/1.25 system-ui,sans-serif;color:rgba(233,236,239,.92);text-shadow:0 1px 3px rgba(0,0,0,.8);
  font-variant-numeric:tabular-nums;white-space:nowrap}
.hoop3d .h3-toast{position:absolute;left:50%;bottom:64px;transform:translateX(-50%);background:rgba(10,14,20,.72);color:#e9eef5;font-size:13px;padding:5px 12px;border-radius:14px;pointer-events:none;opacity:0;transition:opacity .25s;z-index:7;white-space:nowrap}
.hoop3d .h3-toast.on{opacity:1}
.hoop3d .h3-cancel{position:absolute;pointer-events:none;width:0;height:0;z-index:5;display:none}
.hoop3d .h3-cancel.on{display:block}
.hoop3d .h3-cancel i{position:absolute;left:-26px;top:-26px;width:52px;height:52px;border-radius:50%;border:2px dashed rgba(255,255,255,.75);box-sizing:border-box}
.hoop3d .h3-cancel b{position:absolute;left:-60px;top:30px;width:120px;text-align:center;font:600 11px/1.2 system-ui,sans-serif;color:#fff;text-shadow:0 1px 3px #000}
.hoop3d .h3-hint{position:absolute;top:12px;right:12px;max-width:min(310px,calc(100% - 24px));padding:9px 12px;border-radius:12px;
  background:rgba(14,16,20,.9);border:1px solid var(--h3-line);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  color:var(--h3-text);font-size:12px;line-height:1.45;text-align:left;z-index:6;pointer-events:auto;white-space:pre-line;box-shadow:0 6px 20px rgba(0,0,0,.45)}
.hoop3d .h3-hint[hidden]{display:none}
.hoop3d .h3-credits{width:100%;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid var(--h3-line);
  color:var(--h3-muted);font-size:11px;line-height:1.45;display:flex;flex-direction:column;gap:5px}
.hoop3d .h3-credits[hidden]{display:none}
.hoop3d .h3-credits a{color:var(--h3-text);text-decoration:underline}
.hoop3d .h3-credits b{color:var(--h3-text);font-weight:600}
.hoop3d .h3-msg{position:absolute;left:50%;top:38px;transform:translateX(-50%);width:min(560px,calc(100% - 24px));display:flex;flex-direction:column;gap:6px;align-items:center}
.hoop3d .h3-msg .court-status{min-height:0;padding:5px 12px;border-radius:999px;background:rgba(4,5,7,.55);color:var(--h3-text);font-size:12.5px;
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
.hoop3d .h3-msg .court-status:empty{display:none}
.hoop3d .h3-msg .court-say{height:auto;max-height:64px;width:100%;background:var(--h3-panel);border-color:var(--h3-line);color:var(--h3-text)}
.hoop3d .h3-msg .court-say.alarm{pointer-events:auto}
.hoop3d .h3-load{position:absolute;left:50%;bottom:50%;transform:translate(-50%,50%);padding:10px 16px;border-radius:12px;background:var(--h3-panel);
  border:1px solid var(--h3-line);color:var(--h3-text);font-size:13px;display:flex;gap:10px;align-items:center;pointer-events:none;z-index:3}
.hoop3d .h3-load[hidden],.hoop3d .h3-bar[hidden]{display:none}
.hoop3d .h3-load.err{pointer-events:auto;flex-wrap:wrap;max-width:min(420px,calc(100% - 24px));transform:translate(-50%,50%)}
.hoop3d .h3-errrow{display:flex;gap:8px}.hoop3d .h3-errrow[hidden]{display:none}
.hoop3d .h3-load .h3-bar{display:inline-block;width:120px;height:6px;border-radius:3px;background:rgba(255,255,255,.12);overflow:hidden}
.hoop3d .h3-load .h3-bar i{display:block;height:100%;width:0;background:var(--h3-accent)}
.hoop3d .h3-panel{position:absolute;left:12px;bottom:12px;max-width:min(284px,calc(100% - 24px));max-height:calc(100% - 24px);overflow:auto;z-index:6;
  background:var(--h3-panel);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid var(--h3-line);border-radius:14px;
  padding:10px;display:flex;flex-direction:column;gap:8px;font-size:12.5px;touch-action:manipulation}
.hoop3d .h3-panel.collapsed>:not(.h3-row-top){display:none}
.hoop3d .h3-btn[aria-pressed="true"],.hoop3d .h3-btn[aria-expanded="true"].h3-toggle{background:var(--h3-accent);border-color:var(--h3-accent);color:#1a0d05}
.hoop3d .h3-row{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.hoop3d .h3-row-top{flex-wrap:nowrap;gap:6px}
.hoop3d .h3-panel.collapsed{padding:6px}
.hoop3d .h3-label{color:var(--h3-muted);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;min-width:52px}
.hoop3d .h3-panel .court-modes,.hoop3d .h3-panel .court-opts,.hoop3d .h3-panel .court-actions{display:flex;flex-wrap:wrap;gap:6px 10px;justify-content:flex-start;
  align-items:center;color:var(--h3-muted);font:500 12px/1.2 system-ui,sans-serif}
.hoop3d .h3-panel .court-opt select{min-height:30px;background:rgba(255,255,255,.06);border:1px solid var(--h3-line);border-radius:8px;color:var(--h3-text)}
.hoop3d .h3-panel .court-opt select option{background:#15181d;color:var(--h3-text)}
.hoop3d .h3-panel .court-btn,.hoop3d .h3-btn,.hoop3d .h3-panel .court-statsbtn{flex:0 0 auto;min-height:32px;padding:0 11px;border-radius:8px;font:600 12.5px/1 system-ui,sans-serif;
  color:var(--h3-text);background:rgba(255,255,255,.06);border:1px solid var(--h3-line);box-shadow:none;cursor:pointer}
.hoop3d .h3-panel .court-btn.primary,.hoop3d .h3-btn.on{background:var(--h3-accent);border-color:var(--h3-accent);color:#1a0d05}
.hoop3d .h3-btn:hover,.hoop3d .h3-panel .court-btn:hover:not(:disabled){background:rgba(255,255,255,.13)}
.hoop3d .h3-btn.on:hover,.hoop3d .h3-panel .court-btn.primary:hover:not(:disabled){background:#ff8c4a}
.hoop3d .h3-btn:focus-visible,.hoop3d .h3-panel :focus-visible{outline:2px solid var(--h3-accent);outline-offset:2px}
.hoop3d .h3-panel .court-hud{color:var(--h3-accent)}
.hoop3d .h3-panel label:has(#hoopTheme){display:none}
.hoop3d .h3-statsbox{position:absolute;right:12px;top:44px;max-width:min(560px,calc(100% - 24px));max-height:calc(100% - 120px);overflow:auto;z-index:6;pointer-events:auto}
.hoop3d .h3-statsbox .court-stats{max-height:none;background:var(--h3-panel);border-color:var(--h3-line);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.hoop3d .court3d-arc{z-index:3}
.hoop3d .hoop-power{z-index:3;top:64px;transform:none}
.hoop3d .h3-debug{position:absolute;right:8px;bottom:8px;margin:0;max-width:min(380px,48%);max-height:46%;overflow:hidden;z-index:7;pointer-events:none;
  font:10px/1.3 ui-monospace,monospace;color:#d6f5d6;background:rgba(0,0,0,.66);padding:5px 7px;border-radius:6px;white-space:pre-wrap}
/* The meter normally positions feedback inline above the player. A drive puts that spot on the rim.
   Keep the status live region and alarms visible. Only the hint and ordinary Roo chatter yield. */
.hoop3d.h3-drive .h3-msg{z-index:3} /* above the moving ball label and score banner */
.hoop3d.h3-drive .h3-msg .court-status,.hoop3d.h3-drive .h3-msg .court-say.alarm{background-color:rgba(14,16,20,.96)}
.hoop3d.h3-drive .h3-hint,.hoop3d.h3-drive .h3-msg .court-say:not(.alarm){visibility:hidden}
.hoop3d.h3-drive .h3-fb{inset:12px 14px auto auto!important;transform:none;font-size:clamp(14px,3.6cqw,17px)}
.hoop3d.fs #hoopSkip,.hoop3d.fs #hoopEdit{display:none}
.hoop3d.fs-css{position:fixed;inset:0;z-index:2147483000;border-radius:0;
  padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.hoop3d.fs-css .h3-in{position:absolute;inset:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.hoop3d .h3-in{position:absolute;inset:0}
.hoop3d:fullscreen{width:100%;height:100%}
@media (max-width:640px){
  .hoop3d .h3-panel{left:8px;right:8px;bottom:8px;max-width:none;padding:8px}
  .hoop3d .h3-hint{top:96px;right:8px;left:calc(8px + var(--fold-width, 96px) + 6px);max-width:none}
  .hoop3d .h3-label{min-width:0}
}
@media (max-height:480px){.hoop3d .h3-msg{top:8px}}
/* folded: a small column of buttons on the left edge under the stats, clear of the ball (bottom centre) */
.hoop3d .h3-panel.collapsed{top:34px;bottom:auto;left:8px;right:auto;max-width:none;padding:5px;border-radius:12px}
.hoop3d .h3-panel.collapsed .h3-row-top{flex-direction:column;align-items:stretch;gap:5px}
.hoop3d .h3-panel.collapsed .h3-btn{min-height:30px;padding:0 9px;font-size:12px}
/* Older browsers use the viewport. A narrow court on a wide page uses the same rules. */
@media (max-width:640px){${COMPACT_CSS}}
@container hoop-court (max-width:640px){${COMPACT_CSS}}
`;
function injectCss() {
    if (document.getElementById('hoop3d-style')) return;
    const s = document.createElement('style'); s.id = 'hoop3d-style'; s.textContent = CSS;
    document.head.appendChild(s);
}
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

function buildCreditsBox() {
    const box = el('div', 'h3-credits'); box.id = 'hoopCredits'; box.hidden = true;
    const p1 = el('div');
    const a1 = el('a', null, 'Man Player'); a1.href = 'https://sketchfab.com/3d-models/man-player-4c7133dbb06e4136891d59231372d818'; a1.target = '_blank'; a1.rel = 'noopener noreferrer';
    const a2 = el('a', null, 'CC BY 4.0'); a2.href = 'https://creativecommons.org/licenses/by/4.0/'; a2.target = '_blank'; a2.rel = 'noopener noreferrer';
    const b1 = el('b', null, 'Player model: ');
    p1.append(b1, '“', a1, '” by RiverofCreative · ', a2, ' · re-posed, five shot animations and a turnaround fadeaway added.');
    const p2 = el('div');
    const b2 = el('b', null, 'Court model: ');
    p2.append(b2, '“Basket Ball Court - Game Ready Asset” by 4M CgiWorks (Sketchfab Standard License), scaled and court lines redrawn.');
    const p3 = el('div');
    const b3 = el('b', null, 'Audio & mascot: ');
    p3.append(b3, 'Roo artwork, commentary & SFX curated for FunReminder.');
    box.append(p1, p2, p3);
    return box;
}

/**
 * @param {HTMLElement} stage  the court stage the screen lives in
 * @param {{ onBack: Function, onFullscreen?: (on:boolean)=>void, onEscape?: Function, onResize?: Function }} o
 */
export function createScreen3d(stage, o) {
    injectCss();
    const root = el('div', 'hoop3d'); root.id = 'hoop3dScreen';
    const inner = el('div', 'h3-in'); root.appendChild(inner);
    const gl = el('div', 'h3-gl'); inner.appendChild(gl);
    const hud = el('div', 'h3-hud'); hud.setAttribute('aria-hidden', 'false'); inner.appendChild(hud);
    const stats = el('div', 'h3-stats'); stats.setAttribute('aria-hidden', 'true'); hud.appendChild(stats);
    // Phase 21 (D31): all control hints live in one box, toggled by the "?" button (works on desktop and phones)
    const hint = el('div', 'h3-hint', 'WASD / Arrows move · Shift sprint · hold Space, let go in the green · N/M + Space fadeaway · Esc cancels · Enter shoots for you');
    hint.id = 'hoopHintBox'; hint.hidden = true; inner.appendChild(hint);
    const msg = el('div', 'h3-msg'); hud.appendChild(msg);
    // Phase 18: a short note ("Shot cancelled") and the neutral zone around the grabbed ball (release there = cancel)
    const toastEl = el('div', 'h3-toast'); toastEl.setAttribute('role', 'status'); inner.appendChild(toastEl);
    const cancelEl = el('div', 'h3-cancel'); cancelEl.innerHTML = '<i></i><b>Release here to cancel</b>'; inner.appendChild(cancelEl);
    let toastTimer = 0;
    const load = el('div', 'h3-load'); load.hidden = true; load.setAttribute('role', 'status');
    const loadTxt = el('span', null, ''); const bar = el('span', 'h3-bar'); const barFill = el('i'); bar.appendChild(barFill);
    load.appendChild(loadTxt); load.appendChild(bar); inner.appendChild(load);

    const panel = el('div', 'h3-panel'); panel.setAttribute('role', 'group'); panel.setAttribute('aria-label', 'Court controls');
    const top = el('div', 'h3-row h3-row-top');
    const btnFs = el('button', 'h3-btn', 'Fullscreen'); btnFs.type = 'button'; btnFs.id = 'hoopFullscreen'; btnFs.setAttribute('aria-pressed', 'false');
    const btnBack = el('button', 'h3-btn', '2D'); btnBack.type = 'button'; btnBack.id = 'hoopBackClassic';
    btnBack.setAttribute('aria-label', 'Back to 2D'); btnBack.title = 'Back to 2D';
    const btnFold = el('button', 'h3-btn', 'Controls ▾'); btnFold.type = 'button'; btnFold.setAttribute('aria-expanded', 'true');
    btnFold.setAttribute('aria-label', 'Court controls');
    const btnHelp = el('button', 'h3-btn h3-toggle', '?'); btnHelp.type = 'button'; btnHelp.id = 'hoopHelpBtn';
    btnHelp.setAttribute('aria-label', 'Controls help'); btnHelp.title = 'Controls help';
    btnHelp.setAttribute('aria-controls', 'hoopHintBox'); btnHelp.setAttribute('aria-expanded', 'false');
    top.appendChild(btnFs); top.appendChild(btnBack); top.appendChild(btnFold); top.appendChild(btnHelp);
    panel.appendChild(top);

    const rowShot = el('div', 'h3-row'); panel.appendChild(rowShot);
    const rowGame = el('div', 'h3-row'); panel.appendChild(rowGame);
    const rowPlay = el('div', 'h3-row'); panel.appendChild(rowPlay);
    const rowMeta = el('div', 'h3-row');
    const btnCredits = el('button', 'h3-btn h3-toggle', 'Credits'); btnCredits.type = 'button'; btnCredits.id = 'hoopCreditsBtn';
    btnCredits.setAttribute('aria-controls', 'hoopCredits'); btnCredits.setAttribute('aria-expanded', 'false');
    const creditsBox = buildCreditsBox();
    rowMeta.appendChild(btnCredits);
    panel.appendChild(rowMeta);
    panel.appendChild(creditsBox);
    inner.appendChild(panel);

    const statsBox = el('div', 'h3-statsbox'); inner.appendChild(statsBox);
    const slots = { shot: rowShot, game: rowGame, play: rowPlay, msg, stats: statsBox, hud };

    let ac = null;
    const on = (t, ty, fn, op) => t.addEventListener(ty, fn, { ...(op || {}), signal: ac.signal });
    let fs = null;                    // null | 'api' | 'css'
    let saved = null;                 // page state to restore when fullscreen ends
    const adopted = [];               // { node, mark }
    const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;

    function setFs(mode) {
        const was = fs; fs = mode;
        root.classList.toggle('fs', !!mode); root.classList.toggle('fs-css', mode === 'css');
        btnFs.classList.toggle('h3-exit', !!mode);
        btnFs.classList.toggle('on', !!mode); btnFs.setAttribute('aria-pressed', mode ? 'true' : 'false');
        btnFs.textContent = mode ? 'Exit fullscreen' : 'Fullscreen';
        const on1 = m => m === 'api' || m === 'css';                    // 'pending' is not fullscreen yet
        if (on1(was) !== on1(mode)) {
            if (!mode) restorePage();
            try { o.onFullscreen && o.onFullscreen(!!mode); } catch (e) {}
        }
        try { o.onResize && o.onResize(); } catch (e) {}
    }
    function savePage() {
        saved = { x: window.scrollX, y: window.scrollY, focus: document.activeElement, court: stage.parentElement ? stage.parentElement.scrollTop : 0,
                  bodyOverflow: document.body.style.overflow };
    }
    function restorePage() {
        if (!saved) return;
        const s = saved; saved = null;
        document.body.style.overflow = s.bodyOverflow;
        try { if (stage.parentElement) stage.parentElement.scrollTop = s.court; window.scrollTo(s.x, s.y); } catch (e) {}
        try { if (s.focus && s.focus.isConnected && s.focus !== document.body) s.focus.focus({ preventScroll: true }); else stage.focus({ preventScroll: true }); } catch (e) {}
    }
    /** must run inside the click handler (a user gesture) */
    function enterFullscreen() {
        if (fs) return fs;
        savePage();
        const req = root.requestFullscreen || root.webkitRequestFullscreen;
        if (req && (document.fullscreenEnabled !== false)) {
            let p;
            try { p = req.call(root, { navigationUI: 'hide' }); } catch (e) { p = null; }
            if (p && typeof p.then === 'function') {
                fs = 'pending';
                p.then(() => { if (fsEl() === root) setFs('api'); else if (fs === 'pending') cssFallback(); },
                       () => { if (fs === 'pending') cssFallback(); });
                return 'pending';
            }
            if (fsEl() === root) { setFs('api'); return 'api'; }
        }
        cssFallback();
        return 'css';
    }
    function cssFallback() { fs = null; document.body.style.overflow = 'hidden'; setFs('css'); }
    function exitFullscreen() {
        if (fs === 'api' || fs === 'pending') {
            const ex = document.exitFullscreen || document.webkitExitFullscreen;
            if (fsEl() === root && ex) { try { const p = ex.call(document); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
            if (fs === 'pending') setFs(null);
            return;                                                   // fullscreenchange finishes the job
        }
        if (fs === 'css') setFs(null);
    }
    function wire() {
        on(document, 'fullscreenchange', () => { const mine = fsEl() === root; if (mine && fs !== 'api') setFs('api'); else if (!mine && fs === 'api') setFs(null); });
        on(document, 'webkitfullscreenchange', () => { const mine = fsEl() === root; if (mine && fs !== 'api') setFs('api'); else if (!mine && fs === 'api') setFs(null); });
        on(document, 'keydown', e => {
            if (e.key !== 'Escape') return;
            try { o.onEscape && o.onEscape(); } catch (err) {}          // Phase 18: cancels a pull / a windup first
            if (fs === 'css') { e.preventDefault(); e.stopPropagation(); setFs(null); }
        }, { capture: true });
        on(btnFs, 'click', () => { if (fs) exitFullscreen(); else enterFullscreen(); });
        on(btnBack, 'click', () => { try { o.onBack && o.onBack(); } catch (e) {} });
        on(btnFold, 'click', () => {
            const c = panel.classList.toggle('collapsed');
            msg.classList.toggle('h3-folded', c);
            btnFold.textContent = c ? 'Controls ▸' : 'Controls ▾'; btnFold.setAttribute('aria-expanded', c ? 'false' : 'true');
        });
        on(btnHelp, 'click', () => {
            const open = hint.hidden;
            hint.hidden = !open;
            btnHelp.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
        on(btnCredits, 'click', () => {
            const open = creditsBox.hidden;
            creditsBox.hidden = !open;
            btnCredits.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
        // keys typed in the panel never reach the court's shooting keys
        on(panel, 'keydown', e => { if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') e.stopPropagation(); });
    }
    // the error box: keep playing on the plain court, or go back to 2D
    const errRow = el('span', 'h3-errrow'); const btnKeep = el('button', 'h3-btn', 'Keep playing'); btnKeep.type = 'button';
    const btnErrBack = el('button', 'h3-btn', 'Back to 2D'); btnErrBack.type = 'button';
    errRow.appendChild(btnKeep); errRow.appendChild(btnErrBack); errRow.hidden = true; load.appendChild(errRow);

    return {
        root, gl, hud, slots, panel,
        mount() {
            if (!ac) { ac = new AbortController(); wire(); on(btnKeep, 'click', () => { load.hidden = true; }); on(btnErrBack, 'click', () => { try { o.onBack && o.onBack(); } catch (e) {} }); }
            if (!root.parentNode) stage.appendChild(root);
            // the panel starts folded where it would cover the held ball (narrow or short screens)
            const small = root.clientWidth < 560 || root.clientHeight < 400;
            if (small !== panel.classList.contains('collapsed')) btnFold.click();
        },
        /** move a page element into a slot; restoreAll() puts it back where it was */
        adopt(node, slot) {
            if (!node || !slots[slot]) return;
            if (!adopted.some(a => a.node === node) && node.parentNode) {          // a marker holds its place in the page
                const mark = document.createComment('hoop3d'); node.parentNode.insertBefore(mark, node); adopted.push({ node, mark });
            }
            slots[slot].appendChild(node);
        },
        restoreAll() {
            for (const a of adopted) { if (a.mark.parentNode) { a.mark.parentNode.insertBefore(a.node, a.mark); a.mark.parentNode.removeChild(a.mark); } }
            adopted.length = 0;
        },
        setStats(text) { stats.textContent = text || ''; },
        toast(text, ms = 1400) {
            toastEl.textContent = text; toastEl.classList.add('on'); clearTimeout(toastTimer);
            toastTimer = setTimeout(() => toastEl.classList.remove('on'), ms);
        },
        get toastText() { return toastEl.classList.contains('on') ? toastEl.textContent : ''; },
        /** Phase 18: the neutral zone (CSS px in the screen) or null */
        setCancelZone(pt) {
            if (!pt) { cancelEl.classList.remove('on'); return; }
            cancelEl.style.left = pt.x + 'px'; cancelEl.style.top = pt.y + 'px'; cancelEl.classList.add('on');
        },
        get cancelZoneShown() { return cancelEl.classList.contains('on'); },
        setHint(text) { if (hint.textContent !== text) hint.textContent = text || ''; },
        get hintEl() { return hint; },
        get helpButton() { return btnHelp; },
        get creditsEl() { return creditsBox; },
        get creditsButton() { return btnCredits; },
        setLoading(state, text, frac) {
            load.hidden = !state; load.classList.toggle('err', state === 'error');
            loadTxt.textContent = text || ''; bar.hidden = state !== 'loading'; errRow.hidden = state !== 'error';
            barFill.style.width = Math.round(Math.max(0, Math.min(1, frac || 0)) * 100) + '%';
        },
        enterFullscreen, exitFullscreen,
        get fullscreen() { return fs === 'api' || fs === 'css' ? fs : null; },
        get fullscreenButton() { return btnFs; },
        get backButton() { return btnBack; },
        /** leave the page as it was: exit what this screen entered, put the page's controls back, remove the screen */
        unmount() {
            const was = fs;
            if (was === 'api' || was === 'pending') exitFullscreen();          // only what this screen entered
            if (fs) setFs(null);
            if (ac) ac.abort(); ac = null;
            this.restoreAll();
            if (root.parentNode) root.parentNode.removeChild(root);
        }
    };
}
