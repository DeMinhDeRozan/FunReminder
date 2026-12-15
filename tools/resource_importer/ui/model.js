/* FunReminder Resource Importer · the editor's data rules (pure: no DOM, runs under node --test).
 * A line = one commentary voice file: { id, trigger, categories, delay, group, version, next, enabled, src, ... }.
 * Links live on RELEASE lines only (next = ids of result lines), exactly as soundDirector.js reads them. */

export const CATS = ['free_throw', 'two', 'three', 'logo', 'full_court'];
export const CAT_LABEL = { free_throw: 'Ném phạt', two: '2 điểm', three: '3 điểm', logo: 'Logo', full_court: 'Cả sân' };
export const CAT_SHORT = { free_throw: 'FT', two: '2', three: '3', logo: 'Logo', full_court: 'Full' };
export const TRIGGERS = ['release', 'score', 'air_ball', 'miss'];
export const TRIG_LABEL = { release: 'Khi ném', score: 'Vào rổ', air_ball: 'Air ball', miss: 'Trượt' };
export const RESULT = ['score', 'air_ball', 'miss'];
export const NODE_W = 236;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9 _\-.]{0,79}$/;
const RESERVED = new Set(['con', 'prn', 'aux', 'nul', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap(i => ['com' + i, 'lpt' + i])]);

export function validId(id) {
    if (typeof id !== 'string' || !ID_RE.test(id) || /[. ]$/.test(id) || id.includes('..')) return false;
    return !RESERVED.has(id.split('.')[0].toLowerCase());
}
export function idProblem(id, lines, self) {
    if (!validId(id)) return 'Tên chỉ gồm chữ, số, khoảng trắng, _ - . (tối đa 80 ký tự, không kết thúc bằng dấu chấm hoặc khoảng trắng).';
    const low = id.toLowerCase();
    if (lines.some(l => l !== self && l.id.toLowerCase() === low)) return 'Đã có comment tên "' + id + '" (Windows không phân biệt hoa/thường).';
    return null;
}
export function uniqueId(base, taken) {
    const low = new Set([...taken].map(x => x.toLowerCase()));
    if (!low.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) { const c = base + '_' + n; if (!low.has(c.toLowerCase())) return c; }
}
export const shared = (a, b) => a.categories.some(c => b.categories.includes(c));

/** can `from` link to `to`? { ok, warn } (warn: the link is stored but can never be used) */
export function linkCheck(from, to) {
    if (!from || !to || from === to) return { ok: false, why: 'Chọn hai comment khác nhau.' };
    if (from.trigger !== 'release') return { ok: false, why: 'Liên kết đi từ comment "Khi ném" sang comment kết quả.' };
    if (to.trigger === 'release') return { ok: false, why: 'Hai comment "Khi ném" không nối với nhau được.' };
    if (to.trigger === 'score' && !shared(from, to)) return { ok: true, warn: 'Không chung loại cú ném nào, nên link này sẽ không bao giờ được dùng.' };
    return { ok: true };
}
/** release + result in either order -> [release, result] or null */
export function orient(a, b) {
    if (a && b && a.trigger === 'release' && b.trigger !== 'release') return [a, b];
    if (a && b && b.trigger === 'release' && a.trigger !== 'release') return [b, a];
    return null;
}
export function addLink(lines, fromId, toId) {
    const f = lines.find(l => l.id === fromId), t = lines.find(l => l.id === toId);
    const c = linkCheck(f, t);
    if (!c.ok) return c;
    if (!f.next.includes(toId)) f.next.push(toId);
    return c;
}
export function removeLink(lines, fromId, toId) {
    const f = lines.find(l => l.id === fromId);
    if (f) f.next = f.next.filter(x => x !== toId);
}
/** the result lines a release line can be followed by WITHOUT links (the director's normal choice) */
export function implicitPartners(lines, line) {
    if (line.trigger === 'release') return lines.filter(r => r.trigger !== 'release' && r.enabled !== false && (r.trigger !== 'score' || shared(line, r)));
    return lines.filter(r => r.trigger === 'release' && r.enabled !== false && (line.trigger !== 'score' || shared(line, r)));
}
/** does this release line have links for a trigger (then those decide when they fit) */
export const linksFor = (lines, rel, trigger) => rel.next.map(id => lines.find(l => l.id === id)).filter(l => l && l.trigger === trigger);

/** rename: links and layout follow the new id; the file is renamed on Save (src still names the old file) */
export function rename(lines, layout, oldId, newId) {
    const l = lines.find(x => x.id === oldId);
    if (!l || oldId === newId) return;
    l.id = newId;
    if (l.group === oldId) l.group = newId;
    for (const x of lines) x.next = x.next.map(n => (n === oldId ? newId : n));
    if (layout && layout.nodes && layout.nodes[oldId]) { layout.nodes[newId] = layout.nodes[oldId]; delete layout.nodes[oldId]; }
}
export function removeLines(lines, layout, ids) {
    const gone = new Set(ids);
    const keep = lines.filter(l => !gone.has(l.id));
    for (const l of keep) l.next = l.next.filter(n => !gone.has(n));
    if (layout && layout.nodes) for (const id of ids) delete layout.nodes[id];
    return keep;
}
/** copies of the given lines with new ids; links inside the copied set point to the copies; the file is copied on Save */
export function duplicate(lines, layout, src, dx = 40, dy = 40) {
    const taken = new Set(lines.map(l => l.id)), map = new Map(), out = [];
    for (const s of src) {
        const id = uniqueId(s.id + '_copy', taken);
        taken.add(id); map.set(s.id, id);
        out.push(Object.assign(JSON.parse(JSON.stringify(s)), { id, origId: null, isNew: true, group: s.group === s.id ? id : s.group, version: s.group === s.id ? null : s.version }));
    }
    for (const c of out) c.next = c.next.map(n => map.get(n) || n).filter(n => lines.some(l => l.id === n) || out.some(o => o.id === n));
    if (layout && layout.nodes) for (const s of src) {
        const p = layout.nodes[s.id];
        if (p) layout.nodes[map.get(s.id)] = { x: p.x + dx, y: p.y + dy };
    }
    return out;
}
/** columns: release on the left; score, then air ball, then miss on the right (positions in world px) */
export function autoLayout(lines, heightOf = () => 78) {
    const pos = {}, gap = 14;
    let yl = 40, yr = 40;
    for (const l of lines.filter(l => l.trigger === 'release')) { pos[l.id] = { x: 40, y: yl }; yl += heightOf(l) + gap; }
    for (const t of RESULT) {
        const list = lines.filter(l => l.trigger === t);
        for (const l of list) { pos[l.id] = { x: 40 + NODE_W + 300, y: yr }; yr += heightOf(l) + gap; }
        if (list.length) yr += 30;
    }
    return pos;
}
/** where a new node of this trigger goes when the layout has no place for it yet */
export function freeSpot(lines, layout, line) {
    const col = line.trigger === 'release' ? 40 : 40 + NODE_W + 300;
    let y = 40;
    for (const l of lines) {
        const p = layout.nodes[l.id];
        if (l !== line && p && Math.abs(p.x - col) < NODE_W) y = Math.max(y, p.y + 92);
    }
    return { x: col, y };
}
/** what goes to the server: the line table, in the given order */
export function payloadLines(lines) {
    return lines.map(l => ({ id: l.id, trigger: l.trigger, categories: l.categories.slice(), delay: l.delay, group: l.group || l.id,
                             version: l.version || null, next: l.trigger === 'release' ? l.next.slice() : [], enabled: l.enabled !== false, src: l.src }));
}
/** a plain sentence of when the line is said */
export function explain(lines, l) {
    const cats = l.categories.map(c => CAT_LABEL[c]).join(', ');
    const when = l.delay === 'now' ? 'ngay lúc đó' : 'trễ 0.15–0.25 s';
    if (l.trigger === 'release') {
        let s = 'Nói khi bóng rời tay, với cú: ' + cats + ' (' + when + ').';
        const linked = l.next.map(id => lines.find(x => x.id === id)).filter(Boolean);
        if (linked.length) s += ' Sau đó kết quả được chọn trong: ' + linked.map(x => x.id).join(', ') + ' (nếu không cái nào hợp với cú ném thì chọn như bình thường).';
        else s += ' Kết quả sau đó được chọn ngẫu nhiên theo loại cú ném (chưa có link).';
        return s;
    }
    const what = l.trigger === 'score' ? 'Nói khi bóng vào rổ, với cú: ' + cats : l.trigger === 'air_ball' ? 'Nói khi ném air ball (không chạm vành, bảng, lưới), mọi loại cú' : 'Nói khi ném trượt, mọi loại cú';
    const from = lines.filter(x => x.trigger === 'release' && x.next.includes(l.id)).map(x => x.id);
    return what + ' (' + when + ').' + (from.length ? ' Được link từ: ' + from.join(', ') + '.' : '');
}
/** every problem shown in the editor's check list */
export function problems(lines) {
    const out = [];
    for (const l of lines) {
        if (!l.categories.length) out.push(l.id + ': chưa chọn loại cú ném nào.');
        if (l.exists === false && !String(l.src).startsWith('staged:')) out.push(l.id + ': thiếu file .wav trên đĩa.');
        for (const n of l.next) {
            const t = lines.find(x => x.id === n);
            if (!t) out.push(l.id + ' → ' + n + ': comment không còn.');
            else { const c = linkCheck(l, t); if (c.warn) out.push(l.id + ' → ' + n + ': ' + c.warn); }
        }
    }
    for (const cat of CATS) {
        if (!lines.some(l => l.trigger === 'score' && l.enabled !== false && l.categories.includes(cat))) out.push('Cú ' + CAT_LABEL[cat] + ' vào rổ sẽ im lặng (không có comment "Vào rổ" nào cho loại này).');
    }
    if (!lines.some(l => l.trigger === 'miss' && l.enabled !== false)) out.push('Không có comment "Trượt" nào.');
    return out;
}
