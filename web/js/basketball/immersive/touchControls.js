/* FunReminder Basketball V2 · immersive/touchControls.js (Phase 19). Touch equivalents of the desktop keys.
 *
 * A virtual stick (push past 85 % to sprint) and SHOOT / FADE buttons (press and hold, let
 * go in the green window, like Space). Shown only on touch screens; the court decides (and positions them clear of
 * the control panel). Pointer events with capture: a finger that slides off still lets go cleanly; a cancelled
 * pointer (a system gesture, an incoming call) ends the stick and the shot press without a release.
 */
const CSS = `
.hoop3d .h3-stick{position:absolute;left:16px;bottom:18px;width:116px;height:116px;border-radius:50%;z-index:5;touch-action:none;pointer-events:auto;
  background:radial-gradient(circle,rgba(255,255,255,.07),rgba(255,255,255,.02));border:1px solid rgba(255,255,255,.22)}
.hoop3d .h3-stick i{position:absolute;left:50%;top:50%;width:50px;height:50px;margin:-25px 0 0 -25px;border-radius:50%;background:rgba(255,255,255,.28);
  border:1px solid rgba(255,255,255,.45);will-change:transform}
.hoop3d .h3-shootbtn{position:absolute;right:18px;bottom:22px;width:88px;height:88px;border-radius:50%;z-index:5;touch-action:none;pointer-events:auto;
  background:rgba(255,122,47,.85);border:2px solid rgba(255,255,255,.5);color:#1a0d05;font:800 14px/1 system-ui,sans-serif;letter-spacing:.03em}
.hoop3d .h3-shootbtn.h3-fade{right:116px;width:66px;height:66px;background:rgba(255,209,120,.92)}
/* The court can be narrower than the viewport. Keep the centre clear of both buttons. */
@media (max-width:480px){.hoop3d .h3-shootbtn.h3-fade{right:28px;margin-bottom:96px}}
@container hoop-court (max-width:480px){.hoop3d .h3-shootbtn.h3-fade{right:28px;margin-bottom:96px}}
.hoop3d .h3-shootbtn.down{background:#ff9a5c;transform:scale(.96)}
.hoop3d .h3-stick[hidden],.hoop3d .h3-shootbtn[hidden]{display:none}
`;
function injectCss() {
    if (document.getElementById('hoop3d-touch-style')) return;
    const s = document.createElement('style'); s.id = 'hoop3d-touch-style'; s.textContent = CSS;
    document.head.appendChild(s);
}

/**
 * @param {HTMLElement} root
 * @param {{ onShootDown: (t:number, fade:boolean)=>boolean, onShootUp: (t:number)=>void, onShootCancel?: ()=>void }} o
 */
export function createTouchControls(root, o) {
    injectCss();
    const stick = document.createElement('div'); stick.className = 'h3-stick'; stick.id = 'hoopStick'; stick.setAttribute('aria-label', 'Move');
    const knob = document.createElement('i'); stick.appendChild(knob);
    const shoot = document.createElement('button'); shoot.type = 'button'; shoot.className = 'h3-shootbtn'; shoot.id = 'hoopShootBtn'; shoot.textContent = 'SHOOT';
    shoot.setAttribute('aria-label', 'Shoot: hold and let go in the green');
    const fade = shoot.cloneNode(false);
    fade.id = 'hoopFadeBtn'; fade.classList.add('h3-fade'); fade.textContent = 'FADE';
    fade.setAttribute('aria-label', 'Fadeaway: hold and let go in the green');
    stick.hidden = shoot.hidden = fade.hidden = true;
    root.append(stick, shoot, fade);
    const ac = new AbortController(), on = (t, ty, fn) => t.addEventListener(ty, fn, { signal: ac.signal, passive: false });
    const axis = { x: 0, y: 0, m: 0 };
    let stickId = null, shootId = null, active = null;
    function read(e) {
        const r = stick.getBoundingClientRect(), R = r.width / 2 - 8;
        let x = (e.clientX - r.left - r.width / 2) / R, y = (e.clientY - r.top - r.height / 2) / R;
        const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
        axis.x = x; axis.y = y; axis.m = Math.min(1, l);
        knob.style.transform = 'translate(' + (x * R * 0.72).toFixed(1) + 'px,' + (y * R * 0.72).toFixed(1) + 'px)';
    }
    function endStick() { stickId = null; axis.x = axis.y = axis.m = 0; knob.style.transform = ''; }
    on(stick, 'pointerdown', e => { e.preventDefault(); e.stopPropagation(); stickId = e.pointerId; try { stick.setPointerCapture(e.pointerId); } catch (err) {} read(e); });
    on(stick, 'pointermove', e => { if (e.pointerId === stickId) { e.preventDefault(); read(e); } });
    on(stick, 'pointerup', e => { if (e.pointerId === stickId) endStick(); });
    on(stick, 'pointercancel', e => { if (e.pointerId === stickId) endStick(); });
    on(stick, 'lostpointercapture', e => { if (e.pointerId === stickId) endStick(); });
    function finish(cancel, stamp) {
        if (!active) return;
        active.classList.remove('down'); active = null; shootId = null;
        if (cancel) o.onShootCancel?.();
        else o.onShootUp(stamp);
    }
    for (const button of [shoot, fade]) {
        on(button, 'pointerdown', e => {
            e.preventDefault(); e.stopPropagation();
            if (active || o.onShootDown(e.timeStamp, button === fade) === false) return;
            active = button; shootId = e.pointerId;
            try { button.setPointerCapture(shootId); } catch (err) {}
            button.classList.add('down');
        });
        const up = e => {
            if (button === active && e.pointerId === shootId) finish(e.type !== 'pointerup', e.timeStamp);
        };
        on(button, 'pointerup', up);
        on(button, 'pointercancel', up);
        on(button, 'lostpointercapture', up);
        on(button, 'contextmenu', e => e.preventDefault());
    }
    return {
        stick, shootButton: shoot, fadeButton: fade,
        /** the stick: x right, y DOWN (screen), m 0..1 */
        get axis() { return axis; },
        get pressed() { return shootId !== null; },
        setShown(onOff) { stick.hidden = shoot.hidden = fade.hidden = !onOff; if (!onOff) { endStick(); finish(true); } },
        get shown() { return !stick.hidden; },
        /** keep them clear of the panel (px from the bottom) */
        setBottom(px) { const b = Math.max(12, Math.round(px)) + 'px'; stick.style.bottom = shoot.style.bottom = fade.style.bottom = b; },
        reset() { endStick(); finish(true); },
        dispose() { ac.abort(); stick.remove(); shoot.remove(); fade.remove(); }
    };
}
