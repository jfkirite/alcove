// Small sounds and 3D models for the tests, made here so that nothing has to be downloaded.
import { crc32, deflateSync } from 'node:zlib'

/** A soft tone. */
export function wav(seconds = 1): Buffer {
  const rate = 8000
  const samples = Math.round(rate * seconds)
  const b = Buffer.alloc(44 + samples * 2)
  b.write('RIFF')
  b.writeUInt32LE(36 + samples * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) b.writeInt16LE(Math.round(Math.sin(i / 3) * 3000), 44 + i * 2)
  return b
}

/** A picture of coloured squares. `claims` puts another size in its head than it has. */
export function png(side = 64, claims = side): Buffer {
  const rows = Array.from({ length: side }, (_, y) => {
    const row = [0]
    for (let x = 0; x < side; x++) row.push(...(((x >> 3) + (y >> 3)) % 2 ? [240, 180, 60] : [40, 90, 160]))
    return Buffer.from(row)
  })
  const head = Buffer.alloc(13)
  head.writeUInt32BE(claims, 0)
  head.writeUInt32BE(claims, 4)
  head.set([8, 2], 8)
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data])
    const size = Buffer.alloc(4)
    const sum = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const start = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')
  return Buffer.concat([
    start,
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Puts a description and its data into one GLB file. */
export function glb(json: object, data: Uint8Array = new Uint8Array()): Buffer {
  const pad = (b: Buffer, fill: number) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)])
  const part = (kind: number, b: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(b.length, 0)
    head.writeUInt32LE(kind, 4)
    return Buffer.concat([head, b])
  }
  const parts = [part(0x4e4f534a, pad(Buffer.from(JSON.stringify(json)), 32))]
  if (data.length) parts.push(part(0x004e4942, pad(Buffer.from(data), 0)))
  const head = Buffer.alloc(12)
  head.write('glTF')
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(12 + parts.reduce((n, p) => n + p.length, 0), 8)
  return Buffer.concat([head, ...parts])
}

type Json = Record<string, unknown> & { nodes: Record<string, unknown>[] }
/** A box, a cone and a ball. `change` can spoil the description before the file is put together. */
export function shapes(picture?: Buffer, change?: (json: Json) => void, moving = false): Buffer {
  const pieces: Buffer[] = []
  const bufferViews: object[] = []
  const accessors: object[] = []
  let length = 0
  const add = (b: Buffer) => {
    const full = Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])
    pieces.push(full)
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: b.length })
    length += full.length
    return bufferViews.length - 1
  }
  const numbers = (list: number[], type: string, more = {}) => {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type]!
    const bufferView = add(Buffer.from(Float32Array.from(list).buffer))
    return accessors.push({ bufferView, componentType: 5126, count: list.length / size, type, ...more }) - 1
  }
  // Every shape is a line turned around the middle: points [distance from the middle, height].
  const turned = (line: number[][], sides: number, material: number) => {
    const at: number[] = []
    const out: number[] = []
    const on: number[] = []
    for (let i = 0; i < sides; i++)
      for (let k = 1; k < line.length; k++) {
        const [a, b] = [line[k - 1], line[k]]
        const dot = (p: number[], n: number) => {
          const angle = ((i + n + 0.5) / sides) * Math.PI * 2
          return { at: [p[0] * Math.cos(angle), p[1], -p[0] * Math.sin(angle)], on: [(i + n) / sides, p[1]] }
        }
        for (const p of [dot(a, 0), dot(a, 1), dot(b, 1), dot(a, 0), dot(b, 1), dot(b, 0)]) {
          at.push(...p.at)
          on.push(...p.on)
          const angle = ((i + 1) / sides) * Math.PI * 2
          const [up, away] = [a[0] - b[0], b[1] - a[1]]
          const long = Math.hypot(up, away) || 1
          out.push((away / long) * Math.cos(angle), up / long, (-away / long) * Math.sin(angle))
        }
      }
    const side = (k: number, pick: typeof Math.min) => at.reduce((m, v, i) => (i % 3 === k ? pick(m, v) : m), at[k])
    const range = { min: [0, 1, 2].map(k => side(k, Math.min)), max: [0, 1, 2].map(k => side(k, Math.max)) }
    const attributes = {
      POSITION: numbers(at, 'VEC3', range),
      NORMAL: numbers(out, 'VEC3'),
      TEXCOORD_0: numbers(on, 'VEC2'),
    }
    return { primitives: [{ attributes, material }] }
  }
  const box = [
    [0, 0],
    [0.7, 0],
    [0.7, 1],
    [0, 1],
  ]
  const cone = [
    [0, 0],
    [0.6, 0],
    [0, 1.4],
  ]
  const ball = Array.from({ length: 13 }, (_, i) => (i / 12) * Math.PI).map(a => [
    0.5 * Math.sin(a),
    0.5 - 0.5 * Math.cos(a),
  ])
  const colour = (c: number[], metallicFactor = 0) => ({
    pbrMetallicRoughness: { baseColorFactor: [...c, 1], metallicFactor, roughnessFactor: 0.45 },
  })
  const json: Json = {
    asset: { version: '2.0', generator: 'Alcove tests' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2] }],
    nodes: [
      { name: 'box', mesh: 0, translation: [-1.1, 0, 0] },
      { name: 'cone', mesh: 1 },
      { name: 'ball', mesh: 2, translation: [1.1, 0, 0] },
    ],
    meshes: [turned(box, 4, 0), turned(cone, 24, 1), turned(ball, 24, 2)],
    materials: [colour([0.75, 0.2, 0.12]), colour([0.1, 0.45, 0.3]), colour([0.9, 0.65, 0.2], 1)],
    accessors,
    bufferViews,
  }
  if (picture) {
    json.images = [{ bufferView: add(picture), mimeType: 'image/png' }]
    json.textures = [{ source: 0 }]
    const pbrMetallicRoughness = { baseColorTexture: { index: 0 }, metallicFactor: 0 }
    json.materials = [{ pbrMetallicRoughness }, colour([0.1, 0.45, 0.3]), { pbrMetallicRoughness }]
  }
  if (moving) {
    const input = numbers([0, 1, 2], 'SCALAR', { min: [0], max: [2] })
    const output = numbers([0, 0, 0, 0, 1, 0, 0, 0, 0], 'VEC3')
    json.animations = [
      { channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }], samplers: [{ input, output }] },
    ]
  }
  json.buffers = [{ byteLength: length }]
  change?.(json)
  return glb(json, Buffer.concat(pieces))
}

type Numbers = Float32Array | Uint8Array | Uint16Array
/** A model that uses all there is: bones, changes of shape, copies, gaps, pictures and three kinds of movement. */
export function everything(change?: (json: Json) => void): Buffer {
  const pieces: Buffer[] = []
  const bufferViews: object[] = []
  const accessors: object[] = []
  let length = 0
  const add = (data: Numbers | Buffer, more = {}) => {
    const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    const full = Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])
    pieces.push(full)
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: b.length, ...more })
    length += full.length
    return bufferViews.length - 1
  }
  const list = (type: string, count: number, data: Numbers | number, more = {}) => {
    const kind = data instanceof Uint8Array ? 5121 : data instanceof Uint16Array ? 5123 : 5126
    const bufferView = typeof data === 'number' ? data : add(data)
    return accessors.push({ bufferView, componentType: kind, count, type, ...more }) - 1
  }
  const f = (...n: number[]) => Float32Array.from(n)
  // A square whose places and directions lie mixed, one corner after the other.
  const corners = add(f(0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1), { byteStride: 24 })
  const POSITION = list('VEC3', 4, corners, { min: [0, 0, 0], max: [1, 1, 0] })
  const NORMAL = list('VEC3', 4, corners, { byteOffset: 12 })
  const TEXCOORD_0 = list('VEC2', 4, f(0, 0, 1, 0, 1, 1, 0, 1))
  const TEXCOORD_1 = list('VEC2', 4, Uint16Array.of(0, 0, 9, 0, 9, 9, 0, 9), { normalized: true })
  const COLOR_0 = list('VEC4', 4, new Uint8Array(16).fill(200), { normalized: true })
  const JOINTS_0 = list('VEC4', 4, Uint8Array.of(0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0))
  const WEIGHTS_0 = list('VEC4', 4, f(1, 0, 0, 0, 0.5, 0.5, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0))
  const indices = list('SCALAR', 6, Uint16Array.of(0, 1, 2, 0, 2, 3))
  const strip = list('SCALAR', 4, Uint8Array.of(0, 1, 3, 2))
  const higher = list('VEC3', 4, f(0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0))
  const sparse = {
    count: 2,
    indices: { bufferView: add(Uint16Array.of(1, 3)), componentType: 5123 },
    values: { bufferView: add(f(0.2, 0, 0, 0, 0.2, 0)) },
  }
  const wider = accessors.push({ componentType: 5126, count: 4, type: 'VEC3', sparse }) - 1
  const one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const inverseBindMatrices = list('MAT4', 2, f(...one, ...one))
  const TRANSLATION = list('VEC3', 3, f(0, 0, 0, 0, 0, 1, 0, 0, 2))
  const ROTATION = list('VEC4', 3, f(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1))
  const input = list('SCALAR', 3, f(0, 0.5, 1))
  const samplers = [
    { input, output: list('VEC4', 3, f(0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1)) },
    { input, output: list('VEC3', 9, new Float32Array(27).fill(0.1)), interpolation: 'CUBICSPLINE' },
    { input, output: list('SCALAR', 6, f(0, 1, 1, 0, 0.5, 0.5)), interpolation: 'STEP' },
    { input, output: list('VEC3', 3, new Float32Array(9).fill(1)), interpolation: 'LINEAR' },
  ]
  const target = (sampler: number, node: number, path: string) => ({ sampler, target: { node, path } })
  const texture = (index: number, more = {}) => ({ index, ...more })
  const targets = [{ POSITION: higher, NORMAL: higher }, { POSITION: wider }]
  const json: Json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_texture_transform', 'KHR_materials_clearcoat', 'KHR_materials_unlit', 'EXT_texture_webp'],
    extensionsRequired: ['EXT_mesh_gpu_instancing', 'KHR_mesh_quantization'],
    scene: 0,
    scenes: [{ nodes: [0, 3, 4] }],
    nodes: [
      { name: 'root', children: [1, 2], translation: [0, 0, 1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      { name: 'bone', children: [5] },
      { name: 'skinned', mesh: 0, skin: 0, weights: [0.5, 0] },
      { mesh: 1, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION, ROTATION } } } },
      { name: 'plain', mesh: 2, matrix: one },
      { name: 'bone' },
    ],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION, NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0 }, indices, material: 0, targets },
          { attributes: { POSITION, NORMAL, COLOR_0, JOINTS_0, WEIGHTS_0 }, indices, targets },
        ],
        weights: [0, 1],
      },
      { primitives: [{ attributes: { POSITION, TEXCOORD_0, TEXCOORD_1 }, indices: strip, mode: 5, material: 1 }] },
      { primitives: [0, 1, 2, 3, 6].map(mode => ({ attributes: { POSITION, NORMAL }, mode, material: 2 })) },
    ],
    skins: [{ joints: [1, 5], inverseBindMatrices }],
    animations: [
      {
        samplers,
        channels: [
          target(0, 1, 'rotation'),
          target(1, 5, 'translation'),
          target(2, 2, 'weights'),
          target(3, 4, 'scale'),
        ],
      },
    ],
    materials: [
      {
        name: 'skin',
        pbrMetallicRoughness: { baseColorTexture: texture(0), metallicFactor: 0.1, roughnessFactor: 0.8 },
        normalTexture: texture(1, { scale: 0.5 }),
        occlusionTexture: texture(1, { strength: 0.5, texCoord: 1 }),
        alphaMode: 'MASK',
        alphaCutoff: 0.4,
        doubleSided: true,
      },
      {
        emissiveFactor: [0.1, 0.1, 0.1],
        emissiveTexture: texture(0, { extensions: { KHR_texture_transform: { offset: [0.1, 0], texCoord: 1 } } }),
        extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatTexture: texture(1) } },
        alphaMode: 'BLEND',
      },
      { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] }, extensions: { KHR_materials_unlit: {} } },
    ],
    textures: [{ source: 0, sampler: 0 }, { extensions: { EXT_texture_webp: { source: 0 } } }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 33071 }],
    images: [{ bufferView: add(png(16)), mimeType: 'image/png' }],
    accessors,
    bufferViews,
  }
  json.buffers = [{ byteLength: length }]
  change?.(json)
  return glb(json, Buffer.concat(pieces))
}
