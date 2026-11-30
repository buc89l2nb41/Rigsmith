# Blender 헤드리스로 GLB를 불러와 확인합니다(선택 기능).
# 실행: blender --background --factory-startup --python scripts/blender/verify_glb.py -- out/a.glb out/b.glb
# 출력: 파일마다 본 수, 정점 수, 정점 그룹 수, 웨이트 합 오차, 동작(액션) 이름과 프레임 범위를 JSON 한 줄로 냅니다.
import json
import sys

import bpy

files = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
for path in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    out = {"file": path, "armatures": len(arms), "meshes": len(meshes)}
    if arms:
        out["bones"] = len(arms[0].data.bones)
    if meshes:
        m = meshes[0]
        out["vertices"] = len(m.data.vertices)
        out["triangles"] = sum(len(p.vertices) - 2 for p in m.data.polygons)
        out["vertexGroups"] = len(m.vertex_groups)
        worst = 0.0
        zero = 0
        over4 = 0
        for v in m.data.vertices:
            s = sum(g.weight for g in v.groups)
            if s == 0:
                zero += 1
            worst = max(worst, abs(s - 1.0))
            if len([g for g in v.groups if g.weight > 0]) > 4:
                over4 += 1
        out["weightSumMaxError"] = round(worst, 6)
        out["zeroWeightVertices"] = zero
        out["over4Influences"] = over4
        out["hasColor"] = len(m.data.color_attributes) > 0
    out["actions"] = sorted(
        f"{a.name}:{a.frame_range[0]:.0f}-{a.frame_range[1]:.0f}" for a in bpy.data.actions
    )
    print("RIGSMITH_VERIFY " + json.dumps(out, ensure_ascii=False))
