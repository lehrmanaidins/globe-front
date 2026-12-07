#version 300 es
precision highp float;

// Shapes in the space around a globe (OrbitPass): satellite view cones,
// rod target bands, orbit paths. Points are world points (unit sphere);
// clip w is the view depth, so values interpolate in perspective.

layout(location = 0) in vec3 aPoint;
layout(location = 1) in vec2 aMeta; // x: 0 at a cone's tip or a disc's centre .. 1 at its rim; y: -1..1 across a band

out vec3 vPoint;
out vec2 vMeta;

#include "globe-place"

void main() {
  vPoint = aPoint;
  vMeta = aMeta;
  vec3 v = aPoint - gEye.xyz;
  float depth = dot(v, gForward.xyz);
  if (depth <= 1e-6) {
    gl_Position = GLOBE_OFFSCREEN;
    return;
  }
  vec2 px = vec2(dot(v, gEast.xyz), dot(v, gNorth.xyz)) * gForward.w;
  gl_Position = vec4(px / (0.5 * vec2(gEast.w, gNorth.w)), 0.0, depth);
}
