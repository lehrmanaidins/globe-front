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

vec4 mapPlace(mat3 camera, vec2 anchor, vec2 offset) {
  if (gEye.w < 0.5) {
    vec3 clip = camera * vec3(anchor + offset, 1.0);
    return vec4(clip.xy, 0.0, 1.0);
  }
  vec3 q = globeTileDir(anchor);
  vec3 v = q - gEye.xyz;
  float depth = dot(v, gForward.xyz);
  // Void, behind the camera, or on the far side of the globe.
  if (dot(q, q) < 0.5 || depth <= 1e-6 || dot(q, v) > 0.0) {
    return vec4(2.0, 2.0, 2.0, 1.0);
  }
  float focal = gForward.w;
  vec2 screen = vec2(dot(v, gEast.xyz), dot(v, gNorth.xyz)) * (focal / depth);
  // Pixels per tile at the anchor's distance (billboards don't foreshorten).
  float pxPerTile = focal / (depth * gParams.y);
  // Map +y is down the screen.
  vec2 px = screen + vec2(offset.x, -offset.y) * pxPerTile;
  return vec4(px / (0.5 * vec2(gEast.w, gNorth.w)), 0.0, 1.0);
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
