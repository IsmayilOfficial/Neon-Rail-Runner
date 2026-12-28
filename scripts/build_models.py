#!/usr/bin/env python3
"""Headless Blender script to build all stylized cyberpunk 3D GLB assets for Neon Rail Runner.

Blender coordinate convention -> glTF/Three.js:
  Blender +X -> Three.js +X (Right)
  Blender +Y -> Three.js -Z (Forward along track)
  Blender +Z -> Three.js +Y (Up)

Grounded assets have min_z = 0 (minY = 0 on export).
"""
import math
import os
import shutil
import bpy
import bmesh
from mathutils import Vector, Matrix

OUT_DIR = "/workspace/assets/models"
os.makedirs(OUT_DIR, exist_ok=True)

# Copy train hull texture into /tmp for safe Blender loading & WebP packing
TRAIN_TEX_SRC = "/workspace/assets/textures/train_hull_albedo.png"
TRAIN_TEX_TMP = "/tmp/train_hull_albedo.png"
if os.path.exists(TRAIN_TEX_SRC):
    shutil.copy2(TRAIN_TEX_SRC, TRAIN_TEX_TMP)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.35, roughness=0.4, emission_color=None, emission_strength=0.0, tex_path=None):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission_color is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission_color, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if tex_path and os.path.exists(tex_path):
        img = bpy.data.images.load(tex_path, check_existing=True)
        img.pack()
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = img
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def add_box_uvs(bm, scale=1.0):
    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale, co.y * scale
            elif ax >= ay and ax >= az:
                u, v = co.y * scale, co.z * scale
            else:
                u, v = co.x * scale, co.z * scale
            loop[uv_layer].uv = (u, v)


def create_mesh_obj(name, bm, mat_list, location=(0, 0, 0), parent=None, uv_scale=1.0):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    add_box_uvs(bm, scale=uv_scale)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in mat_list:
        mesh.materials.append(m)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    if parent is not None:
        obj.parent = parent
    return obj


def add_beveled_box(bm, center, size, bevel_w=0.02, mat_idx=0, taper_top_x=1.0, taper_top_y=1.0):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    sx, sy, sz = size
    cx, cy, cz = center
    for v in verts:
        x, y, z = v.co.x, v.co.y, v.co.z
        if z > 0:
            x *= taper_top_x
            y *= taper_top_y
        v.co = Vector((cx + x * sx, cy + y * sy, cz + z * sz))
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_idx
    if bevel_w > 0:
        edges = list({e for v in verts for e in v.link_edges})
        res = bmesh.ops.bevel(bm, geom=edges, offset=bevel_w, segments=2, affect='EDGES', clamp_overlap=True)
        for f in res.get("faces", []):
            f.material_index = mat_idx
    return verts


def add_cylinder(bm, center, radius_bot, radius_top, depth, segments=12, axis='Z', mat_idx=0):
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius_bot,
        radius2=radius_top,
        depth=depth,
    )
    verts = ret["verts"]
    rot = Matrix.Identity(4)
    if axis == 'X':
        rot = Matrix.Rotation(math.radians(90), 4, 'Y')
    elif axis == 'Y':
        rot = Matrix.Rotation(math.radians(90), 4, 'X')
    cx, cy, cz = center
    for v in verts:
        p = rot @ v.co
        v.co = Vector((p.x + cx, p.y + cy, p.z + cz))
    for f in {f for v in verts for f in v.link_faces}:
        f.material_index = mat_idx
    return verts


def export_glb(filepath):
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format='GLB',
        export_lights=False,
        export_cameras=False,
        export_image_format='WEBP',
        export_image_quality=85,
        export_apply=False,
    )
    print(f"Exported {filepath}")


# ---------------------------------------------------------------------------
# 1. CYBERNETIC COURIER (Articulated Android, facing +Y in Blender -> -Z in Three)
# ---------------------------------------------------------------------------
def build_courier():
    reset_scene()
    m_armor = make_mat("CourierArmor", (0.14, 0.16, 0.22), metallic=0.65, roughness=0.28)
    m_suit = make_mat("CourierSuit", (0.06, 0.07, 0.10), metallic=0.2, roughness=0.55)
    m_cyan = make_mat("CourierCyan", (0.05, 0.95, 1.0), metallic=0.1, roughness=0.15, emission_color=(0.05, 0.95, 1.0), emission_strength=2.8)
    m_mag = make_mat("CourierMag", (1.0, 0.12, 0.58), metallic=0.1, roughness=0.2, emission_color=(1.0, 0.12, 0.58), emission_strength=2.2)
    m_white = make_mat("CourierPlate", (0.78, 0.84, 0.92), metallic=0.45, roughness=0.25)
    mats = [m_armor, m_suit, m_cyan, m_mag, m_white]

    root = bpy.data.objects.new("CourierRoot", None)
    bpy.context.collection.objects.link(root)

    # Hips pivot at z=0.92
    hips = bpy.data.objects.new("Hips", None)
    bpy.context.collection.objects.link(hips)
    hips.parent = root
    hips.location = (0, 0, 0.92)

    bm = bmesh.new()
    add_beveled_box(bm, (0, 0, 0.02), (0.34, 0.22, 0.16), bevel_w=0.025, mat_idx=1, taper_top_x=1.08)
    add_beveled_box(bm, (0, 0.09, 0.04), (0.28, 0.06, 0.05), bevel_w=0.01, mat_idx=2)
    create_mesh_obj("PelvisMesh", bm, mats, parent=hips)

    # Torso pivot at local z=0.10
    torso = bpy.data.objects.new("Torso", None)
    bpy.context.collection.objects.link(torso)
    torso.parent = hips
    torso.location = (0, 0, 0.10)

    bm = bmesh.new()
    # Lower waist
    add_beveled_box(bm, (0, 0, 0.10), (0.30, 0.21, 0.20), bevel_w=0.025, mat_idx=1, taper_top_x=1.18)
    # Upper chest armor (sleek V-taper)
    add_beveled_box(bm, (0, 0.01, 0.31), (0.42, 0.26, 0.26), bevel_w=0.03, mat_idx=0, taper_top_x=1.12, taper_top_y=0.95)
    # White chest plating
    add_beveled_box(bm, (0, 0.12, 0.33), (0.30, 0.06, 0.17), bevel_w=0.015, mat_idx=4)
    # Glowing cyan core strip on chest & back spine
    add_beveled_box(bm, (0, 0.145, 0.33), (0.14, 0.02, 0.04), bevel_w=0.004, mat_idx=2)
    add_beveled_box(bm, (0, -0.145, 0.28), (0.06, 0.03, 0.24), bevel_w=0.008, mat_idx=2)
    # Collar
    add_cylinder(bm, (0, 0, 0.46), 0.10, 0.08, 0.08, segments=10, mat_idx=1)
    # Shoulder pads
    add_beveled_box(bm, (-0.25, 0, 0.40), (0.13, 0.20, 0.12), bevel_w=0.025, mat_idx=4)
    add_beveled_box(bm, (0.25, 0, 0.40), (0.13, 0.20, 0.12), bevel_w=0.025, mat_idx=4)
    add_beveled_box(bm, (-0.27, 0, 0.40), (0.11, 0.22, 0.03), bevel_w=0.006, mat_idx=3)
    add_beveled_box(bm, (0.27, 0, 0.40), (0.11, 0.22, 0.03), bevel_w=0.006, mat_idx=3)
    # Cybernetic jetpack / thruster pack on back (-Y)
    add_beveled_box(bm, (0, -0.18, 0.30), (0.28, 0.12, 0.28), bevel_w=0.025, mat_idx=0)
    add_cylinder(bm, (-0.08, -0.22, 0.18), 0.045, 0.035, 0.12, segments=10, mat_idx=4)
    add_cylinder(bm, (0.08, -0.22, 0.18), 0.045, 0.035, 0.12, segments=10, mat_idx=4)
    # Thruster glow nozzles
    add_cylinder(bm, (-0.08, -0.22, 0.11), 0.036, 0.030, 0.03, segments=10, mat_idx=2)
    add_cylinder(bm, (0.08, -0.22, 0.11), 0.036, 0.030, 0.03, segments=10, mat_idx=2)
    create_mesh_obj("TorsoMesh", bm, mats, parent=torso)

    # Head pivot at local z=0.49
    head = bpy.data.objects.new("Head", None)
    bpy.context.collection.objects.link(head)
    head.parent = torso
    head.location = (0, 0, 0.49)

    bm = bmesh.new()
    # Sleek helmet cranium
    add_beveled_box(bm, (0, 0.0, 0.14), (0.24, 0.27, 0.26), bevel_w=0.055, mat_idx=4, taper_top_x=0.88, taper_top_y=0.90)
    # Visor wrap (glowing cyan)
    add_beveled_box(bm, (0, 0.095, 0.14), (0.23, 0.10, 0.085), bevel_w=0.02, mat_idx=2)
    # Cheek fins / audio pods
    add_beveled_box(bm, (-0.13, -0.02, 0.13), (0.04, 0.12, 0.10), bevel_w=0.01, mat_idx=0)
    add_beveled_box(bm, (0.13, -0.02, 0.13), (0.04, 0.12, 0.10), bevel_w=0.01, mat_idx=0)
    # Rear aero fin
    add_beveled_box(bm, (0, -0.14, 0.19), (0.05, 0.12, 0.08), bevel_w=0.01, mat_idx=3)
    create_mesh_obj("HeadMesh", bm, mats, parent=head)

    # Arms (pivots at shoulders)
    for side, name in [(-1, "ArmL"), (1, "ArmR")]:
        arm = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(arm)
        arm.parent = torso
        arm.location = (side * 0.27, 0, 0.37)

        bm = bmesh.new()
        add_cylinder(bm, (0, 0, -0.13), 0.052, 0.058, 0.26, segments=10, mat_idx=1)
        add_beveled_box(bm, (0, 0.02, -0.34), (0.10, 0.11, 0.24), bevel_w=0.02, mat_idx=0)
        add_beveled_box(bm, (side * 0.045, 0.02, -0.34), (0.025, 0.06, 0.18), bevel_w=0.005, mat_idx=2)
        add_beveled_box(bm, (0, 0.03, -0.50), (0.08, 0.10, 0.10), bevel_w=0.02, mat_idx=4)
        create_mesh_obj(f"{name}Mesh", bm, mats, parent=arm)

    # Legs (pivots at hip sockets, bottom of boot at z = -0.92 so world z = 0)
    for side, name in [(-1, "LegL"), (1, "LegR")]:
        leg = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(leg)
        leg.parent = hips
        leg.location = (side * 0.12, 0, -0.02)

        bm = bmesh.new()
        # Thigh
        add_beveled_box(bm, (0, 0, -0.20), (0.14, 0.16, 0.36), bevel_w=0.03, mat_idx=0, taper_top_x=1.1)
        # Knee guard
        add_beveled_box(bm, (0, 0.075, -0.40), (0.12, 0.06, 0.10), bevel_w=0.015, mat_idx=4)
        # Shin
        add_beveled_box(bm, (0, -0.01, -0.60), (0.12, 0.14, 0.36), bevel_w=0.025, mat_idx=1, taper_top_x=1.12)
        # Neon shin strip
        add_beveled_box(bm, (side * 0.06, 0.0, -0.60), (0.02, 0.05, 0.26), bevel_w=0.004, mat_idx=2)
        # Boot (bottom at z = -0.90 -> world z = 0.92 - 0.02 - 0.90 = 0.0)
        add_beveled_box(bm, (0, 0.05, -0.83), (0.14, 0.26, 0.14), bevel_w=0.025, mat_idx=4)
        # Glowing sole trim
        add_beveled_box(bm, (0, 0.05, -0.885), (0.15, 0.27, 0.03), bevel_w=0.005, mat_idx=3)
        create_mesh_obj(f"{name}Mesh", bm, mats, parent=leg)

    export_glb(os.path.join(OUT_DIR, "courier.glb"))


# ---------------------------------------------------------------------------
# 2. NEON TRANSIT TRAIN (Facing -Y in Blender -> +Z oncoming in Three.js)
#    Width: 2.30m, Length: 12.0m, Height: 3.0m, min_z = 0
# ---------------------------------------------------------------------------
def build_train():
    reset_scene()
    m_hull = make_mat("TrainHull", (0.20, 0.24, 0.32), metallic=0.6, roughness=0.35, tex_path=TRAIN_TEX_TMP)
    m_dark = make_mat("TrainChassis", (0.07, 0.08, 0.11), metallic=0.5, roughness=0.5)
    m_glass = make_mat("TrainGlass", (0.04, 0.12, 0.18), metallic=0.9, roughness=0.08, emission_color=(0.05, 0.75, 0.95), emission_strength=0.9)
    m_headlight = make_mat("TrainHeadlight", (1.0, 0.95, 0.8), metallic=0.1, roughness=0.1, emission_color=(1.0, 0.92, 0.7), emission_strength=3.5)
    m_neon_cyan = make_mat("TrainNeonCyan", (0.05, 0.95, 1.0), metallic=0.1, roughness=0.2, emission_color=(0.05, 0.95, 1.0), emission_strength=2.6)
    m_neon_mag = make_mat("TrainNeonMag", (1.0, 0.15, 0.55), metallic=0.1, roughness=0.2, emission_color=(1.0, 0.15, 0.55), emission_strength=2.2)
    mats = [m_hull, m_dark, m_glass, m_headlight, m_neon_cyan, m_neon_mag]

    bm = bmesh.new()
    # Undercarriage / bogies (z: 0.0 to 0.55)
    add_beveled_box(bm, (0, 0, 0.30), (2.05, 11.4, 0.52), bevel_w=0.05, mat_idx=1)
    # Wheels
    for wy in [-4.2, -2.6, 2.6, 4.2]:
        add_cylinder(bm, (0, wy, 0.36), 0.36, 0.36, 2.18, segments=14, axis='X', mat_idx=1)
    # Main body (z: 0.55 to 2.95)
    add_beveled_box(bm, (0, 0.2, 1.78), (2.30, 11.2, 2.40), bevel_w=0.14, mat_idx=0, taper_top_x=0.92)
    # Aerodynamic front nose cone (at -Y, facing oncoming player)
    add_beveled_box(bm, (0, -5.65, 1.55), (2.16, 0.95, 1.92), bevel_w=0.16, mat_idx=0, taper_top_x=0.86, taper_top_y=0.65)
    # Front bumper cowcatcher
    add_beveled_box(bm, (0, -6.05, 0.50), (2.22, 0.45, 0.42), bevel_w=0.06, mat_idx=1)
    # Windshield (-Y front)
    add_beveled_box(bm, (0, -5.88, 2.12), (1.82, 0.32, 0.72), bevel_w=0.04, mat_idx=2)
    # Bright headlights (-Y front)
    add_beveled_box(bm, (-0.72, -6.12, 1.05), (0.38, 0.12, 0.18), bevel_w=0.02, mat_idx=3)
    add_beveled_box(bm, (0.72, -6.12, 1.05), (0.38, 0.12, 0.18), bevel_w=0.02, mat_idx=3)
    # Glowing front cyan grille strip
    add_beveled_box(bm, (0, -6.13, 1.38), (1.76, 0.08, 0.08), bevel_w=0.015, mat_idx=4)
    # Side windows & glowing side neon strips
    for side in (-1, 1):
        add_beveled_box(bm, (side * 1.13, 0.1, 1.98), (0.06, 9.6, 0.62), bevel_w=0.015, mat_idx=2)
        add_beveled_box(bm, (side * 1.15, 0.1, 1.35), (0.06, 10.6, 0.10), bevel_w=0.015, mat_idx=4)
        add_beveled_box(bm, (side * 1.09, 0.1, 2.68), (0.06, 10.4, 0.08), bevel_w=0.01, mat_idx=5)
    # Roof walkways / HVAC pods (flat enough to run on at y=3.0!)
    add_beveled_box(bm, (0, 0.0, 2.98), (1.75, 10.6, 0.08), bevel_w=0.02, mat_idx=1)
    add_beveled_box(bm, (0, -2.5, 3.02), (1.25, 1.8, 0.06), bevel_w=0.015, mat_idx=4)
    add_beveled_box(bm, (0, 2.5, 3.02), (1.25, 1.8, 0.06), bevel_w=0.015, mat_idx=4)
    # Rear tail lights (+Y)
    add_beveled_box(bm, (-0.72, 5.82, 1.35), (0.38, 0.08, 0.16), bevel_w=0.015, mat_idx=5)
    add_beveled_box(bm, (0.72, 5.82, 1.35), (0.38, 0.08, 0.16), bevel_w=0.015, mat_idx=5)

    create_mesh_obj("NeonTrain", bm, mats, uv_scale=0.25)
    export_glb(os.path.join(OUT_DIR, "train.glb"))


# ---------------------------------------------------------------------------
# 3. TRAIN RAMP CAR (Sloped ramp from z=0 at y=-4.5 up to z=3.0 at y=+4.5)
# ---------------------------------------------------------------------------
def build_train_ramp():
    reset_scene()
    m_hull = make_mat("RampHull", (0.18, 0.22, 0.28), metallic=0.6, roughness=0.38, tex_path=TRAIN_TEX_TMP)
    m_dark = make_mat("RampDeck", (0.09, 0.11, 0.15), metallic=0.5, roughness=0.45)
    m_cyan = make_mat("RampCyan", (0.05, 0.95, 1.0), metallic=0.1, roughness=0.2, emission_color=(0.05, 0.95, 1.0), emission_strength=2.8)
    m_amber = make_mat("RampAmber", (1.0, 0.65, 0.05), metallic=0.2, roughness=0.25, emission_color=(1.0, 0.6, 0.05), emission_strength=2.0)
    mats = [m_hull, m_dark, m_cyan, m_amber]

    bm = bmesh.new()
    # Wedge ramp geometry: y from -4.5 (low front) to +4.5 (high back, z=3.0)
    w = 1.12
    v0 = bm.verts.new((-w, -4.5, 0.0))
    v1 = bm.verts.new((w, -4.5, 0.0))
    v2 = bm.verts.new((w, 4.5, 0.0))
    v3 = bm.verts.new((-w, 4.5, 0.0))
    v4 = bm.verts.new((-w, -4.5, 0.22))
    v5 = bm.verts.new((w, -4.5, 0.22))
    v6 = bm.verts.new((w, 4.5, 3.0))
    v7 = bm.verts.new((-w, 4.5, 3.0))

    faces = [
        (v0, v3, v2, v1, 1),  # bottom
        (v4, v5, v6, v7, 1),  # sloped deck
        (v0, v1, v5, v4, 3),  # front lip
        (v2, v3, v7, v6, 0),  # rear wall
        (v0, v4, v7, v3, 0),  # left side
        (v1, v2, v6, v5, 0),  # right side
    ]
    for a, b, c, d, midx in faces:
        f = bm.faces.new((a, b, c, d))
        f.material_index = midx

    # Glowing chevron guide bars along the ramp surface
    for i in range(5):
        frac = (i + 0.5) / 5.0
        ry = -4.5 + frac * 9.0
        rz = 0.22 + frac * (3.0 - 0.22) + 0.03
        add_beveled_box(bm, (0, ry, rz), (1.75, 0.22, 0.05), bevel_w=0.01, mat_idx=2)

    # Side guide rails
    for side in (-1, 1):
        add_beveled_box(bm, (side * 1.14, 0.0, 0.35), (0.08, 8.8, 0.35), bevel_w=0.015, mat_idx=3)

    create_mesh_obj("TrainRamp", bm, mats, uv_scale=0.25)
    export_glb(os.path.join(OUT_DIR, "train_ramp.glb"))


# ---------------------------------------------------------------------------
# 4. PURSUIT DRONE (Menacing hovering hunter chasing player, facing +Y)
# ---------------------------------------------------------------------------
def build_pursuit_drone():
    reset_scene()
    m_body = make_mat("PursuitBody", (0.08, 0.09, 0.13), metallic=0.75, roughness=0.25)
    m_trim = make_mat("PursuitTrim", (0.24, 0.26, 0.34), metallic=0.7, roughness=0.3)
    m_red = make_mat("PursuitEye", (1.0, 0.08, 0.18), metallic=0.1, roughness=0.1, emission_color=(1.0, 0.08, 0.18), emission_strength=3.6)
    m_glow = make_mat("PursuitThruster", (1.0, 0.35, 0.05), metallic=0.1, roughness=0.2, emission_color=(1.0, 0.35, 0.05), emission_strength=2.8)
    mats = [m_body, m_trim, m_red, m_glow]

    bm = bmesh.new()
    # Sleek angular central fuselage (centered around z=0.45, min_z >= 0)
    add_beveled_box(bm, (0, 0.0, 0.50), (0.95, 1.35, 0.42), bevel_w=0.08, mat_idx=0, taper_top_x=0.78, taper_top_y=0.82)
    # Forward armored beak (+Y)
    add_beveled_box(bm, (0, 0.65, 0.46), (0.58, 0.45, 0.28), bevel_w=0.06, mat_idx=1, taper_top_x=0.72)
    # Glowing crimson scanner visor (+Y front)
    add_beveled_box(bm, (0, 0.86, 0.48), (0.46, 0.10, 0.12), bevel_w=0.02, mat_idx=2)
    # Twin ducted hover turbine pods left & right
    for side in (-1, 1):
        add_beveled_box(bm, (side * 0.72, -0.05, 0.48), (0.42, 0.88, 0.28), bevel_w=0.05, mat_idx=1)
        add_cylinder(bm, (side * 0.72, -0.05, 0.32), 0.18, 0.15, 0.16, segments=12, mat_idx=3)
        # Swept stabilizer winglet
        add_beveled_box(bm, (side * 0.98, -0.25, 0.62), (0.28, 0.55, 0.06), bevel_w=0.015, mat_idx=0)
        # Glowing red wingtip accent
        add_beveled_box(bm, (side * 1.12, -0.25, 0.62), (0.05, 0.46, 0.04), bevel_w=0.008, mat_idx=2)
    # Rear thruster nozzle (-Y)
    add_cylinder(bm, (0, -0.72, 0.50), 0.18, 0.14, 0.20, segments=12, axis='Y', mat_idx=3)

    create_mesh_obj("PursuitDrone", bm, mats, uv_scale=0.5)
    export_glb(os.path.join(OUT_DIR, "pursuit_drone.glb"))


# ---------------------------------------------------------------------------
# 5. PATROL DRONE (Security drone projecting laser barriers across lanes)
# ---------------------------------------------------------------------------
def build_patrol_drone():
    reset_scene()
    m_shell = make_mat("PatrolShell", (0.14, 0.16, 0.22), metallic=0.7, roughness=0.28)
    m_white = make_mat("PatrolPlate", (0.72, 0.78, 0.86), metallic=0.45, roughness=0.3)
    m_mag = make_mat("PatrolLaser", (1.0, 0.08, 0.52), metallic=0.1, roughness=0.1, emission_color=(1.0, 0.08, 0.52), emission_strength=3.5)
    m_cyan = make_mat("PatrolSensor", (0.1, 0.9, 1.0), metallic=0.1, roughness=0.15, emission_color=(0.1, 0.9, 1.0), emission_strength=2.4)
    mats = [m_shell, m_white, m_mag, m_cyan]

    bm = bmesh.new()
    # Octagonal core chassis
    add_cylinder(bm, (0, 0, 0.40), 0.42, 0.36, 0.34, segments=8, mat_idx=0)
    add_cylinder(bm, (0, 0, 0.62), 0.34, 0.18, 0.14, segments=8, mat_idx=1)
    # Sensor ring
    add_cylinder(bm, (0, 0, 0.40), 0.46, 0.46, 0.07, segments=12, mat_idx=3)
    # Lower hover ring
    add_cylinder(bm, (0, 0, 0.16), 0.22, 0.28, 0.14, segments=10, mat_idx=0)
    # Twin side laser emitter pods (left & right along X)
    for side in (-1, 1):
        add_beveled_box(bm, (side * 0.55, 0, 0.38), (0.30, 0.22, 0.20), bevel_w=0.03, mat_idx=1)
        add_cylinder(bm, (side * 0.72, 0, 0.38), 0.07, 0.05, 0.12, segments=10, axis='X', mat_idx=2)
    # Front eye (-Y facing player)
    add_beveled_box(bm, (0, -0.40, 0.42), (0.24, 0.10, 0.10), bevel_w=0.02, mat_idx=2)

    create_mesh_obj("PatrolDrone", bm, mats, uv_scale=0.6)
    export_glb(os.path.join(OUT_DIR, "patrol_drone.glb"))


# ---------------------------------------------------------------------------
# 6. SECURITY BARRIERS (Low = jump over, High = slide under)
# ---------------------------------------------------------------------------
def build_barrier_low():
    reset_scene()
    m_metal = make_mat("BarrierMetal", (0.14, 0.16, 0.20), metallic=0.7, roughness=0.35)
    m_amber = make_mat("BarrierAmber", (1.0, 0.55, 0.05), metallic=0.1, roughness=0.2, emission_color=(1.0, 0.52, 0.04), emission_strength=2.8)
    m_hazard = make_mat("BarrierHazard", (0.95, 0.72, 0.08), metallic=0.25, roughness=0.35)
    mats = [m_metal, m_amber, m_hazard]

    bm = bmesh.new()
    # Twin heavy stanchion bases (grounded at z=0)
    for side in (-1, 1):
        add_beveled_box(bm, (side * 1.05, 0, 0.12), (0.34, 0.50, 0.24), bevel_w=0.03, mat_idx=0)
        add_beveled_box(bm, (side * 1.05, 0, 0.58), (0.20, 0.24, 0.78), bevel_w=0.025, mat_idx=0)
        add_beveled_box(bm, (side * 1.05, 0, 1.00), (0.22, 0.26, 0.08), bevel_w=0.015, mat_idx=1)
    # Main horizontal barricade beam (top at ~1.02m -> clearable with jump)
    add_beveled_box(bm, (0, 0, 0.68), (2.10, 0.18, 0.34), bevel_w=0.025, mat_idx=2)
    # Glowing energy laser bars
    add_beveled_box(bm, (0, 0, 0.92), (1.96, 0.08, 0.08), bevel_w=0.015, mat_idx=1)
    add_beveled_box(bm, (0, 0, 0.38), (1.96, 0.08, 0.08), bevel_w=0.015, mat_idx=1)

    create_mesh_obj("BarrierLow", bm, mats, uv_scale=0.5)
    export_glb(os.path.join(OUT_DIR, "barrier_low.glb"))


def build_barrier_high():
    reset_scene()
    m_metal = make_mat("HighBarrierMetal", (0.13, 0.15, 0.21), metallic=0.7, roughness=0.35)
    m_mag = make_mat("HighBarrierMag", (1.0, 0.08, 0.45), metallic=0.1, roughness=0.18, emission_color=(1.0, 0.08, 0.45), emission_strength=3.0)
    m_plate = make_mat("HighBarrierPlate", (0.22, 0.25, 0.34), metallic=0.55, roughness=0.3)
    mats = [m_metal, m_mag, m_plate]

    bm = bmesh.new()
    # Tall side pylons (grounded at z=0, height=2.85m, clear gap underneath up to z=1.22m for sliding!)
    for side in (-1, 1):
        add_beveled_box(bm, (side * 1.12, 0, 0.14), (0.36, 0.52, 0.28), bevel_w=0.03, mat_idx=0)
        add_beveled_box(bm, (side * 1.12, 0, 1.50), (0.22, 0.26, 2.55), bevel_w=0.025, mat_idx=0)
        add_beveled_box(bm, (side * 1.12, 0, 2.82), (0.26, 0.30, 0.10), bevel_w=0.02, mat_idx=1)
    # Overhead security gate header (z from 1.25 to 2.65 -> hits standing player, cleared by sliding!)
    add_beveled_box(bm, (0, 0, 2.25), (2.35, 0.28, 0.72), bevel_w=0.035, mat_idx=2)
    # Lower glowing magenta laser curtain bars (z = 1.32 and z = 1.65)
    add_beveled_box(bm, (0, 0, 1.32), (2.06, 0.10, 0.10), bevel_w=0.015, mat_idx=1)
    add_beveled_box(bm, (0, 0, 1.62), (2.06, 0.10, 0.10), bevel_w=0.015, mat_idx=1)
    # Glowing warning strip on top beam
    add_beveled_box(bm, (0, -0.15, 2.25), (1.92, 0.04, 0.22), bevel_w=0.008, mat_idx=1)

    create_mesh_obj("BarrierHigh", bm, mats, uv_scale=0.5)
    export_glb(os.path.join(OUT_DIR, "barrier_high.glb"))


# ---------------------------------------------------------------------------
# 7. COLLECTIBLES: NEON DATA SHARD & NITRO CHARGE CELL
# ---------------------------------------------------------------------------
def build_shard():
    reset_scene()
    m_crystal = make_mat("ShardCyan", (0.1, 0.98, 1.0), metallic=0.2, roughness=0.08, emission_color=(0.08, 0.95, 1.0), emission_strength=3.2)
    m_core = make_mat("ShardCore", (0.85, 1.0, 1.0), metallic=0.1, roughness=0.05, emission_color=(0.8, 1.0, 1.0), emission_strength=4.0)
    mats = [m_crystal, m_core]

    bm = bmesh.new()
    # Elongated faceted double-pyramid data crystal centered at z=0.45
    add_cylinder(bm, (0, 0, 0.64), 0.24, 0.01, 0.38, segments=6, mat_idx=0)
    add_cylinder(bm, (0, 0, 0.26), 0.01, 0.24, 0.38, segments=6, mat_idx=0)
    # Center energy band
    add_cylinder(bm, (0, 0, 0.45), 0.27, 0.27, 0.07, segments=6, mat_idx=1)

    create_mesh_obj("DataShard", bm, mats, uv_scale=1.0)
    export_glb(os.path.join(OUT_DIR, "shard.glb"))


def build_nitro_cell():
    reset_scene()
    m_cap = make_mat("NitroCap", (0.15, 0.17, 0.22), metallic=0.8, roughness=0.25)
    m_gold = make_mat("NitroGold", (1.0, 0.72, 0.05), metallic=0.2, roughness=0.1, emission_color=(1.0, 0.65, 0.05), emission_strength=3.8)
    m_mag = make_mat("NitroRing", (1.0, 0.12, 0.65), metallic=0.2, roughness=0.15, emission_color=(1.0, 0.12, 0.65), emission_strength=3.2)
    mats = [m_cap, m_gold, m_mag]

    bm = bmesh.new()
    # Canister core
    add_cylinder(bm, (0, 0, 0.55), 0.22, 0.22, 0.62, segments=12, mat_idx=1)
    # End caps
    add_cylinder(bm, (0, 0, 0.90), 0.27, 0.20, 0.14, segments=12, mat_idx=0)
    add_cylinder(bm, (0, 0, 0.20), 0.20, 0.27, 0.14, segments=12, mat_idx=0)
    # Glowing energy rings
    add_cylinder(bm, (0, 0, 0.70), 0.28, 0.28, 0.06, segments=12, mat_idx=2)
    add_cylinder(bm, (0, 0, 0.40), 0.28, 0.28, 0.06, segments=12, mat_idx=2)

    create_mesh_obj("NitroCell", bm, mats, uv_scale=1.0)
    export_glb(os.path.join(OUT_DIR, "nitro_cell.glb"))


if __name__ == "__main__":
    build_courier()
    build_train()
    build_train_ramp()
    build_pursuit_drone()
    build_patrol_drone()
    build_barrier_low()
    build_barrier_high()
    build_shard()
    build_nitro_cell()
    print("All Neon Rail Runner GLB models built successfully!")
