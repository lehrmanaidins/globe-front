#version 300 es
precision highp float;

// A SAM's reach on a globe: the half-ball of its range above it, ray-cast in
// the fragment shader. The quad only has to cover the ball on screen.

layout(location = 0) in vec2 aPos;      // unit quad [0,1]
layout(location = 1) in vec3 aInstance; // tile x, y, range (tiles)
layout(location = 2) in vec4 aColor;    // r, g, b, alpha

uniform mat3 uCamera;

flat out vec3 vCenter; // SAM site, on the unit sphere
flat out float vRho;   // range in world units
flat out vec4 vColor;

#include "globe-place"

void main() {
  vec3 q = globeTileDir(aInstance.xy + 0.5);
  float rho = aInstance.z / gParams.y;
  vCenter = q;
  vRho = rho;
  vColor = aColor;
  float depth = dot(q - gEye.xyz, gForward.xyz);
  if (dot(q, q) < 0.5 || depth - rho <= 1e-4) {
    gl_Position = GLOBE_OFFSCREEN;
    return;
  }
  vec4 c = globeClip(q);
  // A ball's outline on screen, with room for perspective stretch off-axis.
  float rpx = rho * gForward.w / (depth - rho) * 1.35 + 2.0;
  vec2 ndc = rpx / (0.5 * vec2(gEast.w, gNorth.w));
  gl_Position = vec4(c.xy + (aPos * 2.0 - 1.0) * ndc, 0.0, 1.0);
}
