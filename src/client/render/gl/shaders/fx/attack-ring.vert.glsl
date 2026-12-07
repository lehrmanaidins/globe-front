#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec3 aInstData; // x, y, alpha

uniform mat3 uCamera;
uniform float uTilesPerPx;
// Quad half-size in screen px; visible outer ring = 0.8× (frag OUTER_R),
// the rest is headroom for SDF AA.
uniform float uRingScreenPx;

out vec2  vLocalPos;
flat out float vAlpha;
out float vGlobeVis;

#include "globe-place"

void main() {
  vec2 center = vec2(aInstData.x + 0.5, aInstData.y + 0.5);
  vAlpha = aInstData.z;

  float worldRadius = uRingScreenPx * uTilesPerPx;
  vec2 worldPos = center + (aPos - 0.5) * worldRadius * 2.0;

  // On a globe: draped over the sphere around the target, so it stays round
  // and whole across cube face edges.
  gl_Position = mapGround(uCamera, center, worldPos - center);
  vGlobeVis = mapGroundVisibility(center, worldPos - center);

  vLocalPos = (aPos - 0.5) * 2.0;
}
