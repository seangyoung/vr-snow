"""Bind baked MakeHuman figures in their authored poses, preserving both UV sets.

Called by the office, cast and patient exporters after the static lighting bake.
Can also run standalone in Blender on unskinned exports (see SOURCE.md).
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


def weight_sampler(name, rig, optional=False):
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
        if optional and distance > .002:
            return None  # Additional tailored pieces have no deform groups.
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


def read_glb(source_glb):
    # Read the existing material batches directly. Round-tripping them through
    # Blender's importer can change normals, UVs and baked vertex colours.
    raw = source_glb.read_bytes()
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    assert (magic, version, size, kind) == (b'glTF', 2, len(raw), b'JSON')
    doc = json.loads(raw[20:20+length])
    if doc.get('skins'):
        raise ValueError('Run the geometry build first or supply an unskinned GLB')
    buf = bytearray(raw[28+length:])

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

    return doc, buf, append


def bind_glb(source_glb, output, actors, report):
    doc, buf, append = read_glb(source_glb)
    nodes = []
    scene = doc['scenes'][doc['scene']]
    scene['nodes'] = []
    doc['skins'] = []
    for actor in actors:
        prefix, root_name, source = actor
        bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False, use_scripts=False)
        rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
        skin = weight_sampler('Snow anatomy', rig)
        suit = weight_sampler('Snow tailored coat and trousers', rig, optional=bool(prefix))
        shoes = weight_sampler('Snow leather shoes', rig)
        root = next(n for n in doc['nodes'] if n['name'] == root_name)
        base = len(nodes)
        scene['nodes'].append(base)
        nodes.append({**root, 'children': []})
        bones = list(rig.pose.bones)
        indices = {b.name: i for i,b in enumerate(bones)}
        positions = [gltf_point(rig.matrix_world @ b.head) for b in bones]
        spine = positions[indices['spine_03']].y
        inverse = bytearray()
        for i, bone in enumerate(bones):
            parent = indices[bone.parent.name]+1 if bone.parent else 0
            offset = positions[i] - positions[parent-1] if parent else positions[i]
            nodes.append(dict(name=prefix + bone.name, translation=list(offset)))
            nodes[base+parent].setdefault('children', []).append(base+i+1)
            inverse.extend(struct.pack('<16f', 1,0,0,0, 0,1,0,0, 0,0,1,0, *(-positions[i]),1))
        joints = list(range(base+1,base+1+len(bones)))
        doc['skins'].append(dict(name=prefix or 'Seated Snow', joints=joints, skeleton=joints[0],
            inverseBindMatrices=append(inverse,len(bones),'MAT4',5126)))

        def influence(name, p):
            if name.endswith('_Skin'):
                return skin(p)
            if name.endswith('_Boot'):
                return shoes(p)
            if '_head_' in name:
                return {'head': 1}
            # The steward's closed book is batched into three clothing materials.
            # Keep it rigid against the ribs alongside his braced left arm.
            if (prefix == 'steward_' and name.endswith(('_Shirt','_Waistcoat','_Buttons'))
                    and .159 < p.x < .241 and 1.009 < p.y < 1.311 and -.112 < p.z < .16):
                return {'spine_03': 1}
            if name.endswith(('_Coat', '_Shirt')):
                weights = suit(p)
                if weights:
                    return weights
            # Aprons, coat tails and other rigid accessories follow the trunk.
            chest = min(1, max(0, (p.y-(spine-.14 if prefix else .66))/.16))
            return {'spine_01': 1-chest, 'spine_03': chest}

        # Baked vertices are in actor coordinates. Only the skeleton carries
        # the placement transform. Each actor owns an independent skin.
        for node in doc['nodes']:
            if 'mesh' not in node or not node['name'].startswith(prefix):
                continue
            scene['nodes'].append(len(nodes))
            nodes.append(dict(name=node['name'], mesh=node['mesh'], skin=len(doc['skins'])-1))
            bind_mesh(doc, buf, node, indices, append, influence)
    assert sum('mesh' in n for n in nodes) == len(doc['meshes'])
    save(doc, buf, nodes, output, report, len(actors))


def bind_mesh(doc, buf, node, indices, append, influence):
    for primitive in doc['meshes'][node['mesh']]['primitives']:
        attrs = primitive['attributes']
        acc = doc['accessors'][attrs['POSITION']]
        view = doc['bufferViews'][acc['bufferView']]
        assert acc['componentType'] == 5126 and acc['type'] == 'VEC3'
        start = view.get('byteOffset',0) + acc.get('byteOffset',0)
        joints, weights = bytearray(), bytearray()
        for i in range(acc['count']):
            p = Vector(struct.unpack_from('<3f', buf, start + i*view.get('byteStride',12)))
            ids, values = pack_weights(influence(node['name'],p), indices)
            joints.extend(ids)
            weights.extend(values)
        attrs['JOINTS_0'] = append(joints, acc['count'], 'VEC4', 5121)
        attrs['WEIGHTS_0'] = append(weights, acc['count'], 'VEC4', 5121)
        doc['accessors'][-1]['normalized'] = True


def save(doc, buf, nodes, output, report, count):
    doc['nodes'] = nodes
    doc['buffers'][0]['byteLength'] = len(buf)
    header = json.dumps(doc, separators=(',', ':')).encode()
    header += b' ' * ((-len(header)) % 4)
    result = (struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(buf), len(header), b'JSON')
              + header + struct.pack('<I4s', len(buf), b'BIN\0') + buf)
    assert len(result) < count*3*1024*1024
    output.write_bytes(result)
    report.update(runtimeSkeleton=True, joints=sum(len(s['joints']) for s in doc['skins']), glbBytes=len(result))
    (ROOT/'assets'/output.stem/'build-report.json').write_text(json.dumps(report, indent=2)+'\n')
    print('Bound',output.name,report['joints'],'joints',len(result),'bytes')


def bind_patient(folder=OUTPUT.parent):
    # Only the exposed head and neck are anatomical. Match the pillow transform
    # in build_household_patient.py, with the collar end of the neck anchored.
    output = OUTPUT.parent/'household-patient.glb'
    report = json.loads((ROOT/'assets/household-patient/build-report.json').read_text())
    source = ROOT/report['source']
    assert report['sourceSHA256'] == hashlib.sha256(source.read_bytes()).hexdigest()
    doc, buf, append = read_glb(folder/output.name)
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False, use_scripts=False)
    rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
    def pillow(name):
        x,y,z = rig.matrix_world @ rig.pose.bones[name].head
        return Vector((-1.9+.95*x, .775-.95*y, -.60-.94*z))
    neck, head = pillow('neck_01'), pillow('head')
    nodes = doc['nodes']
    start = len(nodes)
    nodes.extend([dict(name='patient_neck',translation=list(neck),children=[start+1]),
                  dict(name='patient_head',translation=list(head-neck))])
    doc['scenes'][doc['scene']]['nodes'].append(start)
    inverse = b''.join(struct.pack('<16f',1,0,0,0, 0,1,0,0, 0,0,1,0, *(-p),1) for p in (neck,head))
    doc['skins'] = [dict(joints=[start,start+1],skeleton=start,
                         inverseBindMatrices=append(inverse,2,'MAT4',5126))]
    def weights(name, point):
        weight = min(1,max(0,(point.z-neck.z)/(head.z-neck.z))) if name.endswith('anatomy') else 1
        return {'neck':1-weight, 'head':weight}
    for node in nodes:
        if node['name'].startswith('Resting patient'):
            node['skin'] = 0
            bind_mesh(doc, buf, node, {'neck':0,'head':1}, append, weights)
    save(doc,buf,nodes,output,report,1)


def bind_snow(source_glb):
    source = ASSET / 'snow-source.blend'
    report = json.loads((ASSET / 'build-report.json').read_text())
    assert report['sourceSha256'] == hashlib.sha256(source.read_bytes()).hexdigest()
    report.update(version=6)
    bind_glb(source_glb, OUTPUT, [('', 'Snow_character', source)], report)


def bind_scene(asset, folder=OUTPUT.parent):
    report = json.loads((ROOT/'assets'/asset/'build-report.json').read_text())
    actors = []
    for spec in report['actors']:
        name = spec['id']
        source = ROOT/'assets/scene-people'/(spec.get('source',name)+'.blend')
        assert report['sources'][name] == hashlib.sha256(source.read_bytes()).hexdigest()
        actors.append((name+'_', name+'_root', source))
    bind_glb(folder/(asset+'.glb'), OUTPUT.parent/(asset+'.glb'), actors, report)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
    if args and args[0] == 'patient':
        bind_patient(Path(args[1]))
    elif args and args[0] == 'cast':
        for scene in json.loads((ROOT/'src/walkable/scene-characters.json').read_text()).values():
            bind_scene(scene['asset'], Path(args[1]))
    else:
        bind_snow(Path(args[0]) if args else OUTPUT)
