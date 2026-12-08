#version 300 es
precision highp float;

// One piece of a SAM network's reach on a globe: a SAM's ball of range, or
// a radar's 60° cone of it, cut off below a few degrees over the horizon.
// Ray-cast in the fragment shader, which also drops whatever of its surface
// lies inside another piece of the same network (one volume, unioned). The
// quad only has to cover the ball on screen.

layout(location = 0) in vec2 aPos;      // unit quad [0,1]
layout(location = 1) in vec3 aInstance; // tile x, y, range (tiles)
layout(location = 2) in vec4 aColor;    // r, g, b, alpha
layout(location = 3) in vec3 aCut;      // horizon slope, aim tile x, y (x < 0: all round)
layout(location = 4) in vec3 aGroup;    // group's first shape, its count, this shape's index

flat out vec3 vCenter; // site, on the unit sphere
flat out float vRho;   // range in world units
flat out vec4 vColor;
flat out float vSlope;
flat out vec3 vAim;    // unit tangent it faces, or zero all round
flat out ivec3 vGroup;

#include "globe-place"

void main() {
  vec3 q = globeTileDir(aInstance.xy + 0.5);
  float rho = aInstance.z / gParams.y;
  vCenter = q;
  vRho = rho;
  vColor = aColor;
  vSlope = aCut.x;
  vGroup = ivec3(aGroup + 0.5);
  vAim = vec3(0.0);
  if (aCut.y >= 0.0) {
    vec3 a = globeTileDir(aCut.yz + 0.5) - q;
    a -= q * dot(a, q);
    if (dot(a, a) > 1e-12) vAim = normalize(a);
  }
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
