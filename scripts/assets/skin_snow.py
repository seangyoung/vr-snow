"""Bind the baked, reduced Snow mesh in its seated pose, preserving both UV sets.

Called after build_snow_character.py finishes its static export. Can also run
standalone in Blender with an existing unskinned export (see SOURCE.md).
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

import bpy
from mathutils import Vector, geometry
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[2]
ASSET = ROOT / 'assets/snow-character'
OUTPUT = ROOT / 'public/models/snow-character.glb'


def gltf_point(point):
    return Vector((point.x, point.z, -point.y))


def weight_sampler(name, rig):
    """Interpolate the evaluated source's deform groups across decimated triangles."""
    obj = bpy.data.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = obj.data
    positions = [gltf_point(obj.matrix_world @ v.co) for v in mesh.vertices]
    groups = {g.index: g.name for g in obj.vertex_groups if g.name in rig.pose.bones}
    weights = [[(groups[g.group], g.weight) for g in v.groups if g.group in groups]
               for v in mesh.vertices]
    faces = [tuple(t.vertices) for t in mesh.loop_triangles]
    tree = BVHTree.FromPolygons(positions, faces, all_triangles=True)
    basis = [Vector(axis) for axis in [(1,0,0), (0,1,0), (0,0,1)]]

    def sample(point):
        nearest, _, face, distance = tree.find_nearest(point)
        if distance > .025:
            raise ValueError(f'{name}: point {point} is {distance} m from source')
        tri = faces[face]
        factors = geometry.barycentric_transform(nearest, *(positions[i] for i in tri), *basis)
        result = {}
        for i, factor in zip(tri, factors):
            for bone, weight in weights[i]:
                result[bone] = result.get(bone, 0) + weight * max(0, factor)
        return result
    return sample


def pack_weights(weights, indices):
    # glTF normalized bytes sum to exactly 255. Retain at most four influences.
    pairs = sorted(((w, indices[b]) for b, w in weights.items() if w > .00001), reverse=True)[:4]
    if not pairs:
        raise ValueError('Missing source weights')
    total = sum(w for w, _ in pairs)
    values = [round(w * 255 / total) for w, _ in pairs]
    values[0] += 255 - sum(values)
    joints = [i if value else 0 for (_, i), value in zip(pairs, values)]
    return bytes(joints).ljust(4, b'\0'), bytes(values).ljust(4, b'\0')


def bind_snow(source_glb):
    source = ASSET / 'snow-source.blend'
    report = json.loads((ASSET / 'build-report.json').read_text())
    assert report['sourceSha256'] == hashlib.sha256(source.read_bytes()).hexdigest()
    # Read the existing material batches directly. Round-tripping them through
    # Blender's importer can change normals, UVs and baked vertex colours.
    raw = source_glb.read_bytes()
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    assert (magic, version, size, kind) == (b'glTF', 2, len(raw), b'JSON')
    doc = json.loads(raw[20:20+length])
    if doc.get('skins'):
        raise ValueError('Run the geometry build first or supply an unskinned Snow GLB')
    buf = bytearray(raw[28+length:])
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False, use_scripts=False)
    rig = bpy.data.objects['Snow authoring rig']
    skin = weight_sampler('Snow anatomy', rig)
    suit = weight_sampler('Snow tailored coat and trousers', rig)
    shoes = weight_sampler('Snow leather shoes', rig)

    def append(data, count, kind, component):
        buf.extend(bytes((-len(buf)) % 4))
        view = dict(buffer=0, byteOffset=len(buf), byteLength=len(data))
        if kind == 'VEC4':
            view['target'] = 34962
        buf.extend(data)
        attr = dict(bufferView=len(doc['bufferViews']), componentType=component,
                    type=kind, count=count)
        doc['bufferViews'].append(view)
        doc['accessors'].append(attr)
        return len(doc['accessors']) - 1

    # Keep the game-engine bone hierarchy, with actor-aligned axes in the
    # seated bind pose. All joint offsets are in metres relative to the parent.
    root = next(n for n in doc['nodes'] if n['name'] == 'Snow_character')
    nodes = [dict(name=root['name'], translation=root['translation'], children=[])]
    bones = list(rig.pose.bones)
    indices = {bone.name: i for i, bone in enumerate(bones)}
    positions = [gltf_point(rig.matrix_world @ b.head) for b in bones]
    inverse = bytearray()
    for i, bone in enumerate(bones):
        parent = indices[bone.parent.name]+1 if bone.parent else 0
        offset = positions[i] - positions[parent-1] if parent else positions[i]
        nodes.append(dict(name=bone.name, translation=list(offset)))
        nodes[parent].setdefault('children', []).append(i+1)
        inverse.extend(struct.pack('<16f', 1,0,0,0, 0,1,0,0, 0,0,1,0, *(-positions[i]),1))
    doc['skins'] = [dict(name='Seated Snow', joints=list(range(1,len(bones)+1)), skeleton=1,
                         inverseBindMatrices=append(inverse,len(bones),'MAT4',5126))]
    # The old head and upper-body pivot translations cancel their child offsets.
    # All baked vertices are already in actor space. Skinned nodes live at scene
    # level; only the skeleton carries the transform placing Snow in the office.
    scene = doc['scenes'][doc['scene']]
    scene['nodes'] = [0]
    for node in doc['nodes']:
        if 'mesh' not in node:
            continue
        name = node['name']
        scene['nodes'].append(len(nodes))
        nodes.append(dict(name=name, mesh=node['mesh'], skin=0))
        for primitive in doc['meshes'][node['mesh']]['primitives']:
            attrs = primitive['attributes']
            acc = doc['accessors'][attrs['POSITION']]
            view = doc['bufferViews'][acc['bufferView']]
            assert acc['componentType'] == 5126 and acc['type'] == 'VEC3'
            start = view.get('byteOffset',0) + acc.get('byteOffset',0)
            joints, weights = bytearray(), bytearray()
            for i in range(acc['count']):
                p = Vector(struct.unpack_from('<3f', buf, start + i*view.get('byteStride',12)))
                if name.endswith('_Skin'):
                    influence = skin(p)
                elif name.endswith(('_Coat', '_Shirt')):
                    influence = suit(p)
                elif name.endswith('_Boot'):
                    influence = shoes(p)
                elif name.startswith('Snow_head_'):
                    influence = {'head': 1}
                else:
                    # Added waistcoat, buttons and cravat have no authored groups.
                    chest = min(1, max(0, (p.y-.66)/.16))
                    influence = {'spine_01': 1-chest, 'spine_03': chest}
                ids, values = pack_weights(influence, indices)
                joints.extend(ids)
                weights.extend(values)
            attrs['JOINTS_0'] = append(joints, acc['count'], 'VEC4', 5121)
            attrs['WEIGHTS_0'] = append(weights, acc['count'], 'VEC4', 5121)
            doc['accessors'][-1]['normalized'] = True
    doc['nodes'] = nodes
    doc['buffers'][0]['byteLength'] = len(buf)
    header = json.dumps(doc, separators=(',', ':')).encode()
    header += b' ' * ((-len(header)) % 4)
    result = (struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(buf), len(header), b'JSON')
              + header + struct.pack('<I4s', len(buf), b'BIN\0') + buf)
    assert len(result) < 3*1024*1024
    OUTPUT.write_bytes(result)
    report.update(version=6, runtimeSkeleton=True, joints=len(bones), glbBytes=len(result))
    (ASSET / 'build-report.json').write_text(json.dumps(report, indent=2)+'\n')
    print('Bound Snow',len(bones),'joints',len(result),'bytes')


if __name__ == '__main__':
    bind_snow(Path(sys.argv[sys.argv.index('--')+1]) if '--' in sys.argv else OUTPUT)
