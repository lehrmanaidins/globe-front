// Places a map-anchored quad vertex: an anchor tile plus an offset from it,
// both in map tiles. On a flat map that is just the camera transform. On a
// globe the anchor is projected through the 3D globe camera and the offset
// becomes a screen-facing billboard around it, sized by the perspective at
// the anchor, so labels, icons and units stand upright on the sphere instead
// of being painted onto it. Anchors on the far side (or on the atlas's void
// cells) are pushed outside the clip volume.
//
// The block is filled by GlobeUniforms (utils/GlobeUniforms.ts); createProgram
// binds it, and it reads all zeros (flat) until a globe sets it.

layout(std140) uniform GlobeBlock {
  vec4 gEye;         // xyz camera position (unit sphere), w = 1 on a globe
  vec4 gForward;     // xyz view direction, w = focal length (px)
  vec4 gEast;        // xyz screen right, w = viewport width (px)
  vec4 gNorth;       // xyz screen up, w = viewport height (px)
  vec4 gParams;      // x = face size (tiles), y = tiles per radian at a face centre
  vec4 gFaceC[6];    // face centre axes
  vec4 gFaceR[6];    // face atlas +x axes
  vec4 gFaceD[6];    // face atlas +y axes
  vec4 gCellFace[3]; // face index per atlas cell (row y, column x), -1 void
};

const float GLOBE_QUARTER_PI = 0.7853981633974483;

// Unit direction of an atlas position, or vec3(0) on void.
vec3 globeTileDir(vec2 tile) {
  float n = gParams.x;
  vec2 cell = floor(tile / n);
  if (cell.x < 0.0 || cell.y < 0.0 || cell.x > 3.0 || cell.y > 2.0) {
    return vec3(0.0);
  }
  vec4 row = gCellFace[int(cell.y)];
  int cx = int(cell.x);
  float f = cx == 0 ? row.x : cx == 1 ? row.y : cx == 2 ? row.z : row.w;
  if (f < 0.0) return vec3(0.0);
  int i = int(f);
  vec2 local = (tile - cell * n) / n * 2.0 - 1.0;
  vec2 t = tan(local * GLOBE_QUARTER_PI);
  return normalize(gFaceC[i].xyz + t.x * gFaceR[i].xyz + t.y * gFaceD[i].xyz);
}

// Unit direction at face-local tile coords (may run past the face's edges,
// continuing its plane: for tangents and short extrapolations).
vec3 globeFaceDir(int i, vec2 local) {
  vec2 t = tan((local / gParams.x * 2.0 - 1.0) * GLOBE_QUARTER_PI);
  return normalize(gFaceC[i].xyz + t.x * gFaceR[i].xyz + t.y * gFaceD[i].xyz);
}

const vec4 GLOBE_OFFSCREEN = vec4(2.0, 2.0, 2.0, 1.0);

// A world point (unit sphere) to clip space; off-screen behind the camera.
vec4 globeClip(vec3 p) {
  vec3 v = p - gEye.xyz;
  float depth = dot(v, gForward.xyz);
  if (depth <= 1e-6) return GLOBE_OFFSCREEN;
  vec2 px = vec2(dot(v, gEast.xyz), dot(v, gNorth.xyz)) * (gForward.w / depth);
  return vec4(px / (0.5 * vec2(gEast.w, gNorth.w)), 0.0, 1.0);
}

// > 0 where a world point on or above the globe is in front of it, < 0
// where the globe hides it.
float globeVisibility(vec3 p) {
  vec3 v = p - gEye.xyz;
  float a = dot(v, v);
  float b = dot(gEye.xyz, v);
  float c = dot(gEye.xyz, gEye.xyz) - 1.0;
  float disc = b * b - a * c;
  if (disc <= 0.0) return 1.0;
  // First hit with the sphere along eye -> p, as a fraction of the way.
  float t = (-b - sqrt(disc)) / a;
  return t - (1.0 - 1e-4);
}

// The world point `alt` tiles above a direction on the sphere.
vec3 globeLift(vec3 q, float alt) {
  return q * (1.0 + alt / gParams.y);
}

// The ground point `offset` tiles from an anchor tile (map x right, y down
// at the anchor), measured along the sphere: a circle of radius r tiles is a
// true circle on the globe, across cube edges too. vec3(0) for a void anchor.
vec3 globeGroundPoint(vec2 anchor, vec2 offset) {
  float n = gParams.x;
  vec2 cell = floor(anchor / n);
  if (cell.x < 0.0 || cell.y < 0.0 || cell.x > 3.0 || cell.y > 2.0) {
    return vec3(0.0);
  }
  vec4 row = gCellFace[int(cell.y)];
  int cx = int(cell.x);
  float f = cx == 0 ? row.x : cx == 1 ? row.y : cx == 2 ? row.z : row.w;
  if (f < 0.0) return vec3(0.0);
  int i = int(f);
  vec2 local = anchor - cell * n;
  vec3 q = globeFaceDir(i, local);
  // An orthonormal frame on the sphere at q, lined up with the map's x
  // (east-ish) and y (down) there. The cube's tiles are skewed and unequal
  // away from a face's centre; this frame is not, so circles stay round.
  vec3 e = globeFaceDir(i, local + vec2(1.0, 0.0)) - globeFaceDir(i, local - vec2(1.0, 0.0));
  vec3 s = globeFaceDir(i, local + vec2(0.0, 1.0)) - globeFaceDir(i, local - vec2(0.0, 1.0));
  vec3 ex = normalize(e - dot(e, q) * q);
  vec3 sy = s - dot(s, q) * q;
  sy = normalize(sy - dot(sy, ex) * ex);
  float len = length(offset);
  if (len < 1e-6) return q;
  // Along the great circle: `len` tiles at the map's nominal scale.
  float ang = len / gParams.y;
  vec3 dir = (ex * offset.x + sy * offset.y) / len;
  return cos(ang) * q + sin(ang) * dir;
}

// Places a vertex of something lying on the map (a range circle, a blast
// ring): flat, the camera transform; on a globe, draped over the sphere
// around the anchor. Pass mapGroundVisibility through a varying and discard
// below zero, so the far side doesn't show through the globe.
vec4 mapGround(mat3 camera, vec2 anchor, vec2 offset) {
  if (gEye.w < 0.5) {
    vec3 clip = camera * vec3(anchor + offset, 1.0);
    return vec4(clip.xy, 0.0, 1.0);
  }
  vec3 p = globeGroundPoint(anchor, offset);
  if (dot(p, p) < 0.5) return GLOBE_OFFSCREEN;
  return globeClip(p);
}

float mapGroundVisibility(vec2 anchor, vec2 offset) {
  if (gEye.w < 0.5) return 1.0;
  vec3 p = globeGroundPoint(anchor, offset);
  if (dot(p, p) < 0.5) return -1.0;
  return globeVisibility(p);
}

// mapPlace for something `alt` tiles up in the air (a missile in flight).
vec4 mapPlaceAt(mat3 camera, vec2 anchor, vec2 offset, float alt) {
  if (gEye.w < 0.5) {
    vec3 clip = camera * vec3(anchor + offset, 1.0);
    return vec4(clip.xy, 0.0, 1.0);
  }
  vec3 q = globeTileDir(anchor);
  if (dot(q, q) < 0.5) return GLOBE_OFFSCREEN;
  vec3 p = globeLift(q, alt);
  vec3 v = p - gEye.xyz;
  float depth = dot(v, gForward.xyz);
  if (depth <= 1e-6) return GLOBE_OFFSCREEN;
  if (alt > 0.0) {
    // In the air: hidden only where the globe is in the way.
    if (globeVisibility(p) < 0.0) return GLOBE_OFFSCREEN;
  } else if (dot(q, -v) < 0.12 * length(v)) {
    // On the far side of the globe, or so close to its rim that the ground
    // under it is edge-on and it would seem to float off the surface.
    return GLOBE_OFFSCREEN;
  }
  float focal = gForward.w;
  vec2 screen = vec2(dot(v, gEast.xyz), dot(v, gNorth.xyz)) * (focal / depth);
  // Pixels per tile at the anchor's distance (billboards don't foreshorten).
  float pxPerTile = focal / (depth * gParams.y);
  // Map +y is down the screen.
  vec2 px = screen + vec2(offset.x, -offset.y) * pxPerTile;
  return vec4(px / (0.5 * vec2(gEast.w, gNorth.w)), 0.0, 1.0);
}

vec4 mapPlace(mat3 camera, vec2 anchor, vec2 offset) {
  return mapPlaceAt(camera, anchor, offset, 0.0);
}

// Clip-space units per map tile across the screen at an anchor (the flat
// camera's x scale on a flat map), for size-based culling.
float mapClipScale(mat3 camera, vec2 anchor) {
  float flatScale = length(vec2(camera[0][0], camera[1][0]));
  if (gEye.w < 0.5) return flatScale;
  vec3 q = globeTileDir(anchor);
  float depth = max(dot(q - gEye.xyz, gForward.xyz), 1e-6);
  // As a clip-space scale, like the flat camera's.
  return gForward.w / (depth * gParams.y) / (0.5 * gEast.w);
}
