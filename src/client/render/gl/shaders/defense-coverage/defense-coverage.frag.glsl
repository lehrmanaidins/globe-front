#version 300 es
precision highp float;
precision highp usampler2D;

// Writes 1.0 into the coverage texture for every tile within `vRange` of the
// post being stamped AND owned by that post's owner. The texture is cleared to
// 0 first, so a tile no post touches stays 0. Overlapping circles from the same
// owner compose as a boolean union (1.0 over 1.0 is still 1.0 — no blending);
// circles from other owners discard at this tile and leave it untouched.
//
// On a globe the circle is measured on the sphere (great-circle distance in
// tiles), and each instance covers one cube face, so a post's range carries
// on across face edges as one round patch.

uniform usampler2D uTileTex;  // R16UI — tile state per cell
uniform vec2 uMapSize;
// Globe only: face size (tiles), tiles per radian, and each face's atlas cell
// and centre / atlas-right / atlas-down axes.
uniform float uFaceSize;
uniform float uTilesPerRadian;
uniform vec2 uFaceCell[6];
uniform vec3 uFaceC[6];
uniform vec3 uFaceR[6];
uniform vec3 uFaceD[6];

flat in vec2 vPostCenter;
flat in float vOwner;
flat in vec3 vPostDir;
flat in int vFace;
flat in float vRange;

out vec4 fragColor;

const float QUARTER_PI = 0.7853981633974483;

void main() {
  ivec2 tc = ivec2(gl_FragCoord.xy);
  if (tc.x >= int(uMapSize.x) || tc.y >= int(uMapSize.y)) discard;

  if (vFace < 0) {
    // Circle test in tile-integer space (matches the old per-fragment loop).
    float dx = float(tc.x) - vPostCenter.x;
    float dy = float(tc.y) - vPostCenter.y;
    if (dx * dx + dy * dy > vRange * vRange) discard;
  } else {
    vec2 local = (vec2(tc) + 0.5) / uFaceSize - uFaceCell[vFace];
    if (any(lessThan(local, vec2(0.0))) || any(greaterThanEqual(local, vec2(1.0)))) {
      discard;
    }
    vec2 t = tan((local * 2.0 - 1.0) * QUARTER_PI);
    vec3 q = normalize(uFaceC[vFace] + t.x * uFaceR[vFace] + t.y * uFaceD[vFace]);
    // Great-circle angle from the chord: steady at the small angles involved.
    float ang = 2.0 * asin(min(1.0, 0.5 * length(q - vPostDir)));
    if (ang * uTilesPerRadian > vRange) discard;
  }

  // Same-owner test: only the tile's own owner's posts defend it.
  uint owner = texelFetch(uTileTex, tc, 0).r & uint(OWNER_MASK);
  if (owner != uint(vOwner)) discard;

  fragColor = vec4(1.0);
}
