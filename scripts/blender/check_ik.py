# IK 타깃 본이 동작 클립에서 손끝(Hand 꼬리)·발목(LowerLeg 꼬리)을 따라가는지 확인합니다(선택 기능).
# 실행: blender --background --factory-startup --python scripts/blender/check_ik.py -- file.glb
# Blender 불러오기 도구는 뼈 길이를 추정해 꼬리를 바꾸므로, 꼬리 대신 가까운 뼈의 머리로 비교합니다.
# 손: 가운뎃손가락 첫 마디 머리(손 IK와 옆으로 약 1.2cm 떨어진 자리), 발: Foot 머리(= 발목)
import sys, json, bpy
path = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=path)
arm = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"][0]
pb = arm.pose.bones
pairs = {"LeftHandIK": "LeftMiddleProximal", "RightHandIK": "RightMiddleProximal", "LeftFootIK": "LeftFoot", "RightFootIK": "RightFoot"}
out = {}
for act in bpy.data.actions:
    arm.animation_data.action = act
    if hasattr(arm.animation_data, "action_slot") and len(act.slots):
        arm.animation_data.action_slot = act.slots[0]
    worst = {}
    f0, f1 = int(act.frame_range[0]), int(act.frame_range[1])
    moved = {}
    for f in range(f0, f1 + 1, max(1, (f1 - f0) // 8)):
        bpy.context.scene.frame_set(f)
        for ik, ref in pairs.items():
            a = arm.matrix_world @ pb[ik].head
            # 손 IK = 손 뼈 꼬리 = 가운뎃손가락 첫 마디 근처, 발 IK = 발목 = Foot 머리
            b = arm.matrix_world @ pb[ref].head
            worst[ik] = max(worst.get(ik, 0), (a - b).length)
            moved.setdefault(ik, []).append(a.copy())
    out[act.name] = {k: round(v * 1000, 2) for k, v in worst.items()}
    out[act.name + "_ikTravelMm"] = {k: round(max((p - v[0]).length for p in v) * 1000, 1) for k, v in moved.items()}
print("IKCHECK " + json.dumps(out))
