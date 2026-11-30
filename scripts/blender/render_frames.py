# GLB를 불러와 동작 클립의 몇 프레임을 Workbench로 렌더합니다(선택 기능, 확인용).
# 실행: blender --background --factory-startup --python scripts/blender/render_frames.py -- in.glb out_prefix Walk 0,7,13,20
import sys
import math
import bpy

args = sys.argv[sys.argv.index("--") + 1:]
path, prefix, action_name, frames = args[0], args[1], args[2], [int(x) for x in args[3].split(",")]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=path)
arm = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"][0]
act = bpy.data.actions.get(action_name)
if arm.animation_data is None:
    arm.animation_data_create()
arm.animation_data.action = act
# 첫 액션 슬롯을 씁니다(Blender 4.4+ 슬롯 방식)
if hasattr(arm.animation_data, "action_slot") and act is not None and len(act.slots):
    arm.animation_data.action_slot = act.slots[0]
for o in bpy.context.scene.objects:
    if o.type == "MESH" and not o.data.vertex_colors and o.name.lower().startswith("icosphere"):
        o.hide_render = True
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.color_type = "VERTEX"
scene.display.shading.light = "STUDIO"
scene.render.resolution_x = 480
scene.render.resolution_y = 640
cam_data = bpy.data.cameras.new("cam")
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
# glTF +Z 앞 → Blender -Y 앞. 오른쪽 옆에서 봅니다.
cam.location = (3.2, -1.6, 1.0)
cam.rotation_euler = (math.radians(88), 0, math.radians(63))
cam_data.lens = 40
world = bpy.data.worlds.new("w")
scene.world = world
for f in frames:
    scene.frame_set(f)
    scene.render.filepath = f"{prefix}_{action_name}_{f:03d}.png"
    bpy.ops.render.render(write_still=True)
print("RIGSMITH_RENDER done", len(frames))
