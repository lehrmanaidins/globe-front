#version 300 es
precision highp float;
precision highp usampler2D;

uniform usampler2D uTileTex;   // R16UI — tile state per cell
uniform usampler2D uRelationTex; // R8UI — relationship matrix (ownerA × ownerB)
uniform vec2 uMapSize;
uniform uint uHighlightOwner;
uniform int uHighlightThicken; // Chebyshev radius for highlight expansion

out vec4 fragColor;

uint getOwner(ivec2 c) {
  if (c.x < 0 || c.y < 0 || c.x >= int(uMapSize.x) || c.y >= int(uMapSize.y))
    return 0u;
  return texelFetch(uTileTex, c, 0).r & uint(OWNER_MASK);
}

// Cube-sphere maps (utils/CubeFolds.ts): a cardinal step off a face's edge
// lands elsewhere in the atlas. uCubeN is 0 on a flat map.
uniform int uCubeN;
uniform vec4 uFold[24];   // per face and direction: P.xy, D.xy
uniform int uCellFace[12];

// dir: 0 north, 1 south, 2 west, 3 east.
uint stepOwner(ivec2 tc, ivec2 step, int dir) {
  ivec2 c = tc + step;
  if (uCubeN > 0) {
    ivec2 cell = tc / uCubeN;
    bool off = c.x < 0 || c.y < 0 || c.x / uCubeN != cell.x || c.y / uCubeN != cell.y;
    if (off) {
      int f = uCellFace[cell.y * 4 + cell.x];
      if (f < 0) return 0u;
      ivec2 local = tc - cell * uCubeN;
      float t = float(dir < 2 ? local.x : local.y);
      vec4 fd = uFold[f * 4 + dir];
      c = ivec2(fd.xy + t * fd.zw + 0.5);
    }
  }
  return getOwner(c);
}

// The owner `off` tiles from tc (the highlight's thickening rings). Across
// one folded face edge, the offset carries on straight into the next face;
// past a cube corner there is no single way round, so it reads as `self`
// (no edge) and the cardinal check above decides.
uint ringOwner(ivec2 tc, ivec2 off, uint self) {
  ivec2 c = tc + off;
  if (uCubeN == 0) return getOwner(c);
  int n = uCubeN;
  ivec2 cell = tc / n;
  ivec2 lo = cell * n;
  ivec2 hi = lo + (n - 1);
  bool outX = c.x < lo.x || c.x > hi.x;
  bool outY = c.y < lo.y || c.y > hi.y;
  if (!outX && !outY) return getOwner(c);
  if (outX && outY) return self;
  int f = uCellFace[cell.y * 4 + cell.x];
  if (f < 0) return 0u;
  int dir;
  int t;
  int k;
  if (outY) {
    dir = c.y < lo.y ? 0 : 1;
    t = c.x - lo.x;
    k = dir == 0 ? lo.y - c.y : c.y - hi.y;
  } else {
    dir = c.x < lo.x ? 2 : 3;
    t = c.y - lo.y;
    k = dir == 2 ? lo.x - c.x : c.x - hi.x;
  }
  vec4 fd = uFold[f * 4 + dir];
  // The first tile over the edge, then k - 1 more straight into that face.
  ivec2 p = ivec2(fd.xy + float(t) * fd.zw + 0.5);
  ivec2 centre = (p / n) * n + n / 2;
  ivec2 inward = abs(fd.z) > 0.5
    ? ivec2(0, p.y < centre.y ? 1 : -1)
    : ivec2(p.x < centre.x ? 1 : -1, 0);
  return getOwner(p + inward * (k - 1));
}

void main() {
  ivec2 tc = ivec2(gl_FragCoord.xy);
  if (tc.x >= int(uMapSize.x) || tc.y >= int(uMapSize.y)) discard;

  uint raw = texelFetch(uTileTex, tc, 0).r;
  uint owner = raw & uint(OWNER_MASK);

  // --- Border detection ---
  float borderType = 0.0; // 0=interior, ~0.5=normal border, ~1.0=highlight border
  uint maxRel = 0u;       // 0=neutral, 1=friendly, 2=embargo

  if (owner != 0u) {
    // Cardinal neighbor check (standard border)
    uint n = stepOwner(tc, ivec2( 0, -1), 0);
    uint s = stepOwner(tc, ivec2( 0,  1), 1);
    uint w = stepOwner(tc, ivec2(-1,  0), 2);
    uint e = stepOwner(tc, ivec2( 1,  0), 3);

    bool isBorder = (n != owner) || (s != owner) || (w != owner) || (e != owner);

    if (isBorder) {
      borderType = 0.5; // normal border

      // Relationship lookup for each cardinal neighbor with different owner
      if (n != owner && n != 0u) maxRel = max(maxRel, texelFetch(uRelationTex, ivec2(owner, n), 0).r);
      if (s != owner && s != 0u) maxRel = max(maxRel, texelFetch(uRelationTex, ivec2(owner, s), 0).r);
      if (w != owner && w != 0u) maxRel = max(maxRel, texelFetch(uRelationTex, ivec2(owner, w), 0).r);
      if (e != owner && e != 0u) maxRel = max(maxRel, texelFetch(uRelationTex, ivec2(owner, e), 0).r);
    }

    // Highlight: N-tile Chebyshev expansion
    if (uHighlightOwner != 0u && owner == uHighlightOwner) {
      if (isBorder) {
        borderType = 1.0; // upgrade to highlight border
      } else {
        // Check expanding rings for any tile with different owner
        for (int d = 1; d <= 10; d++) {
          if (d > uHighlightThicken) break;
          bool found = false;
          // Check all tiles at Chebyshev distance d
          for (int i = -d; i <= d; i++) {
            // Top/bottom edges
            if (ringOwner(tc, ivec2(i, -d), owner) != owner) { found = true; break; }
            if (ringOwner(tc, ivec2(i,  d), owner) != owner) { found = true; break; }
          }
          if (!found) {
            for (int i = -d + 1; i <= d - 1; i++) {
              // Left/right edges (excluding corners already checked)
              if (ringOwner(tc, ivec2(-d, i), owner) != owner) { found = true; break; }
              if (ringOwner(tc, ivec2( d, i), owner) != owner) { found = true; break; }
            }
          }
          if (found) {
            borderType = 1.0; // highlight border
            break;
          }
        }
      }
    }
  }

  // A = relationship: 0.0=neutral, 0.5=friendly, 1.0=embargo
  float relation = float(maxRel) * 0.5;
  // G channel is unused (formerly emberIntensity; ember is now computed in
  // FalloutBloomPass and FalloutLightPass). B channel is unused (defense post
  // proximity is now computed per-tile by DefenseCoveragePass).
  fragColor = vec4(borderType, 0.0, 0.0, relation);
}
