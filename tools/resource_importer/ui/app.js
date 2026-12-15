/* FunReminder Resource Importer · the editor (node board for commentary links + GIF background list).
 * Talks to server.py: GET /api/state, POST /api/upload, POST /api/save, GET /api/check, POST /api/test. */
import * as M from './model.js';

const $ = s => document.querySelector(s);
const KEY = window.FR_KEY;
const PORT_Y = 25;

const S = {
    lines: [], unreg: [], gifs: [], gifUnreg: [], ambients: [], checks: [], pillow: false, node: false, root: '',
    layout: { nodes: {}, view: { x: 0, y: 0, z: 1 } },
    sel: new Set(), selEdge: null, clip: null, undo: [], redo: [], dirty: false, filterCat: '', showImplicit: false, tab: 'com',
};

/* ------------------------------------------------------------------ helpers */
function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else if (k === 'text') e.textContent = v;
        else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
}
const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
let toastT = 0;
function toast(msg, bad = false) {
    const t = $('#toast'); t.textContent = msg; t.className = 'toast on' + (bad ? ' bad' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { t.className = 'toast'; }, bad ? 6000 : 3200);
}
function status(msg) { $('#status').textContent = msg; }
function dialog(title, body) {
    $('#dlgTitle').textContent = title;
    const b = $('#dlgBody'); b.replaceChildren(...(Array.isArray(body) ? body : [body]));
    const d = $('#dlg'); if (d.showModal) d.showModal(); else d.setAttribute('open', '');
}
async function api(path, opts = {}) {
    const r = await fetch(path, Object.assign({ cache: 'no-store' }, opts, opts.method === 'POST' ? { headers: Object.assign({ 'X-Key': KEY }, opts.headers || {}) } : {}));
    let j; try { j = await r.json(); } catch { j = { ok: false, error: 'Máy chủ trả lời không đọc được (' + r.status + ').' }; }
    if (!r.ok || j.ok === false) throw new Error(j.error || ('Lỗi ' + r.status));
    return j;
}
const upload = (file, kind, name) => api('/api/upload?kind=' + kind + '&name=' + encodeURIComponent(name || file.name), { method: 'POST', body: file });
const lineById = id => S.lines.find(l => l.id === id);
const audioUrl = l => l.src.startsWith('staged:') ? '/staged/' + l.src.slice(7) : '/web/assets/audio/commentary/' + encodeURIComponent(l.src.slice(5));

/* ------------------------------------------------------------------ history */
function snap() { return JSON.stringify({ lines: S.lines, gifs: S.gifs, nodes: S.layout.nodes }); }
function change(fn, { keepSel = true } = {}) {
    S.undo.push(snap()); if (S.undo.length > 150) S.undo.shift();
    S.redo = [];
    fn();
    if (!keepSel) S.sel.clear();
    setDirty(true); renderAll();
}
function restore(json) {
    const o = JSON.parse(json);
    S.lines = o.lines; S.gifs = o.gifs; S.layout.nodes = o.nodes;
    for (const id of [...S.sel]) if (!lineById(id)) S.sel.delete(id);
    S.selEdge = null; setDirty(true); renderAll();
}
function undo() { if (!S.undo.length) return; S.redo.push(snap()); restore(S.undo.pop()); toast('Đã hoàn tác.'); }
function redo() { if (!S.redo.length) return; S.undo.push(snap()); restore(S.redo.pop()); toast('Đã làm lại.'); }
function setDirty(v) { S.dirty = v; $('#dirty').hidden = !v; $('#btnUndo').disabled = !S.undo.length; $('#btnRedo').disabled = !S.redo.length; }

/* ------------------------------------------------------------------ load */
async function load(first = false) {
    status('Đang đọc project…');
    const st = await api('/api/state');
    S.root = st.root; S.pillow = st.pillow; S.node = st.node; S.checks = st.checks || [];
    S.lines = st.commentary.lines.map(l => Object.assign(l, { isNew: false }));
    S.unreg = st.commentary.unregistered;
    S.gifs = st.gifs.rows.map(r => Object.assign(r, { isNew: false }));
    S.gifUnreg = st.gifs.unregistered; S.ambients = st.gifs.ambients;
    S.layout = { nodes: (st.layout && st.layout.nodes) || {}, view: (st.layout && st.layout.view) || { x: 20, y: 10, z: 1 } };
    const fresh = Object.keys(S.layout.nodes).length === 0;
    S.undo = []; S.redo = []; S.sel.clear(); S.selEdge = null;
    const added = addInbox(st.inbox || []);
    renderAll();
    if (fresh) { layoutAll(); fit(); }
    for (const l of S.lines) if (!S.layout.nodes[l.id]) S.layout.nodes[l.id] = M.freeSpot(S.lines, S.layout, l);
    renderGraph();
    setDirty(added > 0);
    status('Project: ' + S.root + (S.pillow ? '' : '  ·  Chưa có Pillow: ảnh tĩnh GIF sẽ do trình duyệt tạo'));
    if (added) toast('Đã lấy ' + added + ' file từ thư mục resource-inbox. Bấm "Lưu vào project" để ghi.');
    if (first && S.checks.length) toast(S.checks.length + ' vấn đề trong project, bấm "Kiểm tra" để xem.', true);
}
/** files dropped into resource-inbox/ arrive already uploaded: add them as new items */
function addInbox(items) {
    let n = 0; const errs = [];
    for (const it of items) {
        if (it.error) { errs.push(it.name + ': ' + it.error); continue; }
        if (!it.token) continue;
        if (it.kind === 'commentary') { if (!S.lines.some(l => l.src === 'staged:' + it.token)) { newLine(it, it.name, false); n++; } }
        else if (!S.gifs.some(g => g.src === 'staged:' + it.token)) { newGif(it, false); n++; }
    }
    if (errs.length) setTimeout(() => dialog('Có file trong inbox không đọc được', el('ul', {}, errs.map(e => el('li', { text: e })))), 300);
    return n;
}

/* ------------------------------------------------------------------ commentary edits */
function newLine(info, fileName, select = true) {
    const g = info.guess || { trigger: 'score', categories: ['two'], delay: 'late' };
    const base = M.validId(info.id) ? info.id : 'comment';
    const id = M.uniqueId(base, S.lines.map(l => l.id).concat(S.unreg.map(n => n.replace(/\.wav$/i, ''))));
    const l = { id, trigger: g.trigger, categories: g.categories.slice(), delay: g.delay, group: id, version: null, next: [], enabled: true,
                duration: info.duration, src: 'staged:' + info.token, origId: null, exists: true, isNew: true, fromFile: fileName };
    S.lines.push(l);
    S.layout.nodes[id] = M.freeSpot(S.lines, S.layout, l);
    if (select) { S.sel.clear(); S.sel.add(id); }
    if (id !== base) toast('Đã có comment "' + base + '", file mới được đặt tên "' + id + '". Muốn thay âm thanh của comment cũ thì chọn nó rồi bấm "Thay file".');
    return l;
}
async function addWavFiles(files) {
    const wavs = [...files].filter(f => /\.wav$/i.test(f.name));
    if (!wavs.length) return toast('Chỉ nhận file .wav.', true);
    status('Đang tải ' + wavs.length + ' file…');
    const got = [];
    for (const f of wavs) {
        try { got.push([await upload(f, 'wav'), f.name]); } catch (e) { toast(f.name + ': ' + e.message, true); }
    }
    if (!got.length) return status('Không thêm được file nào.');
    change(() => { S.sel.clear(); for (const [info, name] of got) S.sel.add(newLine(info, name, false).id); });
    status('Đã thêm ' + got.length + ' comment. Kiểm tra loại cú ném ở khung bên phải rồi bấm Lưu.');
    if (S.tab !== 'com') showTab('com');
}
async function registerStray(name) {
    let g; try { g = await api('/api/guess?name=' + encodeURIComponent(name)); } catch { g = null; }
    change(() => {
        const base = name.replace(/\.wav$/i, '');
        const id = M.validId(base) ? base : M.uniqueId(base.replace(/[^A-Za-z0-9_\-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '') || 'comment', S.lines.map(l => l.id));
        S.unreg = S.unreg.filter(n => n !== name);
        const l = newLine({ id, guess: g, duration: null, token: '' }, name, true);
        l.src = 'disk:' + name;
    });
}
function setTrigger(l, t) {
    if (l.trigger === t) return;
    change(() => {
        l.trigger = t;
        if (t !== 'release') l.next = [];
        else for (const x of S.lines) x.next = x.next.filter(n => n !== l.id);
        if (t === 'air_ball' || t === 'miss') l.categories = M.CATS.slice();
    });
}
function renameLine(l, newId, input, errBox) {
    newId = newId.trim();
    if (newId === l.id) { errBox.textContent = ''; return; }
    const p = M.idProblem(newId, S.lines, l);
    if (p) { errBox.textContent = p; input.value = l.id; return; }
    const old = l.id;
    change(() => { M.rename(S.lines, S.layout, old, newId); if (S.sel.delete(old)) S.sel.add(newId); });
    toast('Đổi tên thành "' + newId + '". File .wav được đổi tên khi bấm Lưu.');
}
function deleteSelected() {
    if (S.selEdge) { const { from, to } = S.selEdge; change(() => { M.removeLink(S.lines, from, to); S.selEdge = null; }); toast('Đã xoá link.'); return; }
    const ids = [...S.sel].filter(lineById);
    if (!ids.length) return;
    const saved = ids.filter(id => !lineById(id).isNew).length;
    if (!confirm('Xoá ' + ids.length + ' comment: ' + ids.join(', ') + '?' + (saved ? '\nFile .wav cũ sẽ được chuyển vào .resource-trash khi bấm Lưu (không mất hẳn).' : ''))) return;
    change(() => { S.lines = M.removeLines(S.lines, S.layout, ids); }, { keepSel: false });
    toast('Đã xoá ' + ids.length + ' comment. Ctrl+Z để lấy lại.');
}
function copySel() {
    const src = S.lines.filter(l => S.sel.has(l.id));
    if (!src.length) return;
    S.clip = JSON.parse(JSON.stringify(src));
    toast('Đã copy ' + src.length + ' comment. Ctrl+V để dán.');
}
function paste(list = S.clip) {
    if (!list || !list.length) return toast('Chưa copy comment nào.');
    change(() => {
        const copies = M.duplicate(S.lines, S.layout, list, 40, 46);
        for (const c of copies) {
            c.exists = true; S.lines.push(c);
            if (!S.layout.nodes[c.id]) S.layout.nodes[c.id] = M.freeSpot(S.lines, S.layout, c);
        }
        S.sel = new Set(copies.map(c => c.id)); S.selEdge = null;
    });
    toast('Đã dán ' + list.length + ' comment (tên có đuôi _copy, đổi tên ở khung bên phải).');
}
function duplicateSel() { const src = S.lines.filter(l => S.sel.has(l.id)); if (src.length) paste(JSON.parse(JSON.stringify(src))); }
function link(fromId, toId) {
    const f = lineById(fromId), t = lineById(toId);
    const pair = M.orient(f, t);
    if (!pair) return toast('Link đi từ comment "Khi ném" sang một comment kết quả (Vào rổ / Air ball / Trượt).', true);
    if (pair[0].next.includes(pair[1].id)) return toast('Hai comment này đã được link.');
    const c = M.linkCheck(pair[0], pair[1]);
    if (!c.ok) return toast(c.why, true);
    change(() => M.addLink(S.lines, pair[0].id, pair[1].id));
    toast(c.warn ? 'Đã link, nhưng: ' + c.warn : 'Đã link ' + pair[0].id + ' → ' + pair[1].id + '.', !!c.warn);
}
async function replaceAudio(l, file) {
    try {
        const info = await upload(file, 'wav');
        change(() => { l.src = 'staged:' + info.token; l.duration = info.duration; l.exists = true; l.replaced = true; });
        toast('Đã thay âm thanh của "' + l.id + '". Bấm Lưu để ghi file.');
    } catch (e) { toast(e.message, true); }
}

/* ------------------------------------------------------------------ graph view */
const graph = $('#graph'), world = $('#world'), nodesBox = $('#nodes'), edges = $('#edges');
function applyView() { const v = S.layout.view; world.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`; }
function toWorld(cx, cy) { const r = graph.getBoundingClientRect(), v = S.layout.view; return { x: (cx - r.left - v.x) / v.z, y: (cy - r.top - v.y) / v.z }; }
function visible(l) { return !S.filterCat || l.categories.includes(S.filterCat); }
function heightOf(l) { const n = nodesBox.querySelector(`.node[data-id="${CSS.escape(l.id)}"]`); return (n && n.offsetHeight) || 78; }
function layoutAll() { S.layout.nodes = Object.assign({}, S.layout.nodes, M.autoLayout(S.lines, heightOf)); }
function fit() {
    const ps = S.lines.map(l => S.layout.nodes[l.id]).filter(Boolean);
    if (!ps.length) return;
    const r = graph.getBoundingClientRect();
    const minX = Math.min(...ps.map(p => p.x)), minY = Math.min(...ps.map(p => p.y));
    const maxX = Math.max(...ps.map(p => p.x)) + M.NODE_W, maxY = Math.max(...ps.map(p => p.y)) + 90;
    const z = Math.max(0.3, Math.min(1.2, Math.min((r.width - 40) / (maxX - minX || 1), (r.height - 50) / (maxY - minY || 1))));
    S.layout.view = { x: 20 - minX * z + Math.max(0, (r.width - 40 - (maxX - minX) * z) / 2), y: 16 - minY * z, z: +z.toFixed(3) };
    applyView();
}

function renderGraph() {
    applyView();
    nodesBox.replaceChildren();
    for (const l of S.lines) {
        const p = S.layout.nodes[l.id] || (S.layout.nodes[l.id] = M.freeSpot(S.lines, S.layout, l));
        const chips = [];
        if (l.trigger === 'release' || l.trigger === 'score') for (const c of l.categories) chips.push(el('span', { class: 'chip', text: M.CAT_LABEL[c] }));
        else chips.push(el('span', { class: 'chip', text: 'mọi cú' }));
        if (!l.categories.length) chips.push(el('span', { class: 'chip err', text: 'chưa chọn cú' }));
        chips.push(el('span', { class: 'chip ' + (l.delay === 'now' ? 'now' : 'trig'), text: l.delay === 'now' ? 'ngay' : 'trễ' }));
        if (l.isNew || l.replaced) chips.push(el('span', { class: 'chip new', text: l.isNew ? 'MỚI' : 'file mới' }));
        if (l.enabled === false) chips.push(el('span', { class: 'chip off', text: 'tắt' }));
        if (l.exists === false && !l.src.startsWith('staged:')) chips.push(el('span', { class: 'chip err', text: 'thiếu file' }));
        if (l.next.length) chips.push(el('span', { class: 'chip trig', text: l.next.length + ' link' }));
        const n = el('div', {
            class: ['node', l.trigger, S.sel.has(l.id) && 'sel', !visible(l) && 'dim', l.enabled === false && 'disabled'].filter(Boolean).join(' '),
            'data-id': l.id, style: `left:${p.x}px;top:${p.y}px`, title: M.explain(S.lines, l),
        },
            el('div', { class: 'hd' },
                el('span', { class: 'name', text: l.id }),
                el('span', { class: 'chip trig', text: M.TRIG_LABEL[l.trigger] }),
                el('button', { class: 'play', title: 'Nghe thử', 'data-play': '1', text: '▶' })),
            el('div', { class: 'bd' }, chips),
            l.trigger === 'release' ? el('div', { class: 'port out', 'data-port': 'out', title: 'Kéo sang comment kết quả để link' })
                : el('div', { class: 'port in', 'data-port': 'in', title: 'Kéo sang comment "Khi ném" để link' }));
        nodesBox.append(n);
    }
    renderEdges();
}
function portPos(l, side) { const p = S.layout.nodes[l.id] || { x: 0, y: 0 }; return side === 'out' ? { x: p.x + M.NODE_W + 1, y: p.y + PORT_Y } : { x: p.x - 1, y: p.y + PORT_Y }; }
function curve(a, b) { const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; }
function renderEdges(temp) {
    edges.replaceChildren();
    const implicitFor = S.showImplicit ? S.lines.filter(l => l.trigger === 'release') : S.lines.filter(l => S.sel.size === 1 && S.sel.has(l.id));
    for (const l of implicitFor) {
        for (const r of M.implicitPartners(S.lines, l)) {
            const [rel, res] = l.trigger === 'release' ? [l, r] : [r, l];
            if (rel.next.includes(res.id)) continue;
            edges.append(svgEl('path', { class: 'auto' + (visible(rel) && visible(res) ? '' : ' dim'), d: curve(portPos(rel, 'out'), portPos(res, 'in')) }));
        }
    }
    for (const l of S.lines) {
        if (l.trigger !== 'release') continue;
        for (const id of l.next) {
            const t = lineById(id);
            if (!t) continue;
            const c = M.linkCheck(l, t);
            const sel = S.selEdge && S.selEdge.from === l.id && S.selEdge.to === id;
            const d = curve(portPos(l, 'out'), portPos(t, 'in'));
            const dim = !(visible(l) && visible(t));
            edges.append(svgEl('path', { class: ['ln', t.trigger, c.warn && 'bad', sel && 'sel', dim && 'dim'].filter(Boolean).join(' '), d }));
            const hit = svgEl('path', { class: 'hit', d, 'data-from': l.id, 'data-to': id });
            const tt = svgEl('title', {}); tt.textContent = l.id + ' → ' + id + (c.warn ? '\n' + c.warn : '') + '\nBấm để chọn, Delete để xoá link.';
            hit.append(tt); edges.append(hit);
        }
    }
    if (temp) edges.append(svgEl('path', { class: 'temp', d: curve(temp.a, temp.b) }));
}

/* graph interaction: pan, zoom, move nodes, drag links, select */
let drag = null;
graph.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    const port = e.target.closest('[data-port]'), node = e.target.closest('.node'), hit = e.target.closest('.hit');
    if (e.target.closest('[data-play]')) return;
    graph.focus({ preventScroll: true });
    if (hit) {
        S.selEdge = { from: hit.dataset.from, to: hit.dataset.to }; S.sel.clear(); renderAll(); return;
    }
    if (port && node) {
        const l = lineById(node.dataset.id);
        drag = { kind: 'link', id: l.id, side: port.dataset.port, a: portPos(l, port.dataset.port) };
        graph.setPointerCapture(e.pointerId); e.preventDefault(); return;
    }
    if (node && e.button === 0) {
        const id = node.dataset.id;
        S.selEdge = null;
        if (e.shiftKey || e.ctrlKey || e.metaKey) { S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); renderAll(); return; }
        if (!S.sel.has(id)) { S.sel.clear(); S.sel.add(id); renderAll(); }
        if (!e.target.closest('.hd')) return;
        const w = toWorld(e.clientX, e.clientY);
        drag = { kind: 'move', start: w, before: snap(), moved: false, orig: [...S.sel].map(i => [i, Object.assign({}, S.layout.nodes[i])]) };
        graph.setPointerCapture(e.pointerId); e.preventDefault(); return;
    }
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: S.layout.view.x, vy: S.layout.view.y, moved: false };
    graph.classList.add('panning'); graph.setPointerCapture(e.pointerId);
});
graph.addEventListener('pointermove', e => {
    if (!drag) return;
    if (drag.kind === 'pan') {
        const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        S.layout.view.x = drag.vx + dx; S.layout.view.y = drag.vy + dy; applyView();
    } else if (drag.kind === 'move') {
        const w = toWorld(e.clientX, e.clientY), dx = w.x - drag.start.x, dy = w.y - drag.start.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        for (const [id, p] of drag.orig) {
            S.layout.nodes[id] = { x: Math.round(p.x + dx), y: Math.round(p.y + dy) };
            const n = nodesBox.querySelector(`.node[data-id="${CSS.escape(id)}"]`);
            if (n) { n.style.left = S.layout.nodes[id].x + 'px'; n.style.top = S.layout.nodes[id].y + 'px'; }
        }
        renderEdges();
    } else if (drag.kind === 'link') {
        const b = toWorld(e.clientX, e.clientY);
        renderEdges(drag.side === 'out' ? { a: drag.a, b } : { a: b, b: drag.a });
        for (const n of nodesBox.querySelectorAll('.node.target')) n.classList.remove('target');
        const over = document.elementFromPoint(e.clientX, e.clientY);
        const tn = over && over.closest && over.closest('.node');
        if (tn && tn.dataset.id !== drag.id && M.orient(lineById(drag.id), lineById(tn.dataset.id))) tn.classList.add('target');
    }
});
function endDrag(e) {
    if (!drag) return;
    const d = drag; drag = null;
    graph.classList.remove('panning');
    if (d.kind === 'pan' && !d.moved) { if (S.sel.size || S.selEdge) { S.sel.clear(); S.selEdge = null; renderAll(); } }
    else if (d.kind === 'move' && d.moved) { S.undo.push(d.before); S.redo = []; setDirty(true); }
    else if (d.kind === 'link') {
        const over = e && document.elementFromPoint(e.clientX, e.clientY);
        const tn = over && over.closest && over.closest('.node');
        if (tn && tn.dataset.id !== d.id) link(d.id, tn.dataset.id); else renderEdges();
    }
}
graph.addEventListener('pointerup', endDrag);
graph.addEventListener('pointercancel', () => endDrag(null));
graph.addEventListener('wheel', e => {
    e.preventDefault();
    const v = S.layout.view, r = graph.getBoundingClientRect();
    if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        const z = Math.max(0.25, Math.min(2.2, v.z * Math.exp(-e.deltaY * 0.0015)));
        const cx = e.clientX - r.left, cy = e.clientY - r.top;
        v.x = cx - (cx - v.x) * (z / v.z); v.y = cy - (cy - v.y) * (z / v.z); v.z = z;
    } else { v.x -= e.deltaX; }
    applyView();
}, { passive: false });
graph.addEventListener('click', e => {
    const b = e.target.closest('[data-play]');
    if (b) { const l = lineById(b.closest('.node').dataset.id); play(l); }
});
graph.addEventListener('dblclick', e => {
    const n = e.target.closest('.node');
    if (n) { const i = $('#inspector input[name=id]'); if (i) { i.focus(); i.select(); } }
});
let player = null;
function play(l) {
    if (player) { player.pause(); player = null; }
    player = new Audio(audioUrl(l));
    player.play().catch(() => toast('Không phát được ' + l.id + (l.exists === false ? ' (thiếu file).' : '.'), true));
}

/* ------------------------------------------------------------------ inspector */
function renderInspector() {
    const box = $('#inspector'); box.replaceChildren();
    if (S.selEdge) {
        const { from, to } = S.selEdge, f = lineById(from), t = lineById(to);
        const c = f && t ? M.linkCheck(f, t) : { warn: 'comment không còn' };
        box.append(el('h3', { text: 'Link' }),
            el('div', { class: 'explain', text: 'Khi ' + from + ' vừa được nói lúc ném, nếu bóng có kết quả "' + (t ? M.TRIG_LABEL[t.trigger] : '?') + '" thì comment kết quả được chọn trong các comment được link (ở đây có ' + to + '). Nếu không comment link nào hợp với cú ném, game chọn như bình thường.' }),
            c.warn ? el('p', { class: 'warn', text: c.warn }) : null,
            el('div', { class: 'btns' }, el('button', { class: 'danger', onclick: deleteSelected, text: 'Xoá link (Delete)' })));
        return;
    }
    const sel = S.lines.filter(l => S.sel.has(l.id));
    if (sel.length > 1) {
        box.append(el('h3', { text: sel.length + ' comment đang chọn' }), el('p', { class: 'stats', text: sel.map(l => l.id).join(', ') }),
            el('div', { class: 'btns' },
                el('button', { onclick: copySel, text: 'Copy (Ctrl+C)' }), el('button', { onclick: duplicateSel, text: 'Nhân bản (Ctrl+D)' }),
                el('button', { class: 'danger', onclick: deleteSelected, text: 'Xoá (Delete)' })),
            el('p', { class: 'stats', text: 'Shift + bấm để chọn thêm hoặc bỏ chọn.' }));
        return;
    }
    if (sel.length === 1) return box.append(...lineInspector(sel[0]));
    box.append(...overview());
}
function lineInspector(l) {
    const out = [];
    const err = el('div', { class: 'err' });
    const idIn = el('input', { type: 'text', name: 'id', value: l.id, spellcheck: 'false' });
    idIn.addEventListener('change', () => renameLine(l, idIn.value, idIn, err));
    idIn.addEventListener('keydown', e => { if (e.key === 'Enter') idIn.blur(); if (e.key === 'Escape') { idIn.value = l.id; idIn.blur(); } });
    out.push(el('h3', { text: 'Comment' }), el('div', { class: 'row' }, el('label', { text: 'Tên (cũng là tên file .wav)' }), idIn, err));

    const trig = el('select', { 'aria-label': 'Khi nào nói' }, M.TRIGGERS.map(t => el('option', { value: t, selected: t === l.trigger, text: M.TRIG_LABEL[t] })));
    trig.addEventListener('change', () => setTrigger(l, trig.value));
    out.push(el('div', { class: 'row' }, el('label', { text: 'Khi nào nói' }), trig));

    const catsOn = l.trigger === 'release' || l.trigger === 'score';
    out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: catsOn ? 'Loại cú ném' : 'Loại cú ném (Air ball và Trượt dùng cho mọi cú)' }),
        el('div', { class: 'cats' }, M.CATS.map(c => {
            const cb = el('input', { type: 'checkbox', checked: l.categories.includes(c), disabled: !catsOn });
            cb.addEventListener('change', () => change(() => {
                l.categories = cb.checked ? M.CATS.filter(x => x === c || l.categories.includes(x)) : l.categories.filter(x => x !== c);
            }));
            return el('label', {}, cb, M.CAT_LABEL[c]);
        }))));

    const delay = el('select', {}, el('option', { value: 'late', selected: l.delay !== 'now', text: 'Trễ một chút (0.15–0.25 s)' }), el('option', { value: 'now', selected: l.delay === 'now', text: 'Ngay lập tức' }));
    delay.addEventListener('change', () => change(() => { l.delay = delay.value; }));
    const en = el('input', { type: 'checkbox', checked: l.enabled !== false });
    en.addEventListener('change', () => change(() => { l.enabled = en.checked; }));
    out.push(el('div', { class: 'row' }, el('label', { text: 'Thời điểm' }), delay),
        el('div', { class: 'row' }, el('label', { class: 'chk' }, en, ' Đang bật (bỏ chọn để game không dùng, file vẫn giữ)')));

    const au = el('audio', { controls: true, preload: 'none', src: audioUrl(l) });
    const rep = el('input', { type: 'file', accept: '.wav,audio/wav', hidden: true });
    rep.addEventListener('change', () => { if (rep.files[0]) replaceAudio(l, rep.files[0]); });
    out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: 'Âm thanh' + (l.duration ? ' · ' + (+l.duration).toFixed(2) + ' s' : '') }), au,
        el('div', { class: 'btns', style: 'margin-top:6px' }, el('label', { class: 'btn' }, rep, 'Thay file .wav…')),
        l.src.startsWith('disk:') && l.src.slice(5) !== l.id + '.wav' ? el('p', { class: 'warn', text: 'Khi lưu, file ' + l.src.slice(5) + ' sẽ thành ' + l.id + '.wav.' } ) : null,
        l.exists === false && !l.src.startsWith('staged:') ? el('p', { class: 'warn', text: 'Không thấy file trên đĩa. Bấm "Thay file" để chọn file, hoặc xoá comment này.' }) : null));

    out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: 'Game sẽ dùng comment này thế nào' }), el('div', { class: 'explain', text: M.explain(S.lines, l) })));
    out.push(...linkEditor(l));

    const grp = el('input', { type: 'text', value: l.group || l.id, spellcheck: 'false' });
    grp.addEventListener('change', () => change(() => { l.group = grp.value.trim() || l.id; }));
    const ver = el('input', { type: 'number', min: '1', step: '1', value: l.version || '', style: 'width:90px' });
    ver.addEventListener('change', () => change(() => { l.version = ver.value ? Math.max(1, Math.round(+ver.value)) : null; }));
    out.push(el('details', { class: 'row' }, el('summary', { text: 'Nâng cao: nhóm phiên bản' }),
        el('p', { class: 'stats', text: 'Các comment cùng "nhóm" là các phiên bản của một câu (ví dụ when_throw_2 và when_throw_2_v2). Chỉ để ghi chú, không ảnh hưởng cách chọn.' }),
        el('div', { class: 'row' }, el('label', { text: 'Nhóm' }), grp), el('div', { class: 'row' }, el('label', { text: 'Phiên bản số' }), ver)));

    out.push(el('div', { class: 'btns', style: 'margin-top:14px' },
        el('button', { onclick: copySel, text: 'Copy' }), el('button', { onclick: duplicateSel, text: 'Nhân bản' }),
        el('button', { class: 'danger', onclick: deleteSelected, text: 'Xoá comment' })));
    return out;
}
function linkEditor(l) {
    const out = [];
    if (l.trigger === 'release') {
        const items = l.next.map(id => {
            const t = lineById(id), c = t ? M.linkCheck(l, t) : { warn: 'comment không còn' };
            return el('li', {}, el('span', { text: '→ ' + id + (t ? ' (' + M.TRIG_LABEL[t.trigger] + ')' : '') }), c.warn ? el('span', { class: 'warn', title: c.warn, text: '⚠' }) : null,
                el('button', { class: 'small', onclick: () => change(() => M.removeLink(S.lines, l.id, id)), text: 'Bỏ' }));
        });
        const cand = S.lines.filter(r => r.trigger !== 'release' && !l.next.includes(r.id));
        const add = el('select', {}, el('option', { value: '', text: '+ Link tới comment kết quả…' }),
            M.RESULT.map(t => { const g = cand.filter(r => r.trigger === t); return g.length ? el('optgroup', { label: M.TRIG_LABEL[t] }, g.map(r => el('option', { value: r.id, text: r.id + (r.trigger === 'score' && !M.shared(l, r) ? ' (khác loại cú)' : '') }))) : null; }));
        add.addEventListener('change', () => { if (add.value) link(l.id, add.value); });
        out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: 'Link tới kết quả (' + l.next.length + ')' }),
            items.length ? el('ul', { class: 'links' }, items) : el('p', { class: 'stats', text: 'Chưa có link: kết quả được chọn ngẫu nhiên theo loại cú ném.' }), add));
    } else {
        const from = S.lines.filter(r => r.trigger === 'release' && r.next.includes(l.id));
        const items = from.map(r => el('li', {}, el('span', { text: '← ' + r.id }), el('button', { class: 'small', onclick: () => change(() => M.removeLink(S.lines, r.id, l.id)), text: 'Bỏ' })));
        const cand = S.lines.filter(r => r.trigger === 'release' && !r.next.includes(l.id));
        const add = el('select', {}, el('option', { value: '', text: '+ Link từ comment "Khi ném"…' }), cand.map(r => el('option', { value: r.id, text: r.id + (l.trigger === 'score' && !M.shared(l, r) ? ' (khác loại cú)' : '') })));
        add.addEventListener('change', () => { if (add.value) link(add.value, l.id); });
        out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: 'Được link từ (' + from.length + ')' }),
            items.length ? el('ul', { class: 'links' }, items) : el('p', { class: 'stats', text: 'Chưa có comment "Khi ném" nào link tới đây.' }), add));
    }
    return out;
}
function overview() {
    const out = [el('h3', { text: 'Tổng quan' })];
    const count = t => S.lines.filter(l => l.trigger === t).length;
    const links = S.lines.reduce((n, l) => n + l.next.length, 0);
    out.push(el('p', { class: 'stats', text: S.lines.length + ' comment: ' + M.TRIGGERS.map(t => count(t) + ' ' + M.TRIG_LABEL[t]).join(', ') + '. ' + links + ' link.' }));
    out.push(el('div', { class: 'explain' },
        'Mỗi lần ném, game nói tối đa 2 câu: một câu "Khi ném" và một câu kết quả. ',
        'Nếu câu "Khi ném" đã nói có link, câu kết quả được chọn trong các câu được link mà hợp với cú ném; không có cái nào hợp thì chọn ngẫu nhiên như bình thường. ',
        'Đường nét đứt mờ là các cặp game có thể tự ghép (bật "Hiện mọi cặp tự động" để xem hết).'));
    if (S.unreg.length) out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: 'File .wav trong thư mục commentary chưa có trong bảng' }),
        el('ul', { class: 'links' }, S.unreg.map(n => el('li', {}, el('span', { text: n }), el('button', { class: 'small', onclick: () => registerStray(n), text: 'Thêm vào bảng' }))))));
    const pr = M.problems(S.lines);
    out.push(el('div', { class: 'row' }, el('span', { class: 'lab', text: pr.length ? 'Cần xem lại (' + pr.length + ')' : 'Không thấy vấn đề nào trong bảng comment.' }),
        pr.length ? el('ul', { class: 'problems' }, pr.map(p => el('li', { text: p }))) : null));
    out.push(el('p', { class: 'stats', text: 'Phím tắt: Ctrl+C / Ctrl+V copy dán, Ctrl+D nhân bản, Delete xoá, Ctrl+Z / Ctrl+Y hoàn tác, Ctrl+S lưu. Cuộn chuột để phóng to, kéo nền để di chuyển.' }));
    return out;
}

/* ------------------------------------------------------------------ GIF tab */
function cleanStem(name) { return (name.replace(/\.gif$/i, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'background').slice(0, 70); }
function prettyName(stem) { const s = stem.replace(/^ascii-rest-/, '').replace(/[-_]/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : 'Background'; }
function freeStem(stem) {
    const ids = new Set(S.gifs.map(g => g.id)), files = new Set(S.gifs.map(g => g.file.toLowerCase()).concat(S.gifUnreg.map(n => n.toLowerCase())));
    let s = stem, n = 2;
    while (ids.has('bg-' + s) || files.has(s + '.gif')) s = stem + '-' + n++;
    return s;
}
function newGif(info, select = true) {
    const stem = freeStem(info.stem || cleanStem(info.name || 'background'));
    const name = prettyName(stem);
    const g = { id: 'bg-' + stem, name, blurb: name, file: stem + '.gif', poster: stem + '.png', ambient: info.ambient || 'brown', origId: null,
                src: 'staged:' + info.token, thumbSrc: 'auto', isNew: true, gifExists: true, thumbExists: false, width: info.width, height: info.height };
    S.gifs.push(g);
    if (!S.pillow) makeStill(g, '/staged/' + info.token);
    return g;
}
async function addGifFiles(files) {
    const gifs = [...files].filter(f => /\.gif$/i.test(f.name));
    if (!gifs.length) return toast('Chỉ nhận file .gif.', true);
    status('Đang tải ' + gifs.length + ' GIF…');
    const got = [];
    for (const f of gifs) { try { got.push(await upload(f, 'gif')); } catch (e) { toast(f.name + ': ' + e.message, true); } }
    if (!got.length) return status('Không thêm được GIF nào.');
    change(() => { for (const info of got) newGif(info); });
    status('Đã thêm ' + got.length + ' nền GIF (cuối danh sách). Sửa tên, mô tả, âm nền rồi bấm Lưu.');
    if (S.tab !== 'gif') showTab('gif');
}
function registerGif(name) {
    change(() => {
        const stem = cleanStem(name);
        let s = stem, n = 2; while (S.gifs.some(g => g.id === 'bg-' + s)) s = stem + '-' + n++;
        const nm = prettyName(s);
        const g = { id: 'bg-' + s, name: nm, blurb: nm, file: name, poster: name.replace(/\.gif$/i, '').replace(/ /g, '-').replace(/[()]/g, '') + '.png',
                    ambient: guessAmbient(s), origId: null, src: 'disk', thumbSrc: 'auto', isNew: true, gifExists: true, thumbExists: false };
        S.gifs.push(g); S.gifUnreg = S.gifUnreg.filter(x => x !== name);
        if (!S.pillow) makeStill(g, '/web/ASCII/' + encodeURIComponent(name));
    });
}
function guessAmbient(s) {
    const T = [[['rain', 'neon', 'cyber', 'tokyo', 'storm'], 'rain'], [['ocean', 'sea', 'beach', 'harbour', 'harbor', 'lake', 'river', 'bay', 'ghat', 'marine', 'wave'], 'ocean'],
               [['night', 'dusk', 'camp', 'star', 'firefl'], 'crickets'], [['forest', 'meadow', 'valley', 'garden', 'field', 'dawn', 'spring'], 'meadow'],
               [['desert', 'snow', 'alp', 'mountain', 'wind', 'cloud', 'aurora'], 'wind']];
    for (const [w, a] of T) if (w.some(x => s.includes(x))) return a;
    return 'brown';
}
/** the still (first frame, 400 px wide) made in the browser when Python has no Pillow */
function makeStill(g, url) {
    const img = new Image();
    img.onload = () => {
        try {
            const w = 400, h = Math.max(1, Math.round(400 * img.naturalHeight / img.naturalWidth));
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            c.getContext('2d').drawImage(img, 0, 0, w, h);
            c.toBlob(async b => {
                if (!b) return;
                try {
                    const info = await upload(b, 'thumb', g.poster);
                    g.thumbSrc = 'staged:' + info.token; g.thumbUrl = '/staged/' + info.token; renderGifs();
                } catch (e) { toast('Ảnh tĩnh ' + g.file + ': ' + e.message, true); }
            }, 'image/png');
        } catch (e) { toast('Không tạo được ảnh tĩnh cho ' + g.file + '.', true); }
    };
    img.onerror = () => toast('Trình duyệt không đọc được ' + g.file + '.', true);
    img.src = url;
}
function gifUrl(g) { return g.src && g.src.startsWith('staged:') ? '/staged/' + g.src.slice(7) : '/web/ASCII/' + encodeURIComponent(g.file); }
function stillUrl(g) { return g.thumbUrl || (g.thumbExists ? '/web/ASCII/thumbs/' + encodeURIComponent(g.poster) : null); }
function renderGifs() {
    const un = $('#gifUnreg'); un.replaceChildren();
    if (S.gifUnreg.length) un.append(el('div', { class: 'box' }, el('b', { text: 'GIF đã có trong web/ASCII nhưng chưa có trong danh sách nền:' }),
        el('ul', {}, S.gifUnreg.map(n => el('li', {}, n + ' ', el('button', { class: 'small', onclick: () => registerGif(n), text: 'Thêm vào danh sách' }))))));
    const grid = $('#gifGrid'); grid.replaceChildren();
    S.gifs.forEach((g, i) => {
        const still = stillUrl(g);
        const pic = el('div', { class: 'pic', style: 'background-image:url("' + (still || (g.gifExists ? gifUrl(g) : '')) + '")', title: 'Bấm để xem GIF chạy' },
            el('div', { class: 'badges' }, g.isNew ? el('span', { class: 'chip new', text: 'MỚI' }) : null,
                !g.gifExists ? el('span', { class: 'chip err', text: 'thiếu file GIF' }) : null,
                !still && !g.isNew ? el('span', { class: 'chip err', text: 'thiếu ảnh tĩnh' }) : null,
                g.isNew && !still ? el('span', { class: 'chip off', text: S.pillow ? 'ảnh tĩnh tạo khi lưu' : 'đang tạo ảnh tĩnh' }) : null),
            el('span', { class: 'num', text: '#' + (i + 1) }));
        let live = false;
        pic.addEventListener('click', () => { if (!g.gifExists) return; live = !live; pic.style.backgroundImage = 'url("' + (live || !still ? gifUrl(g) : still) + '")'; });
        const txt = (k, label) => { const i2 = el('input', { type: 'text', value: g[k] || '' }); i2.addEventListener('change', () => change(() => { g[k] = i2.value.trim(); })); return [el('label', { text: label }), i2]; };
        const amb = el('select', {}, S.ambients.map(a => el('option', { value: a, selected: a === g.ambient, text: a })));
        amb.addEventListener('change', () => change(() => { g.ambient = amb.value; }));
        let idField;
        if (g.origId) idField = el('code', { title: 'Id cũ giữ nguyên vì app đã lưu lựa chọn nền theo id', text: g.id });
        else {
            idField = el('input', { type: 'text', value: g.id, spellcheck: 'false' });
            idField.addEventListener('change', () => {
                const v = idField.value.trim().toLowerCase();
                if (!/^bg-[a-z0-9][a-z0-9-]{0,80}$/.test(v)) { toast('Id dạng bg-ten-nen (chữ thường, số, gạch ngang).', true); idField.value = g.id; return; }
                if (S.gifs.some(x => x !== g && x.id === v)) { toast('Đã có nền id ' + v + '.', true); idField.value = g.id; return; }
                change(() => { g.id = v; if (g.src !== 'disk') { g.file = v.slice(3) + '.gif'; g.poster = v.slice(3) + '.png'; } });
            });
        }
        const stillBtn = !still && g.gifExists && !S.pillow && !g.isNew ? el('button', { class: 'small', onclick: () => { makeStill(g, gifUrl(g)); g.thumbSrc = 'auto'; setDirty(true); }, text: 'Tạo ảnh tĩnh' }) : null;
        grid.append(el('div', { class: 'card' }, pic,
            el('div', { class: 'f' }, ...txt('name', 'Tên'), ...txt('blurb', 'Mô tả'), el('label', { text: 'Âm nền' }), amb, el('label', { text: 'Id' }), idField,
                el('label', { text: 'File' }), el('code', { title: 'web/ASCII/' + g.file, text: g.file + (g.bytes ? ' · ' + (g.bytes / 1048576).toFixed(1) + ' MB' : '') })),
            el('div', { class: 'act' },
                el('button', { class: 'small', disabled: i === 0, onclick: () => change(() => { S.gifs.splice(i - 1, 0, S.gifs.splice(i, 1)[0]); }), text: '↑ Lên' }),
                el('button', { class: 'small', disabled: i === S.gifs.length - 1, onclick: () => change(() => { S.gifs.splice(i + 1, 0, S.gifs.splice(i, 1)[0]); }), text: '↓ Xuống' }),
                stillBtn,
                el('button', { class: 'small danger', onclick: () => { if (confirm('Bỏ nền "' + g.name + '" khỏi danh sách?' + (g.origId ? '\nFile GIF và ảnh tĩnh sẽ chuyển vào .resource-trash khi bấm Lưu.' : ''))) change(() => { S.gifs.splice(i, 1); }); }, text: 'Xoá' }))));
    });
}

/* ------------------------------------------------------------------ save, check, tests */
async function save() {
    const bad = S.lines.filter(l => !M.validId(l.id) || !l.categories.length);
    if (bad.length) { showTab('com'); S.sel = new Set([bad[0].id]); renderAll(); return toast('Comment "' + bad[0].id + '" chưa hợp lệ (tên hoặc loại cú ném).', true); }
    const pending = S.gifs.filter(g => g.isNew && !S.pillow && !String(g.thumbSrc).startsWith('staged:'));
    if (pending.length && !confirm(pending.length + ' nền GIF chưa có ảnh tĩnh (trình duyệt chưa tạo xong). Vẫn lưu? Có thể chạy lại tool sau để tạo.')) return;
    const payload = {
        commentary: { lines: M.payloadLines(S.lines) },
        gifs: { rows: S.gifs.map(g => ({ id: g.id, name: g.name, blurb: g.blurb, file: g.file, poster: g.poster, ambient: g.ambient, origId: g.origId, src: g.src, thumbSrc: g.thumbSrc })) },
        layout: { nodes: Object.fromEntries(S.lines.map(l => [l.id, S.layout.nodes[l.id]]).filter(x => x[1])), view: S.layout.view },
    };
    $('#btnSave').disabled = true; status('Đang lưu…');
    try {
        const r = await api('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        setDirty(false);
        const ch = r.changed.filter(p => !p.startsWith('.resource-trash/'));
        dialog(ch.length ? 'Đã lưu vào project' : 'Không có gì thay đổi', [
            ch.length ? el('p', {}, 'Các file đã thay đổi. Chỉ cần chạy ', el('code', { text: 'git add -A' }), ', commit rồi push:') : el('p', { text: 'Mọi file đã giống hệt trước.' }),
            ch.length ? el('ul', {}, ch.map(p => el('li', {}, el('code', { text: p })))) : null,
            r.trashed.length ? el('p', { text: r.trashed.length + ' file cũ được chuyển vào ' + r.trashDir + ' (không bị xoá hẳn, thư mục này không lên GitHub).' }) : null,
            r.checks.length ? el('div', {}, el('p', { class: 'warn', text: 'Kiểm tra còn ' + r.checks.length + ' vấn đề:' }), el('ul', {}, r.checks.map(c => el('li', { text: c })))) : el('p', { text: 'Kiểm tra: mọi file game cần đều đúng chỗ.' }),
        ]);
        await load();
    } catch (e) { toast('Chưa lưu được: ' + e.message, true); status('Lưu lỗi: ' + e.message); }
    finally { $('#btnSave').disabled = false; }
}
async function check() {
    try {
        const r = await api('/api/check');
        const pr = M.problems(S.lines);
        dialog('Kiểm tra', [
            el('p', { text: S.dirty ? 'Kết quả theo các file trên đĩa (chưa tính thay đổi chưa lưu).' : 'Kết quả theo các file trên đĩa.' }),
            r.checks.length ? el('ul', {}, r.checks.map(c => el('li', { text: c }))) : el('p', { text: 'Mọi file game cần đều đúng chỗ.' }),
            pr.length ? el('div', {}, el('p', { text: 'Trong bảng comment đang sửa:' }), el('ul', {}, pr.map(p => el('li', { text: p })))) : null,
        ]);
    } catch (e) { toast(e.message, true); }
}
async function runTests() {
    if (!S.node) return dialog('Chạy test', el('p', { text: 'Máy chưa có Node.js nên không chạy test được. Cài Node 22 trở lên rồi mở lại tool.' }));
    if (S.dirty) toast('Test chạy trên file đã lưu. Bấm Lưu trước nếu muốn test thay đổi mới.');
    $('#btnTest').disabled = true; status('Đang chạy test…');
    try {
        const r = await api('/api/test', { method: 'POST' }).catch(e => ({ ok: false, output: e.message }));
        dialog(r.ok ? 'Test đều qua' : 'Có test lỗi', [
            r.summary ? el('p', { text: r.summary.join('  ·  ').replace(/# /g, '') }) : null,
            r.fails && r.fails.length ? el('ul', {}, r.fails.map(f => el('li', { text: f }))) : null,
            el('details', {}, el('summary', { text: 'Chi tiết' }), el('pre', { text: r.output || '' })),
        ]);
        status(r.ok ? 'Test đều qua.' : 'Có test lỗi.');
    } finally { $('#btnTest').disabled = false; }
}

/* ------------------------------------------------------------------ wiring */
function renderAll() { renderGraph(); renderInspector(); renderGifs(); setDirty(S.dirty); }
function showTab(t) {
    S.tab = t;
    $('#tabCom').classList.toggle('on', t === 'com'); $('#tabCom').setAttribute('aria-selected', t === 'com');
    $('#tabGif').classList.toggle('on', t === 'gif'); $('#tabGif').setAttribute('aria-selected', t === 'gif');
    $('#paneCom').classList.toggle('on', t === 'com'); $('#paneGif').classList.toggle('on', t === 'gif');
    if (t === 'com') renderGraph();
}
$('#tabCom').addEventListener('click', () => showTab('com'));
$('#tabGif').addEventListener('click', () => showTab('gif'));
$('#btnUndo').addEventListener('click', undo);
$('#btnRedo').addEventListener('click', redo);
$('#btnSave').addEventListener('click', save);
$('#btnCheck').addEventListener('click', check);
$('#btnTest').addEventListener('click', runTests);
$('#btnLayout').addEventListener('click', () => { change(() => { S.layout.nodes = M.autoLayout(S.lines, heightOf); }); fit(); });
$('#btnFit').addEventListener('click', fit);
$('#pickWav').addEventListener('change', e => { addWavFiles(e.target.files); e.target.value = ''; });
$('#pickGif').addEventListener('change', e => { addGifFiles(e.target.files); e.target.value = ''; });
const fc = $('#filterCat');
for (const c of M.CATS) fc.append(el('option', { value: c, text: M.CAT_LABEL[c] }));
fc.addEventListener('change', () => { S.filterCat = fc.value; renderGraph(); });
$('#showImplicit').addEventListener('change', e => { S.showImplicit = e.target.checked; renderEdges(); });

for (const [zone, cls] of [[graph, 'dragover'], [$('#gifDrop'), 'dragover']]) {
    zone.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); zone.classList.add(cls); } });
    zone.addEventListener('dragleave', () => zone.classList.remove(cls));
    zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove(cls); dropFiles(e.dataTransfer.files); });
}
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) dropFiles(e.dataTransfer.files); });
function dropFiles(files) {
    const list = [...files];
    const wav = list.filter(f => /\.wav$/i.test(f.name)), gif = list.filter(f => /\.gif$/i.test(f.name));
    if (wav.length) addWavFiles(wav);
    if (gif.length) addGifFiles(gif);
    if (!wav.length && !gif.length) toast('Chỉ nhận file .wav (comment) và .gif (nền).', true);
}

document.addEventListener('keydown', e => {
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (mod && k === 's') { e.preventDefault(); save(); return; }
    const typing = /^(input|textarea|select)$/i.test(document.activeElement && document.activeElement.tagName) || (document.activeElement && document.activeElement.isContentEditable);
    if (typing || $('#dlg').open) return;
    if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
    else if (S.tab !== 'com') return;
    else if (mod && k === 'c') { copySel(); }
    else if (mod && k === 'v') { e.preventDefault(); paste(); }
    else if (mod && k === 'd') { e.preventDefault(); duplicateSel(); }
    else if (mod && k === 'a') { e.preventDefault(); S.sel = new Set(S.lines.filter(visible).map(l => l.id)); renderAll(); }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelected(); }
    else if (k === 'escape') { S.sel.clear(); S.selEdge = null; renderAll(); }
});
window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('resize', () => applyView());

load(true).catch(e => { status('Lỗi: ' + e.message); toast('Không đọc được project: ' + e.message, true); });

export const _debug = { S, M, addWavFiles, addGifFiles, replaceAudio, link, paste, copySel, deleteSelected, save, load, renameLine, setTrigger, registerStray, registerGif, layoutAll };
