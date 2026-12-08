#version 300 es
precision highp float;

// One instanced quad per defense post (per cube face it reaches, on a globe).
// The quad covers a tile box worked out on the CPU; the fragment shader trims
// it to a circle and filters by tile owner. See DefenseCoveragePass.

layout(location = 0) in vec2 aCorner;  // unit quad corner, [0,1]²
layout(location = 1) in vec3 aPost;     // (tileX, tileY, ownerID)
layout(location = 2) in vec4 aBox;      // (minX, minY, maxX, maxY) in tiles
layout(location = 3) in vec4 aGlobe;    // post direction xyz, w = face (-1 flat)
layout(location = 4) in float aRange;   // tiles the post defends (its level's)

uniform vec2 uMapSize;

flat out vec2 vPostCenter;
flat out float vOwner;
flat out vec3 vPostDir;
flat out int vFace;
flat out float vRange;

void main() {
  vPostCenter = aPost.xy;
  vOwner = aPost.z;
  vPostDir = aGlobe.xyz;
  vFace = int(aGlobe.w);
  vRange = aRange;

  vec2 tilePos = mix(aBox.xy, aBox.zw, aCorner);

  // Tile-resolution FBO (viewport = map size), so map straight to clip space.
  vec2 ndc = (tilePos / uMapSize) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
