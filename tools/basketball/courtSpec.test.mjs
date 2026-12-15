// Phase 02A · core/courtSpec.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../../web/js/basketball/core/courtSpec.js';
import { cross, dot, vec3, length } from '../../web/js/basketball/core/units.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('spec is internally consistent', () => { assert.deepEqual(C.validateCourtSpec(), []); });

test('FIBA court dimensions and derived lines', () => {
    near(C.COURT.length, 28); near(C.COURT.width, 15); near(C.COURT.sidelineZ, 7.5);
    near(C.COURT.farBaselineX - C.COURT.baselineX, 28);
    near(C.COURT.halfCourtX, C.COURT.baselineX + 14);
    near(C.BACKBOARD.faceX - C.COURT.baselineX, 1.20);               // board face 1.20 m inside the baseline
    near(C.LINES.freeThrowX - C.COURT.baselineX, 5.80);
    near(C.LINES.freeThrowX, 4.224, 1e-3);                            // ≈4.225 m from the rim centre
    near(Math.hypot(C.LINES.cornerThreeEndX, C.LINES.cornerThreeZ), C.LINES.threePointRadius);
    near(C.COURT.sidelineZ - C.LINES.cornerThreeZ, 0.90);
});

test('rim: inner radius, tube radius and torus major radius are distinct and consistent', () => {
    near(C.RIM.innerRadius, 0.225); near(C.RIM.topHeight, 3.05);
    near(C.RIM.majorRadius, C.RIM.innerRadius + C.RIM.tubeRadius);
    assert.ok(C.RIM.majorRadius > C.RIM.innerRadius && C.RIM.tubeRadius > 0);
    near(C.RIM.centre.y + C.RIM.tubeRadius, C.RIM.topHeight);
    near(C.RIM.centre.x, 0); near(C.RIM.centre.z, 0);                // origin sits below the rim centre
    assert.ok(2 * C.BALL.radius < 2 * C.RIM.innerRadius);            // ball fits through the opening
    near(-C.BACKBOARD.faceX - C.RIM.innerRadius, 0.151);              // inner edge to board face
});

test('backboard geometry', () => {
    near(C.BACKBOARD.width, 1.80); near(C.BACKBOARD.height, 1.05); near(C.BACKBOARD.bottomY, 2.90);
    near(C.BACKBOARD.max.x, C.BACKBOARD.faceX); near(C.BACKBOARD.min.x, C.BACKBOARD.backX);
    near(C.BACKBOARD.max.z - C.BACKBOARD.min.z, C.BACKBOARD.width);
    near(C.BACKBOARD.max.y - C.BACKBOARD.min.y, C.BACKBOARD.height);
    assert.ok(C.BACKBOARD.bottomY < C.RIM.topHeight && C.RIM.topHeight < C.BACKBOARD.topY);
});

test('coordinate system is right-handed; +z is the shooter\'s left', () => {
    const z = cross(vec3(), C.AXES.towardHalfCourt, C.AXES.up);
    assert.deepEqual(z, { ...C.AXES.shooterLeft });
    // a shooter at the free-throw line faces the basket (-x); their right = facing × up
    const right = cross(vec3(), vec3(-1, 0, 0), C.AXES.up);
    assert.deepEqual({ x: right.x + 0, y: right.y + 0, z: right.z + 0 }, { ...C.AXES.shooterRight });
    near(dot(C.AXES.shooterLeft, C.AXES.shooterRight), -1);
    assert.equal(C.sideOfZ(2), 'left'); assert.equal(C.sideOfZ(-2), 'right'); assert.equal(C.sideOfZ(0), 'centre');
});

test('floor plane and court bounds', () => {
    near(length(C.COURT.floor.normal), 1); near(C.COURT.floor.normal.y, 1);
    assert.ok(C.isInsideCourt({ x: 0, z: 0 }));
    assert.ok(C.isInsideCourt({ x: C.COURT.farBaselineX, z: C.COURT.sidelineZ }));     // inclusive
    assert.ok(!C.isInsideCourt({ x: C.COURT.farBaselineX + 0.01, z: 0 }));
    assert.ok(!C.isInsideCourt({ x: 1, z: -7.6 }));
    assert.ok(!C.isInsideCourt({ x: C.COURT.baselineX + 0.1, z: 0 }, 0.2));          // margin
});

test('three-point line test', () => {
    assert.ok(!C.isBeyondThreePointLine({ x: 6.75, z: 0 }));       // on the line is not beyond
    assert.ok(C.isBeyondThreePointLine({ x: 6.76, z: 0 }));
    assert.ok(C.isBeyondThreePointLine({ x: 0.5, z: 6.7 }));        // corner
    assert.ok(!C.isBeyondThreePointLine({ x: 0.5, z: 6.5 }));
    assert.ok(!C.isBeyondThreePointLine({ x: 4.224, z: 0 }));
});

test('physical defaults are frozen SI values; release heights below the rim', () => {
    assert.ok(Object.isFrozen(C.PHYSICS_DEFAULTS) && Object.isFrozen(C.PHYSICS_DEFAULTS.contact.floor));
    near(C.PHYSICS_DEFAULTS.gravity, 9.81); near(C.PHYSICS_DEFAULTS.fixedTimestep, 1 / 240);
    for (const k of ['floor', 'rim', 'backboard']) {
        const c = C.PHYSICS_DEFAULTS.contact[k];
        assert.ok(c.restitution > 0 && c.restitution < 1 && c.friction >= 0);
    }
    for (const h of Object.values(C.RELEASE_HEIGHTS)) assert.ok(h > 2 && h < C.RIM.topHeight);
    assert.ok(C.BALL.mass > 0.567 - 1e-9 && C.BALL.mass < 0.650);
    assert.ok(2 * Math.PI * C.BALL.radius >= 0.749 && 2 * Math.PI * C.BALL.radius <= 0.780);
});
