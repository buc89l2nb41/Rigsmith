# 다른 사람형 리그의 자세를 Rigsmith GLB에 옮겨 붙여 렌더합니다(선택 기능, 확인용).
# 엔진의 사람형 리타깃과 같은 원리: 원본 본의 "T포즈 대비 월드 회전 변화"를 같은 부위의 우리 본에 곱합니다.
# 본 대응표는 손으로 만든 것입니다(Blender에는 사람형 자동 인식 기능이 없습니다).
#
# 실행: blender --background --factory-startup --python scripts/blender/retarget_pose.py --
#         <원본 캐릭터 FBX> <원본 T포즈 FBX> <원본 자세 FBX> <출력 접두사> <GLB 1> [<GLB 2> ...]
# 보조 본이 있는 GLB는 두 번 렌더합니다: 보조 본이 돌지 않을 때(_undriven), 엔진 제약처럼 자식 회전의 절반을 줄 때(_driven).
# 출력: <접두사>_source.png, <접두사>_<GLB 이름>.png, 그리고 RETARGET JSON 한 줄(옮긴 본 수, 못 찾은 본)
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

args = sys.argv[sys.argv.index("--") + 1:]
char_path, tpose_path, pose_path, prefix, glbs = args[0], args[1], args[2], args[3], args[4:]

# 원본 이름 → Rigsmith 표준 이름. 왼쪽만 적고 오른쪽은 L→R, Left→Right로 바꿉니다.
BODY = {
    "BipRoot": "Hips", "BipSpine1": "Spine", "BipSpine2": "Chest", "BipNeck": "Neck", "BipHead": "Head",
}
SIDE = {
    "BipLClavicle": "LeftShoulder", "BipLUpperArm": "LeftUpperArm", "BipLForearm": "LeftLowerArm", "BipLHand": "LeftHand",
    "BipLThigh": "LeftUpperLeg", "BipLCalf": "LeftLowerLeg", "BipLFoot": "LeftFoot", "BipLToe": "LeftToes",
}
FINGER = {"0": "Thumb", "1": "Index", "2": "Middle", "3": "Ring", "4": "Little"}
PHAL = {"": "Proximal", "1": "Intermediate", "2": "Distal"}
MAP = dict(BODY)
for s, t in SIDE.items():
    MAP[s] = t
    MAP[s.replace("BipL", "BipR")] = t.replace("Left", "Right")
for f, fn in FINGER.items():
    for p, pn in PHAL.items():
        MAP[f"BipLFinger{f}{p}"] = f"Left{fn}{pn}"
        MAP[f"BipRFinger{f}{p}"] = f"Right{fn}{pn}"


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def world_rots(_arm=None):
    # 파일에 아마추어가 여럿일 수 있어 모두 훑습니다.
    bpy.context.scene.frame_set(1)
    bpy.context.view_layer.update()
    out = {}
    for arm in [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]:
        for src in MAP:
            pb = arm.pose.bones.get(src)
            if pb and src not in out:
                out[src] = (arm.matrix_world @ pb.matrix).to_quaternion()
    return out


def import_fbx_arm(path):
    bpy.ops.import_scene.fbx(filepath=path)
    arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    return max(arms, key=lambda a: len(a.data.bones))


def setup_render(path, focus=None, focus_size=None):
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "STUDIO"
    sc.display.shading.color_type = "VERTEX" if any(o.type == "MESH" and o.data.color_attributes for o in sc.objects) else "MATERIAL"
    sc.render.resolution_x = 420
    sc.render.resolution_y = 600
    sc.render.film_transparent = False
    sc.world = bpy.data.worlds.new("w")
    deps = bpy.context.evaluated_depsgraph_get()
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in sc.objects:
        if o.type != "MESH" or o.name.lower().startswith("icosphere"):
            continue
        ev = o.evaluated_get(deps)
        me = ev.to_mesh()
        for v in me.vertices:
            w = ev.matrix_world @ v.co
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
        ev.to_mesh_clear()
    c = (lo + hi) / 2
    size = max(hi - lo)
    if focus is not None:
        c, size = focus, focus_size
    cam = sc.objects.get("cam") or bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    if cam.name not in sc.collection.objects:
        sc.collection.objects.link(cam)
    sc.camera = cam
    d = Vector((0.55, -1.0, 0.15)).normalized()
    cam.location = c + d * size * 2.1
    cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = 50
    for o in sc.objects:
        if o.type == "MESH" and o.name.lower().startswith("icosphere"):
            o.hide_render = True
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)


# 1) 원본 T포즈와 자세의 월드 회전
clear()
t_rot = world_rots(import_fbx_arm(tpose_path))
clear()
src_arm = import_fbx_arm(pose_path)
p_rot = world_rots(src_arm)
# 원본 자세의 관절 위치(자세 파일에 있는 본만). 원본 캐릭터 FBX는 이 Blender 버전에서 불러오기 오류가 나서 렌더하지 않고,
# 대신 마디 방향을 숫자로 비교합니다.
src_heads = {}
for a in [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]:
    for pb in a.pose.bones:
        src_heads.setdefault(pb.name, (a.matrix_world @ pb.matrix).translation.copy())
# 비교할 마디: (원본 시작, 원본 끝, 우리 본). 우리 본 방향 = 머리 → 꼬리
SEGS = []
for side, S in (("L", "Left"), ("R", "Right")):
    SEGS += [(f"Bip{side}UpperArm", f"Bip{side}Forearm", f"{S}UpperArm"), (f"Bip{side}Forearm", f"Bip{side}Hand", f"{S}LowerArm")]
    for f, fn in FINGER.items():
        SEGS += [(f"Bip{side}Finger{f}", f"Bip{side}Finger{f}1", f"{S}{fn}Proximal"), (f"Bip{side}Finger{f}1", f"Bip{side}Finger{f}2", f"{S}{fn}Intermediate")]
    SEGS += [(f"Bip{side}Thigh", f"Bip{side}Calf", f"{S}UpperLeg"), (f"Bip{side}Calf", f"Bip{side}Foot", f"{S}LowerLeg")]

report = {"pose": os.path.basename(pose_path), "results": []}
for glb in glbs:
    clear()
    bpy.ops.import_scene.gltf(filepath=glb)
    arm = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"][0]
    if arm.animation_data:
        arm.animation_data.action = None
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()
    rest_world = {pb.name: (arm.matrix_world @ pb.bone.matrix_local).to_quaternion() for pb in arm.pose.bones}
    moved, missing = 0, []
    inv = {v: k for k, v in MAP.items()}
    # 부모부터 차례로(본 목록은 부모가 앞)
    for pb in arm.pose.bones:
        src = inv.get(pb.name)
        if src is None:
            continue
        if src not in t_rot or src not in p_rot:
            missing.append(src)
            continue
        delta = p_rot[src] @ t_rot[src].inverted()
        want = delta @ rest_world[pb.name]
        cur = arm.matrix_world @ pb.matrix
        m = want.to_matrix().to_4x4()
        m.translation = cur.translation
        pb.matrix = arm.matrix_world.inverted() @ m
        bpy.context.view_layer.update()
        moved += 1
    name = os.path.splitext(os.path.basename(glb))[0]
    has_helpers = any(pb.name.endswith("Helper") for pb in arm.pose.bones)
    shoulder = arm.matrix_world @ arm.pose.bones["LeftUpperArm"].head
    variants = [("undriven" if has_helpers else "", False)] + ([("driven", True)] if has_helpers else [])
    for tag, drive in variants:
        if drive:
            # 엔진 쪽 "회전 절반 따라 하기" 제약을 흉내 냅니다: 보조 본 = 자식 본 로컬 회전의 절반
            src_of = {"ShoulderHelper": "UpperArm", "ElbowHelper": "LowerArm", "HipHelper": "UpperLeg", "KneeHelper": "LowerLeg"}
            for pb in arm.pose.bones:
                for suf, child in src_of.items():
                    if pb.name.endswith(suf):
                        side = pb.name[: -len(suf)]
                        q = arm.pose.bones[side + child].matrix_basis.to_quaternion()
                        from mathutils import Quaternion
                        pb.rotation_mode = "QUATERNION"
                        pb.rotation_quaternion = Quaternion().slerp(q, 0.5)
            bpy.context.view_layer.update()
        suffix = f"{name}_{tag}" if tag else name
        bpy.ops.object.mode_set(mode="OBJECT")
        setup_render(f"{prefix}_{suffix}.png")
        setup_render(f"{prefix}_{suffix}_shoulder.png", focus=shoulder, focus_size=0.42)
        bpy.context.view_layer.objects.active = arm
        bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    # 마디 방향 비교(원본 자세에 두 끝이 다 있는 마디만)
    errs = {}
    for s0, s1, tb in SEGS:
        if s0 in src_heads and s1 in src_heads and tb in arm.pose.bones:
            ds = (src_heads[s1] - src_heads[s0]).normalized()
            pb = arm.pose.bones[tb]
            dt = ((arm.matrix_world @ pb.tail) - (arm.matrix_world @ pb.head)).normalized()
            errs[tb] = round(math.degrees(ds.angle(dt)), 2)
    report["results"].append({"glb": name, "moved": moved, "compared": len(errs), "maxAngleErrDeg": max(errs.values()) if errs else None, "angleErrDeg": errs})
print("RETARGET " + json.dumps(report, ensure_ascii=False))
