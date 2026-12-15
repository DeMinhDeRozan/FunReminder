// node --test tools/resource_importer/model.test.mjs : the editor's data rules (ui/model.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from './ui/model.js';

const L = (id, trigger, categories = ['two'], next = []) => ({ id, trigger, categories, delay: 'late', group: id, version: null, next, enabled: true, src: 'disk:' + id + '.wav' });
const sample = () => [L('rel2', 'release', ['two']), L('rel3', 'release', ['three']), L('s2', 'score', ['two']), L('s3', 'score', ['three']),
                      L('air', 'air_ball', M.CATS.slice()), L('miss1', 'miss', M.CATS.slice())];

test('ids: valid names, Windows names and case clashes', () => {
    assert.ok(M.validId('when throw_three_2'));
    for (const bad of ['', 'a/b', 'end.', 'end ', 'con', 'a..b', '_x', 'x'.repeat(81)]) assert.ok(!M.validId(bad), bad);
    const lines = sample();
    assert.match(M.idProblem('S2', lines, lines[0]), /hoa\/thường/);
    assert.equal(M.idProblem('S2', lines, lines[2]), null, 'renaming a line to its own name in other case is fine');
    assert.equal(M.uniqueId('s2', ['s2', 'S2_2']), 's2_3');
});

test('links go from a release line to a result line only', () => {
    const lines = sample();
    assert.ok(M.addLink(lines, 'rel2', 's2').ok);
    assert.ok(!M.addLink(lines, 's2', 'rel2').ok);
    assert.ok(!M.addLink(lines, 'rel2', 'rel3').ok);
    assert.equal(M.addLink(lines, 'rel2', 's3').warn !== undefined, true, 'no shared category: allowed with a warning');
    assert.ok(M.addLink(lines, 'rel2', 'miss1').ok && !M.linkCheck(lines[0], lines[5]).warn);
    M.addLink(lines, 'rel2', 's2');
    assert.deepEqual(lines[0].next, ['s2', 's3', 'miss1']);
    assert.deepEqual(M.orient(lines[2], lines[0]).map(l => l.id), ['rel2', 's2']);
    M.removeLink(lines, 'rel2', 's3');
    assert.deepEqual(lines[0].next, ['s2', 'miss1']);
});

test('rename carries links, group and layout', () => {
    const lines = sample(), layout = { nodes: { s2: { x: 1, y: 2 } } };
    M.addLink(lines, 'rel2', 's2');
    M.rename(lines, layout, 's2', 'score_two');
    assert.deepEqual(lines[0].next, ['score_two']);
    assert.equal(lines[2].group, 'score_two');
    assert.equal(lines[2].src, 'disk:s2.wav', 'the file is renamed on save');
    assert.deepEqual(layout.nodes, { score_two: { x: 1, y: 2 } });
});

test('delete removes links to the deleted lines', () => {
    const lines = sample(), layout = { nodes: { s2: { x: 0, y: 0 } } };
    M.addLink(lines, 'rel2', 's2'); M.addLink(lines, 'rel2', 'miss1');
    const kept = M.removeLines(lines, layout, ['s2']);
    assert.equal(kept.length, 5);
    assert.deepEqual(kept[0].next, ['miss1']);
    assert.deepEqual(layout.nodes, {});
});

test('copy: new ids, same file, links inside the copied set follow the copies', () => {
    const lines = sample(), layout = { nodes: { rel2: { x: 10, y: 10 }, s2: { x: 400, y: 10 } } };
    M.addLink(lines, 'rel2', 's2'); M.addLink(lines, 'rel2', 'miss1');
    const c = M.duplicate(lines, layout, [lines[0], lines[2]]);
    assert.deepEqual(c.map(x => x.id), ['rel2_copy', 's2_copy']);
    assert.deepEqual(c[0].next, ['s2_copy', 'miss1']);
    assert.equal(c[0].src, 'disk:rel2.wav');
    assert.deepEqual(layout.nodes.rel2_copy, { x: 50, y: 50 });
    const again = M.duplicate(lines.concat(c), layout, [lines[0]]);
    assert.equal(again[0].id, 'rel2_copy_2');
});

test('payload is what the server and soundDirector read', () => {
    const lines = sample();
    M.addLink(lines, 'rel2', 's2');
    lines[2].next = ['bogus'];
    const p = M.payloadLines(lines);
    assert.deepEqual(p[0].next, ['s2']);
    assert.deepEqual(p[2].next, [], 'only release lines carry links');
    assert.deepEqual(Object.keys(p[0]).sort(), ['categories', 'delay', 'enabled', 'group', 'id', 'next', 'src', 'trigger', 'version']);
});

test('layout and problems', () => {
    const lines = sample();
    const pos = M.autoLayout(lines);
    assert.equal(pos.rel2.x, 40);
    assert.ok(pos.s2.x > pos.rel2.x + M.NODE_W);
    assert.ok(pos.miss1.y > pos.air.y && pos.air.y > pos.s3.y);
    const pr = M.problems(lines);
    assert.ok(pr.some(p => p.includes('Logo')), 'no score line for logo shots is reported');
    lines[0].categories = [];
    assert.ok(M.problems(lines).some(p => p.startsWith('rel2:')));
    assert.match(M.explain(lines, lines[4]), /air ball/i);
    assert.equal(M.implicitPartners(lines, lines[1]).map(l => l.id).join(), 's3,air,miss1');
});
