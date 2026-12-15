/* FunReminder Basketball V2 · immersive/touchControls.js (Phase 19). Touch equivalents of the desktop keys.
 *
 * A virtual stick (move the player; pushed past 85 % = sprint, like Shift) and a Shoot button (press and hold, let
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
 * @param {{ onShootDown: (t:number)=>void, onShootUp: (t:number)=>void, onShootCancel?: ()=>void }} o
 */
export function createTouchControls(root, o) {
    injectCss();
    const stick = document.createElement('div'); stick.className = 'h3-stick'; stick.id = 'hoopStick'; stick.setAttribute('aria-label', 'Move');
    const knob = document.createElement('i'); stick.appendChild(knob);
    const shoot = document.createElement('button'); shoot.type = 'button'; shoot.className = 'h3-shootbtn'; shoot.id = 'hoopShootBtn'; shoot.textContent = 'SHOOT';
    shoot.setAttribute('aria-label', 'Shoot: hold and let go in the green');
    stick.hidden = shoot.hidden = true;
    root.appendChild(stick); root.appendChild(shoot);
    const ac = new AbortController(), on = (t, ty, fn) => t.addEventListener(ty, fn, { signal: ac.signal, passive: false });
    const axis = { x: 0, y: 0, m: 0 };
    let stickId = null, shootId = null;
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
    on(shoot, 'pointerdown', e => {
        e.preventDefault(); e.stopPropagation(); if (shootId !== null) return;
        shootId = e.pointerId; try { shoot.setPointerCapture(e.pointerId); } catch (err) {}
        shoot.classList.add('down'); try { o.onShootDown(e.timeStamp); } catch (err) {}
    });
    const up = (e, cancel) => {
        if (e.pointerId !== shootId) return;
        shootId = null; shoot.classList.remove('down');
        try { if (cancel && o.onShootCancel) o.onShootCancel(); else o.onShootUp(e.timeStamp); } catch (err) {}
    };
    on(shoot, 'pointerup', e => up(e, false));
    on(shoot, 'pointercancel', e => up(e, true));
    on(shoot, 'lostpointercapture', e => up(e, false));
    on(shoot, 'contextmenu', e => e.preventDefault());
    return {
        stick, shootButton: shoot,
        /** the stick: x right, y DOWN (screen), m 0..1 */
        get axis() { return axis; },
        get pressed() { return shootId !== null; },
        setShown(onOff) { stick.hidden = shoot.hidden = !onOff; if (!onOff) { endStick(); if (shootId !== null) { shootId = null; shoot.classList.remove('down'); try { o.onShootCancel && o.onShootCancel(); } catch (err) {} } } },
        get shown() { return !stick.hidden; },
        /** keep them clear of the panel (px from the bottom) */
        setBottom(px) { const b = Math.max(12, Math.round(px)) + 'px'; stick.style.bottom = b; shoot.style.bottom = b; },
        reset() { endStick(); },
        dispose() { ac.abort(); stick.remove(); shoot.remove(); }
    };
}
