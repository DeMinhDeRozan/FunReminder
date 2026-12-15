"""Blender side of tools/build_shooter_glb.py (Phase 15): measures the approved two-hand turnaround fadeaway.

    D:\\blender.exe -b design/basketball/turnaround_two_hand.blend -P tools/blender/measure_turnaround.py -- <out.json>

Reads the file as loaded and NEVER saves it. Checks that the active Actions are the approved ones (armature Object_4:
Turnaround_TwoHand, ball Icosphere: Ball_Turnaround_TwoHand), 30 fps, Action frames 1-54, one "Release" pose marker
at frame 17, and that the rig matches the v5 rig (191 bones, same names; the builder compares the rest matrices).
Samples the evaluated scene at every frame 1-54, in glTF space (Y up, metres, the rig's root space):
  - the ball centre from frame 1 to Release (the preview flight after it is NOT used by the game),
  - hips, knees, ankles, toes, hands, shoulders, head and the right middle fingertip (the reference the exported clip
    is compared against frame by frame), and the lowest boot vertex per foot.
Also reports the clip's floor height (the soles stand at -1.016 m in this file, not 0) and the throwing direction at
Release (the preview ball's first step after Release, horizontal), so the game can stand the clip on its floor and
turn it toward the rim without changing the motion.
"""
import bpy, json, sys

out_path = sys.argv[sys.argv.index('--') + 1:][0]
ARM, BALL, ACTION, BALL_ACTION = 'Object_4', 'Icosphere', 'Turnaround_TwoHand', 'Ball_Turnaround_TwoHand'
sc = bpy.context.scene
fps = sc.render.fps / sc.render.fps_base
arm, ball = bpy.data.objects[ARM], bpy.data.objects[BALL]
act, bact = arm.animation_data.action, ball.animation_data.action
assert act and act.name == ACTION, ('active armature action', act and act.name)
assert bact and bact.name == BALL_ACTION, ('active ball action', bact and bact.name)
assert abs(fps - 30) < 1e-9, fps
assert tuple(act.frame_range) == (1.0, 54.0), tuple(act.frame_range)
rel = [m.frame for m in act.pose_markers if m.name == 'Release']
assert rel == [17], rel
assert len(arm.data.bones) == 191
for t in arm.animation_data.nla_tracks:
    assert t.mute, ('an unmuted NLA track would mix into the action', t.name)
yup = lambda v: [round(v[0], 6), round(v[2], 6), round(-v[1], 6)]
B = {'hips': 'CC_Base_Hip_02', 'thighL': 'CC_Base_L_Thigh_04', 'thighR': 'CC_Base_R_Thigh_018', 'kneeL': 'CC_Base_L_Calf_05',
     'kneeR': 'CC_Base_R_Calf_021', 'ankleL': 'CC_Base_L_Foot_06', 'ankleR': 'CC_Base_R_Foot_022', 'toeL': 'CC_Base_L_ToeBase_08',
     'toeR': 'CC_Base_R_ToeBase_023', 'handR': 'CC_Base_R_Hand_081', 'handL': 'CC_Base_L_Hand_055', 'head': 'CC_Base_Head_038',
     'shoulderL': 'CC_Base_L_Upperarm_050', 'shoulderR': 'CC_Base_R_Upperarm_074', 'mid3R': 'CC_Base_R_Mid3_084',
     'forearmTwistR': 'CC_Base_R_ForearmTwist02_079'}
boots = bpy.data.objects['Object_28']
rows = []
for f in range(1, 55):
    sc.frame_set(f)
    dg = bpy.context.evaluated_depsgraph_get()
    r = {'f': f, 'ball': yup(ball.matrix_world.translation)}
    for k, n in B.items(): r[k] = yup(arm.matrix_world @ arm.pose.bones[n].head)
    ev = boots.evaluated_get(dg); me = ev.to_mesh(); mw = ev.matrix_world
    aL = arm.matrix_world @ arm.pose.bones[B['ankleL']].head; aR = arm.matrix_world @ arm.pose.bones[B['ankleR']].head
    pts = [mw @ v.co for v in me.vertices]
    r['soleL'] = round(min(p.z for p in pts if (p - aL).length < (p - aR).length), 5)
    r['soleR'] = round(min(p.z for p in pts if (p - aL).length >= (p - aR).length), 5)
    ev.to_mesh_clear()
    rows.append(r)
floor = min(min(r['soleL'], r['soleR']) for r in rows)
b17, b18 = rows[16]['ball'], rows[17]['ball']
dx, dz = b18[0] - b17[0], b18[2] - b17[2]
n = (dx * dx + dz * dz) ** 0.5
info = {'source': bpy.data.filepath, 'blender': bpy.app.version_string, 'fps': fps, 'action': ACTION, 'ballAction': BALL_ACTION,
        'frames': 54, 'releaseFrame': 17, 'releaseTime': round(16 / fps, 6), 'duration': round(53 / fps, 6),
        'sceneEnd': sc.frame_end, 'floorY': round(floor, 5), 'releaseForward': [round(dx / n, 5), 0, round(dz / n, 5)],
        'ballRadius': round(ball.matrix_world.to_scale()[0], 5), 'rows': rows,
        'restBones': {b.name: [round(v, 5) for r_ in b.matrix_local for v in r_] for b in arm.data.bones}}
json.dump(info, open(out_path, 'w'))
print('MEASURED', ACTION, 'floor', floor, 'forward', info['releaseForward'])
