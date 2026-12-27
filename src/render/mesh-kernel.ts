import { GRID, IVORY } from './mesh.ts'
import { shaderMath } from './kernel.ts'

export const meshKernel = /* wgsl */ `
struct Params {
  size: vec2u,
  origin: vec2u,
  extent: vec2u,
  passID: u32,
  seed: u32,
  knot: u32,
  glaze: vec4f,
  camera: vec4f,
}
struct Vertex {
  pos: vec4f,
  normal: vec4f,
  surface: vec4f,
}
@group(0) @binding(0) var<uniform> job: Params;
@group(0) @binding(1) var<storage, read> vertices: array<Vertex>;
@group(0) @binding(2) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(3) var<storage, read> faces: array<u32>;
@group(0) @binding(4) var<storage, read> bins: array<u32>;

const GRID = vec2u(${GRID[0]}u, ${GRID[1]}u);
const IVORY = vec3f(${IVORY.join(', ')});
${shaderMath}
fn fourth(n: f32) -> f32 { return square(n * n); }

fn floorLight(p: vec2f) -> vec3f {
  let fx = (p.x - .5) * job.camera.z * 16 / 9;
  let fz = ((p.y - .5) * job.camera.z - job.camera.w * job.camera.x) / job.camera.y;
  let r2 = fx * fx + fz * fz;
  var contact = 4.7 / (1 + fourth(r2 / .535));
  var shadow = 1.57 / (1 + square(square((fx - .55) * .85) + square((fz + .10) * 1.12)));
  if (job.knot == 1u) {
    let foot = square((abs(fx) - .665) * 2.7) + square((fz + select(-.52, .52, fx > 0)) * 3.8);
    contact = 4.77 / (1 + foot);
    shadow *= .57;
  }
  return IVORY * exp2(-contact - shadow - .82 / (1 + r2 * r2 * .87));
}

fn ceramic(p: vec2f, rng: u32) -> vec3f {
  let cell = min(GRID - vec2u(1u), vec2u(p * vec2f(GRID)));
  let bin = cell.y * GRID.x + cell.x;
  var depth = -100.0;
  var found = false;
  var face = 0u;
  var uv = vec2f(0);
  for (var n = bins[bin]; n < bins[bin + 1u]; n++) {
    let id = bins[n];
    let a = vertices[faces[id] / 12u].pos;
    let b = vertices[faces[id + 1u] / 12u].pos - a;
    let c = vertices[faces[id + 2u] / 12u].pos - a;
    let delta = p - a.xy;
    let u = delta.x * c.y - delta.y * c.x;
    let w = b.x * delta.y - b.y * delta.x;
    let det = b.x * c.y - b.y * c.x;
    if (u < 0 || w < 0 || u + w > det || det <= 0) { continue; }
    let z = a.z + (u * b.z + w * c.z) / det;
    if (z <= depth) { continue; }
    depth = z;
    face = id;
    uv = vec2f(u, w) / det;
    found = true;
  }
  if (!found) { return floorLight(p); }

  let a = vertices[faces[face] / 12u];
  let b = vertices[faces[face + 1u] / 12u];
  let c = vertices[faces[face + 2u] / 12u];
  let t = 1 - uv.x - uv.y;
  let h = a.pos.w * t + b.pos.w * uv.x + c.pos.w * uv.y;
  let geom = a.normal * t + b.normal * uv.x + c.normal * uv.y;
  let ao = geom.w;
  let normal = normalize(geom.xyz);
  let nx = normal.x;
  var ny = normal.y;
  let nz = normal.z;
  var groove = 0.0;
  if (a.surface.z == 0) {
    let d = h - 1.32 - f32(job.seed % 10u) * .012;
    let path = abs(d) - .012 - f32(job.seed / 10u) * .0011;
    groove = 1 / (1 + square(path * 275));
    ny += groove * clamp(path * 400, -1.0, 1.0) * select(-.13, .13, d > 0);
  }
  if (job.knot == 1u) {
    let along = a.surface.w * t + b.surface.w * uv.x + c.surface.w * uv.y;
    groove = .25 * sin(6.2831853 * (along * f32(18u + job.seed % 9u) + f32(job.seed) * .039));
  }
  let grain = randomPair(hash(rng + 47u)).x - .5;
  let keyDot = -.61 * nx + .63 * ny + .45 * nz;
  let fillDot = .84 * nx + .24 * ny + .18 * nz;
  let keyLight = .5 * (keyDot + sqrt(keyDot * keyDot + .07));
  let fill = .5 * (fillDot + sqrt(fillDot * fillDot + .06));
  let bounce = square(max(0.0, -ny));
  let textureBand = sin(291 * h + 2 * nx);
  let diffuse = (.121 + .89 * keyLight + .29 * fill + .163 * bounce) * ao *
    (1 - .18 * groove + grain * .046 + textureBand * .009);
  let rx = 2 * nx * nz + grain * .036;
  let ry = 2 * ny * nz + grain * .034 + textureBand * .003;
  let rz = 2 * nz * nz - 1;
  let softbox = 1 / (1 + fourth((rx + .525 + ry * .17) * 3.95) + fourth((ry - .592) * 10));
  let strip = 1 / (1 + fourth((rx - .741) * 21) + fourth((ry - .29) * 2.79));
  let hot = .27 / (1 + square((rx + .66) * 3.67) + square((ry - .64) * 6));
  let reflection = (softbox * .92 + strip * .30 + hot) * clamp(rz * 5, 0.0, 1.0);
  let rim = fourth(1 - max(0.0, nz));
  let gloss = ao * (reflection + (.14 + .40 * max(0.0, ny)) * rim + .008 * (ny + 1) + .019 * bounce);
  return job.glaze.rgb * diffuse + gloss * vec3f(1, .95, .86);
}

@compute @workgroup_size(8, 8)
fn render(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= job.extent)) { return; }
  let p = job.origin + id.xy;
  let key = job.seed ^ (p.x * 0x632be5abu) ^ (p.y * 0x85157af5u);
  let rotation = hash(key ^ job.passID) & 7u;
  var radiance = vec3f(0);
  for (var j = 0u; j < SPP; j++) {
    let rng = hash(key ^ ((job.passID * SPP + j + 1u) * 0x9e3779b9u));
    let offset = (vec2f(f32(j), f32((j * 3u + rotation) & 7u)) + randomPair(rng)) / f32(SPP);
    radiance += ceramic((vec2f(p) + offset) / vec2f(job.size), rng);
  }
  pixels[id.y * job.extent.x + id.x] = encodeRGBE(radiance / f32(SPP));
}
`
