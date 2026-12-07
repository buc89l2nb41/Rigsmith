# 생성 GLB 가져오기 시험용 메시(비사람형)를 Blender에서 만듭니다. Rigsmith 뼈대·부품과는 상관없이, 공·관으로 모양을 잡고
# 복셀 리메시로 한 겹 표면을 만든 뒤 정점색을 칠해 GLB로 냅니다. 뼈대·웨이트는 없습니다(바깥에서 만든 모델 흉내).
#   blender --background --factory-startup --python scripts/blender/make_import_tests.py -- <출력 폴더>
# 메시 7가지: 네발 짐승(quadruped), 딱정벌레(beetle, 다리 6), 문어(octopus, 팔 8), 물고기(fish, 머리가 -X),
#             뱀(snake), 선 촉수(tentacle), 산호(coral)
import bpy, bmesh, math, sys, os
from mathutils import Vector, Matrix

out = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else 'library/import-tests'
os.makedirs(out, exist_ok=True)


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def ball(c, r, sy=None, sz=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=1, location=c)
    o = bpy.context.object
    o.scale = (r, sy if sy is not None else r, sz if sz is not None else r)
    return o


def tube(a, b, r0, r1=None):
    """a → b 관(양 끝 공). 끝으로 가늘어지면 r1"""
    r1 = r0 if r1 is None else r1
    a, b = Vector(a), Vector(b)
    d = b - a
    n = max(2, int(d.length / (min(r0, r1) * 0.8)))
    objs = []
    for i in range(n + 1):
        t = i / n
        objs.append(ball(a + d * t, r0 + (r1 - r0) * t))
    return objs


def path(pts, r0, r1):
    """점 여러 개를 잇는 관(반지름 r0 → r1)"""
    objs = []
    L = sum((Vector(pts[i + 1]) - Vector(pts[i])).length for i in range(len(pts) - 1))
    acc = 0
    for i in range(len(pts) - 1):
        l = (Vector(pts[i + 1]) - Vector(pts[i])).length
        ra = r0 + (r1 - r0) * acc / L
        rb = r0 + (r1 - r0) * (acc + l) / L
        objs += tube(pts[i], pts[i + 1], ra, rb)
        acc += l
    return objs


def finish(name, voxel, color_fn, faces=24000):
    objs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.object
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    m = o.modifiers.new('r', 'REMESH'); m.mode = 'VOXEL'; m.voxel_size = voxel
    bpy.ops.object.modifier_apply(modifier='r')
    s = o.modifiers.new('s', 'SMOOTH'); s.factor = 0.6; s.iterations = 6
    bpy.ops.object.modifier_apply(modifier='s')
    if len(o.data.polygons) > faces:
        dm = o.modifiers.new('d', 'DECIMATE'); dm.ratio = faces / len(o.data.polygons)
        bpy.ops.object.modifier_apply(modifier='d')
    me = o.data
    ca = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    for v in me.vertices:
        c = color_fn(o.matrix_world @ v.co)
        ca.data[v.index].color = (c[0], c[1], c[2], 1)
    me.color_attributes.active_color = ca
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    attr = nt.nodes.new('ShaderNodeVertexColor'); attr.layer_name = 'Col'
    nt.links.new(attr.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    me.materials.append(mat)
    o.name = name
    path_ = os.path.join(out, f'{name}.glb')
    kw = dict(filepath=path_, export_format='GLB', use_selection=False, export_yup=True)
    try:
        bpy.ops.export_scene.gltf(**kw, export_vertex_color='ACTIVE')
    except TypeError:
        bpy.ops.export_scene.gltf(**kw, export_colors=True)
    print(f'{name}: {len(me.vertices)} verts, {len(me.polygons)} faces → {path_}')


# Blender는 Z가 위입니다. 아래 좌표는 (x 왼쪽, y 앞, z 위)로 적고, glTF 내보내기가 Y-위로 바꿉니다(앞 +Y → glTF -Z라서 앞을 -Y로 적음).
def P(x, fwd, up):
    return (x, -fwd, up)


def lerp(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


# 1. 네발 짐승: 몸통 길이 약 0.7m, 등 높이 0.55m, 꼬리, 목·머리
clear()
ball(P(0, 0, 0.5), 0.15, 0.36, 0.16)
ball(P(0, 0.24, 0.52), 0.15, 0.15, 0.17)
path([P(0, 0.3, 0.56), P(0, 0.42, 0.7)], 0.08, 0.07)
ball(P(0, 0.5, 0.74), 0.1, 0.12, 0.09)
ball(P(0, 0.62, 0.71), 0.05, 0.07, 0.045)
for ex in (1, -1): ball(P(ex * 0.06, 0.48, 0.84), 0.025, 0.02, 0.06)
for sx in (1, -1):
    for fz, bend in ((0.24, -0.03), (-0.26, 0.05)):
        path([P(sx * 0.1, fz, 0.45), P(sx * 0.11, fz + bend, 0.24), P(sx * 0.11, fz, 0.03)], 0.055, 0.038)
        ball(P(sx * 0.11, fz + 0.025, 0.025), 0.04, 0.055, 0.025)
path([P(0, -0.34, 0.55), P(0, -0.48, 0.62), P(0, -0.6, 0.6)], 0.035, 0.018)
finish('quadruped', 0.006, lambda c: (0.45, 0.3, 0.18) if c.z > 0.3 else (0.3, 0.2, 0.12))

# 2. 딱정벌레: 몸 길이 약 0.24m, 다리 6개(무릎이 위로 굽은 벌린 다리)
clear()
ball(P(0, -0.03, 0.08), 0.075, 0.1, 0.055)
ball(P(0, 0.08, 0.075), 0.06, 0.045, 0.045)
ball(P(0, 0.13, 0.065), 0.035, 0.03, 0.03)
for sx in (1, -1):
    for i, (hz, fz) in enumerate(((0.07, 0.17), (0.02, 0.03), (-0.04, -0.13))):
        hip = P(sx * 0.05, hz, 0.06)
        knee = P(sx * 0.12, (hz + fz) / 2, 0.11)
        foot = P(sx * 0.2, fz, 0.005)
        path([hip, knee, foot], 0.013, 0.008)
finish('beetle', 0.0025, lambda c: (0.1, 0.12, 0.1) if c.z > 0.05 else (0.25, 0.15, 0.08))

# 3. 문어: 외투막(위로 솟은 머리) + 팔 8개(바닥에 펼침, 끝이 휨). 팔 각도는 틀과 20° 어긋나게 둡니다.
clear()
ball(P(0, 0, 0.16), 0.13, 0.13, 0.11)
ball(P(0, -0.03, 0.32), 0.12, 0.13, 0.15)
for ex in (1, -1): ball(P(ex * 0.07, 0.1, 0.2), 0.03)
for i in range(8):
    a = 2 * math.pi * i / 8 + math.radians(20)
    out_ = (math.sin(a), math.cos(a))
    curl = 0.25 * (1 if i % 2 else -1)
    pts = []
    for k in range(7):
        t = k / 6
        r = 0.1 + 0.5 * t
        aa = a + curl * t * t
        h = 0.11 * (1 - t) ** 2 + 0.02
        pts.append(P(r * math.sin(aa), r * math.cos(aa), h))
    path(pts, 0.04, 0.012)
finish('octopus', 0.004, lambda c: (0.75, 0.32, 0.28) if c.z > 0.05 else (0.85, 0.55, 0.45))

# 4. 물고기: 길이 약 0.6m, 머리가 -X(옆으로 누운 방향을 자동으로 돌리는지 시험)
clear()
def F(fwd, side, up):  # 앞 = -X
    return (-fwd, side, up)
bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1, location=F(0.02, 0, 0.3))
bpy.context.object.scale = (0.24, 0.04, 0.09)  # 몸(앞뒤로 긴 타원체)
path([F(-0.16, 0, 0.3), F(-0.25, 0, 0.3)], 0.03, 0.015)  # 꼬리자루
ball(F(-0.28, 0, 0.36), 0.03, 0.008, 0.07)
ball(F(-0.28, 0, 0.24), 0.03, 0.008, 0.07)
ball(F(0.0, 0, 0.4), 0.08, 0.008, 0.04)
for s in (1, -1): ball(F(0.12, s * 0.05, 0.26), 0.04, 0.03, 0.008)
finish('fish', 0.003, lambda c: (0.3, 0.45, 0.6) if c.z > 0.28 else (0.85, 0.82, 0.65))

# 5. 뱀: 길이 약 1.4m, 바닥에 누워 살짝 굽이침, 머리가 앞(+)
clear()
pts = [P(0.06 * math.sin(t * 2 * math.pi * 1.2), -0.65 + 1.3 * t, 0.035) for t in [i / 16 for i in range(17)]]
path(pts, 0.012, 0.04)
ball(P(0.06 * math.sin(2 * math.pi * 1.2), 0.68, 0.035), 0.05, 0.07, 0.035)
finish('snake', 0.003, lambda c: (0.35, 0.45, 0.2))

# 6. 선 촉수: 키 약 0.9m, 위로 갈수록 가늘고 살짝 휨
clear()
pts = [P(0.08 * t * t, 0.03 * t, 0.9 * t) for t in [i / 10 for i in range(11)]]
path(pts, 0.06, 0.015)
ball(P(0, 0, 0.02), 0.09, 0.09, 0.03)
finish('tentacle', 0.004, lambda c: (0.6, 0.3, 0.55) if c.z > 0.1 else (0.45, 0.2, 0.4))

# 7. 산호(가지): 줄기 + 세 갈래 + 두 번째 갈래
clear()
def branch(a, d, l, r, depth):
    b = (a[0] + d[0] * l, a[1] + d[1] * l, a[2] + d[2] * l)
    tube(a, b, r, r * 0.7)
    if depth == 0: return
    for k in range(3):
        ang = 2 * math.pi * k / 3 + depth
        sp = math.radians(35)
        nd = Vector((math.sin(sp) * math.cos(ang), math.sin(sp) * math.sin(ang), math.cos(sp)))
        nd = (Vector(d) * 0.6 + nd).normalized()
        branch(b, tuple(nd), l * 0.7, r * 0.6, depth - 1)
branch((0, 0, 0), (0, 0, 1), 0.3, 0.05, 2)
finish('coral', 0.004, lambda c: (0.9, 0.5, 0.45) if c.z > 0.5 else (0.75, 0.4, 0.4))
