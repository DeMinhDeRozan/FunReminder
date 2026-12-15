"""Blender side of tools/build_shooter_glb.py (Phase 14). Run only through that script:

    D:\\blender.exe -b design/basketball/basketball_shots_v5.blend -P tools/blender/export_shooter_v5.py -- <out.glb> <out.json> [<other.blend>::<Action> ...]

Works on the file as loaded in memory and NEVER saves it (the .blend stays the editable original).
  1. Reads the five approved Actions on armature Object_4 (NLA track "Five shots"), their "Release" pose markers and
     the matching ball strips on track "Five shots - ball" (Basketball_Preview).
  2. Samples the ball centre per clip from frame 1 to the Release frame (the preview flight after Release is dropped),
     in glTF space (Y up, metres), the same space as the exported rig's root, and checks it against the hand.
  3. Removes the preview ball, its seams, the camera, the light, the empty helper objects, every other Action
     (T-pose, Standing, Sitting, Walk, the ball actions) and all NLA tracks, then exports the five Actions as five
     glTF animations, each starting at 0 s (export_anim_slide_to_zero), sampled at every frame. Only the first UV
     map is kept (the one the materials use) and the data maps (normal, ORM) are scaled to 256 px in memory.
  4. Writes the measurements (release frames, ball anchors, sole heights, root travel) to <out.json>.
"""
import bpy, json, os, sys

argv = sys.argv[sys.argv.index('--') + 1:]
OUT_GLB, OUT_JSON = argv[0], argv[1]
# Phase 15: optional extra Actions from other approved files on the same rig, "<file.blend>::<Action>" (appended in
# memory after the five shots; the builder has checked the rig, the mesh and the Action in that file)
EXTRA = [a.split('::') for a in argv[2:]]
# the normal clips and the rig names come from the shot manifest (tools/basketball/shots.json), read as plain JSON
# here because Blender's Python does not see the repo's tools package
with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'basketball', 'shots.json'), encoding='utf-8') as _f:
    _M = json.load(_f)
SHOTS = [s['clip'] for s in _M['shots'] if s['style'] == 'normal']
ARM, BALL = _M['rig']['armature'], _M['rig']['ball']
TRACK, BALL_TRACK, RELEASE = _M['rig']['nlaTrack'], _M['rig']['ballTrack'], _M['rig']['releaseMarker']
sc = bpy.context.scene
fps = sc.render.fps / sc.render.fps_base
arm = bpy.data.objects[ARM]
ball = bpy.data.objects[BALL]
yup = lambda v: [round(v[0], 5), round(v[2], 5), round(-v[1], 5)]     # Blender Z up -> glTF Y up

# --- 1. the five strips (person) and the five ball strips, in timeline order ---
person = {s.action.name: s for t in arm.animation_data.nla_tracks if t.name == TRACK for s in t.strips}
balls = {s.action.name: s for t in ball.animation_data.nla_tracks if t.name == BALL_TRACK for s in t.strips}
assert sorted(person) == sorted(SHOTS), ('person strips', sorted(person))
info = {'source': bpy.data.filepath, 'blender': bpy.app.version_string, 'fps': fps, 'clips': {}}
for name in SHOTS:
    st, bst = person[name], balls['Ball_' + name]
    act = st.action
    frames = int(round(act.frame_range[1] - act.frame_range[0] + 1))
    rel = [m.frame for m in act.pose_markers if m.name == RELEASE]
    assert len(rel) == 1, (name, 'Release marker', rel)
    rel = rel[0]
    assert st.action_frame_start == 1 and st.scale == 1 and st.repeat == 1, (name, 'strip remaps time')
    assert bst.frame_start == st.frame_start and bst.action_frame_start == 1, (name, 'ball strip not aligned')
    # --- 2. ball centre per frame (scene frame = strip start + local - 1), plus hand / soles for checks ---
    anchor, sole, root, hand = [], [], [], []
    boots = bpy.data.objects['Object_28']
    for f in range(1, frames + 1):
        sc.frame_set(int(st.frame_start) + f - 1)
        dg = bpy.context.evaluated_depsgraph_get()
        if f <= rel:
            anchor.append(yup(ball.matrix_world.translation))
            hand.append(yup(arm.matrix_world @ arm.pose.bones['CC_Base_R_Hand_081'].head))
        ev = boots.evaluated_get(dg); me = ev.to_mesh(); mw = ev.matrix_world
        sole.append(round(min((mw @ v.co).z for v in me.vertices), 4)); ev.to_mesh_clear()
        root.append(yup(arm.matrix_world @ arm.pose.bones['CC_Base_Hip_02'].head))
    info['clips'][name] = {'action': name, 'frames': frames, 'releaseFrame': rel, 'releaseTime': round((rel - 1) / fps, 6),
                           'duration': round((frames - 1) / fps, 6), 'sceneStart': int(st.frame_start),
                           'ballAnchor': anchor, 'rightHand': hand, 'soleHeight': sole, 'hip': root}
info['ballRadius'] = round(max(abs(c) for v in ball.data.vertices for c in v.co), 4)
sc.frame_set(1)

# --- 3. strip the preview and everything that is not the rig + body, then export ---
for o in list(bpy.data.objects):
    if o.name == BALL or o.parent == ball or o.type in ('CAMERA', 'LIGHT', 'CURVE'):
        bpy.data.objects.remove(o, do_unlink=True)
chain = set()
o = arm
while o: chain.add(o.name); o = o.parent
for o in list(bpy.data.objects):                 # empty helpers under the armature (Sketchfab import leftovers)
    if o.type == 'EMPTY' and o.name not in chain and not o.children:
        bpy.data.objects.remove(o, do_unlink=True)
ad = arm.animation_data
for t in list(ad.nla_tracks): ad.nla_tracks.remove(t)
ad.action = None
for a in list(bpy.data.actions):
    if a.name not in SHOTS: bpy.data.actions.remove(a)
for path, name in EXTRA:
    assert name not in bpy.data.actions, ('name clash', name)
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        assert name in src.actions, (path, name)
        dst.actions = [name]
    a = bpy.data.actions[name]
    assert [s.identifier for s in a.slots] == ['OBObject_4'], ('slot', [s.identifier for s in a.slots])
for a in bpy.data.actions: a.use_fake_user = True
info['restBones'] = {b.name: [round(v, 5) for r_ in b.matrix_local for v in r_] for b in arm.data.bones}
for pb in arm.pose.bones:                        # rest the rig in the clips' first frame, not the T-pose
    pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0); pb.scale = (1, 1, 1)
# only the UV map the materials sample (the other layers are Sketchfab copies), and the data maps (normal, ORM) at
# 256 px: the base colour keeps its 512 px; the size budget goes to geometry and the five clips
for o in bpy.data.objects:
    if o.type != 'MESH': continue
    uvs = o.data.uv_layers
    keep = uvs[0].name
    for u in [u.name for u in uvs][1:]: uvs.remove(uvs[u])
    uvs[keep].active_render = True
for im in bpy.data.images:
    if im.size[0] > 256 and im.colorspace_settings.name == 'Non-Color': im.scale(256, 256)
# how much of each base colour is see-through (the builder makes the solid ones OPAQUE: no blend sorting on cloth)
info['materialAlpha'] = {}
for mat in bpy.data.materials:
    if not mat.node_tree: continue
    for n in mat.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image and any(l.to_socket.name == 'Base Color' for l in n.outputs[0].links):
            al = n.image.pixels[3::4]
            info['materialAlpha'][mat.name] = round(sum(1 for a in al if a < 0.99) / max(1, len(al)), 4)
            break
info['exportedActions'] = sorted(a.name for a in bpy.data.actions)
info['extraActions'] = [name for _, name in EXTRA]
info['meshes'] = sorted(o.name for o in bpy.data.objects if o.type == 'MESH')
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB, export_format='GLB', use_selection=False, export_cameras=False, export_lights=False,
    export_extras=False, export_yup=True, export_apply=False, export_texcoords=True, export_normals=True,
    export_tangents=False, export_morph=False, export_skins=True, export_influence_nb=4, export_def_bones=False,
    export_leaf_bone=False, export_animations=True, export_animation_mode='ACTIONS', export_anim_slide_to_zero=True,
    export_force_sampling=True, export_frame_step=1, export_optimize_animation_size=True,
    export_optimize_animation_keep_anim_armature=True, export_reset_pose_bones=True, export_rest_position_armature=True,
    export_anim_single_armature=True, export_image_format='WEBP', export_image_quality=80, export_unused_images=False)
json.dump(info, open(OUT_JSON, 'w'))
print('EXPORTED', OUT_GLB)
