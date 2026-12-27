import { SPP } from '../shared.ts'
import { BOUNCES, CAMERA, SPHERES } from './scene.ts'

export const shaderMath = /* wgsl */ `
const SPP = ${SPP}u;

fn hash(a: u32) -> u32 {
  var n = (a ^ (a >> 16u)) * 0x7feb352du;
  n = (n ^ (n >> 15u)) * 0x846ca68bu;
  return n ^ (n >> 16u);
}

fn randomPair(rng: u32) -> vec2f {
  return vec2f(f32(rng & 65535u), f32(rng >> 16u)) / 65536.0;
}

fn square(n: f32) -> f32 { return n * n; }

fn encodeRGBE(rgb: vec3f) -> u32 {
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  if (peak < 1e-32) { return 0u; }
  let exponent = (bitcast<u32>(peak) >> 23u) + 2u;
  let scale = exp2(136.0 - f32(exponent));
  let bytes = vec3u(min(vec3f(255), rgb * scale + .5));
  return bytes.r | (bytes.g << 8u) | (bytes.b << 16u) | (exponent << 24u);
}
`

export const kernel = /* wgsl */ `
struct Params {
  size: vec2u,
  origin: vec2u,
  extent: vec2u,
  passID: u32,
  seed: u32,
  shapeCount: u32,
}
@group(0) @binding(0) var<uniform> job: Params;
@group(0) @binding(1) var<storage, read> shapes: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> pixels: array<u32>;
const FIRST_LIGHT = ${SPHERES + 1}u;
${shaderMath}

fn signDistance(p: vec2f) -> f32 {
  var nearest = 10.0;
  for (var i = FIRST_LIGHT; i < job.shapeCount; i++) {
    let strip = shapes[i];
    let uv = abs(p - strip.xy);
    let vertical = strip.z > 0.0;
    let normal = select(uv.y, uv.x, vertical);
    let along = select(uv.x, uv.y, vertical);
    let corner = along + normal - .58;
    let d = normal - .14;
    var edge = max(d, corner * .7071);
    if (along > .58 + normal) {
      edge = sqrt(square(along - .58) + normal * normal);
    } else if (d > 0 && along > .44 && along < .44 + d) {
      edge = sqrt(square(along - .44) + d * d);
    }
    nearest = min(nearest, edge);
  }
  return nearest;
}

fn trace(p: vec2u) -> vec3f {
  let key = job.seed ^ (p.x * 0x632be5abu) ^ (p.y * 0x85157af5u);
  let rotation = hash(key ^ job.passID) & 7u;
  let light = shapes[0].rgb;
  var radiance = vec3f(0);

  for (var j = 0u; j < SPP; j++) {
    var rng = hash(key ^ ((job.passID * SPP + j + 1u) * 0x9e3779b9u));
    let offset = (vec2f(f32(j), f32((j * 3u + rotation) & 7u)) + randomPair(rng)) / f32(SPP);
    rng = hash(rng + 121u);
    let lens = (randomPair(rng) - .5) * .085;
    var origin = vec3f(${CAMERA[0]}, ${CAMERA[1]}, ${CAMERA[2]}) + vec3f(lens, 0);
    let uv = (vec2f(p) + offset - .5 * vec2f(job.size)) * ${CAMERA[3]} / f32(job.size.y);
    var ray = vec3f(uv.x, -uv.y + ${CAMERA[4]}, 0) - origin;
    var energy = 1.0 / (1.0 + .016 * (ray.x * ray.x + square(ray.y + .73)));
    var previous = 0u;
    var metalColor = vec3f(1);
    var mirror = false;

    for (var bounce = 0u; bounce <= ${BOUNCES}u; bounce++) {
      ray = normalize(ray);
      var hitIndex = select(-1, 0, ray.y < -.00001);
      var t = select(1000.0, -origin.y / ray.y, hitIndex == 0);
      for (var i = 1u; i < FIRST_LIGHT; i++) {
        if (i == previous) { continue; }
        let ball = shapes[i];
        let delta = ball.xyz - origin;
        let s = dot(delta, ray);
        if (s <= 0) { continue; }
        let perpendicular = delta - s * ray;
        let det = square(ball.w) - dot(perpendicular, perpendicular);
        if (det <= 0) { continue; }
        let hit = s - sqrt(det);
        if (hit > .0001 && hit < t) {
          hitIndex = i32(i);
          t = hit;
        }
      }

      let plane = -origin.z / ray.z;
      if (plane > 0 && plane < t) {
        let point = origin.xy + plane * ray.xy;
        if (abs(point.x) < 3.8 && point.y < 5) {
          let d = signDistance(point);
          let edge = max(0.0, d);
          let glow = energy * (.75 / (1 + square(edge * 47)) + .12 / (1 + square(edge * 8)));
          radiance += metalColor * (glow * light);
          if (d < 0) {
            let hot = min(1.0, -d * 11);
            let core = energy * (.4 * hot + .09 + .92 / (1 + square((d + .022) * 550)));
            let tube = energy * (2.4 + hot * 2);
            radiance += metalColor * (core + tube * light);
            break;
          }
        }
      }
      var fog = 0.0;
      if (hitIndex < 0) { fog = 1.0; }
      if (hitIndex == 0) { fog = clamp((-origin.z - ray.z * t - 1) * .25, 0.0, 1.0); }
      if (fog > 0) {
        let back = .025 / (1 + square((ray.y + .143) * 4.5) + ray.x * ray.x * 6);
        let veil = ray.x + ray.y * 1.12 + .26;
        let air = (.042 + ray.y * .22) / (1 + square(veil * 4.4))
          + .019 / (1 + square((ray.x - .32 + ray.y * .11) * 7))
          + .024 / (1 + square((veil + .085) * 48));
        let haze = max(0.0, air);
        radiance += metalColor * (energy * fog * (vec3f(.0016, .0023, .0055) + back * light + vec3f(.17, .42, .92) * haze));
      }
      if (hitIndex < 0) {
        if (!mirror) { break; }
        let band = ray.y - .21 * ray.x;
        let lin = ray.x + ray.z * .07;
        let hdr = .025 + .96 * square(max(0.0, ray.y + .12)) + .14 * max(0.0, -ray.x);
        let stripe = .18 / (1 + square((band - .37) * 44)) + .42 / (1 + square((band - .23) * 4));
        var white = hdr * stripe
          + 2.2 * max(0.0, 1 - abs(band - .68) * 5.1) * select(0.0, 1.0, ray.x < .62)
          + select(0.0, 1.6 * abs(ray.y - .27), lin < -.9 && ray.y < .27);
        var warm = 1.7 / (1 + square((lin - .91) * 43));
        if (ray.z > .1) {
          let dist = (5.7 - origin.z) / ray.z;
          let point = origin.xy + ray.xy * dist;
          let side = abs(point.x - 4);
          white += select(0.0, 2.3, abs(point.x) < 3 && point.y > 3.75 && point.y < 4.28)
            + select(0.0, 3.5, abs(point.x + 6.6) < .31 && point.y > .6 && point.y < 3.47)
            + .51 / (1 + square((point.x + 5) * .68) + square((point.y - 3) * .61));
          warm += select(0.0, 2.7, side < .15 && point.y > 0 && point.y < 5)
            + .43 / (1 + square(side * .68) + square((point.y - 1) * .53));
        }
        radiance += metalColor * (energy * (warm * light + white * vec3f(.57, .80, 1)));
        break;
      }

      origin += ray * t;
      previous = u32(hitIndex);
      if (hitIndex == 0) {
        var visible = 1.0;
        for (var i = 1u; i < FIRST_LIGHT; i++) {
          let ball = shapes[i];
          let rr = square(ball.w);
          let dist = square(origin.x - ball.x) + square(origin.z - ball.z) + 2 * square(ball.y - ball.w);
          visible *= dist / (dist + .37 * rr);
        }
        let pool = .23 / (1 + square(origin.x * .69) + square(origin.z * 2.0))
          + .017 / (1 + square((abs(origin.x) - .91) * 2.4) + square(origin.z * .38));
        let spill = .042 / (1 + square((origin.x + 2.8) * .98) + square(origin.z * .77));
        let brush = hash(bitcast<u32>((i32(floor(origin.x * 12)) * 419) ^ i32(floor(origin.z * 494))));
        energy *= visible * (1 - fog) * (.87 + f32(brush & 255u) * .001);
        radiance += metalColor * (energy * (vec3f(.002, .004, .009) + light * pool + vec3f(.16, .39, .98) * spill));
        energy *= .72 / (1 - ray.y * 2);
        rng = hash(rng + bounce + 1u);
        let noise = randomPair(rng) - .5;
        ray.x += noise.x * .014;
        ray.y = max(.001, -ray.y + noise.y * .035 + (randomPair(brush).y - .5) * .022);
        origin.y = .0001;
      } else {
        let ball = shapes[previous];
        let normal = (origin - ball.xyz) / ball.w;
        let facing = dot(ray, normal);
        ray -= 2.0 * facing * normal;
        let rim = square(1 + facing);
        mirror = true;
        let metal = (previous - 1u) % 4u;
        let steel = metal == 3u;
        let bronze = metal == 2u;
        let fill = .001 + .002 * (normal.y + 1) + .62 * rim * rim * max(0.0, normal.y - normal.x * .7);
        let tint = .0007 + .58 * rim * rim * max(0.0, normal.x + normal.y * .42);
        let fresnel = .18 + .62 * rim;
        radiance += metalColor * (energy * (fill * vec3f(.42, .75, 1) + light * tint));
        if (bronze) { metalColor *= fresnel + (1 - fresnel) * light; }
        energy *= select(.92, fresnel, steel);
        rng = hash(rng + bounce + 2u);
        let blur = select(.011, .055, steel);
        ray += vec3f((randomPair(rng) - .5) * blur, 0);
      }
    }
  }
  return radiance / f32(SPP);
}

@compute @workgroup_size(8, 8)
fn render(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= job.extent)) { return; }
  pixels[id.y * job.extent.x + id.x] = encodeRGBE(trace(job.origin + id.xy));
}
`
