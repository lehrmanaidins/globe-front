#version 300 es
precision highp float;

flat in vec3 vCenter;
flat in float vRho;
flat in vec4 vColor;

uniform float uTime;
uniform float uAlpha;

out vec4 fragColor;

#include "globe-place"

// Opacity of the dome's shell where the view ray meets it at t, or 0 where
// that point is under the ground or behind the globe.
float shell(vec3 eye, vec3 dir, float t, float tGlobe) {
  if (t <= 0.0 || t >= tGlobe) return 0.0;
  vec3 p = eye + dir * t;
  float h = length(p) - 1.0;
  if (h < 0.0) return 0.0;
  vec3 n = (p - vCenter) / vRho;
  float facing = abs(dot(n, dir));
  // Glassy: faint face-on, bright at the silhouette.
  float a = 0.07 + 0.6 * pow(1.0 - facing, 3.0);
  // Rings of latitude drifting up the dome.
  float lat = h / vRho;
  float band = 0.5 + 0.5 * sin((lat * 9.0 - uTime * 0.6) * 6.2831853);
  a += 0.06 * smoothstep(0.85, 1.0, band);
  // Where it meets the ground.
  float w = max(fwidth(h), 1e-6);
  a += 0.7 * (1.0 - smoothstep(0.0, 2.0 * w, h));
  return a;
}

void main() {
  vec3 eye = gEye.xyz;
  vec2 px = gl_FragCoord.xy - 0.5 * vec2(gEast.w, gNorth.w);
  vec3 dir = normalize(gForward.xyz * gForward.w + gEast.xyz * px.x + gNorth.xyz * px.y);

  vec3 oc = eye - vCenter;
  float b = dot(oc, dir);
  float disc = b * b - (dot(oc, oc) - vRho * vRho);
  if (disc <= 0.0) discard;
  float sq = sqrt(disc);

  float bg = dot(eye, dir);
  float discG = bg * bg - (dot(eye, eye) - 1.0);
  float tGlobe = discG > 0.0 ? -bg - sqrt(discG) : 1e9;

  float front = shell(eye, dir, -b - sq, tGlobe);
  float back = 0.6 * shell(eye, dir, -b + sq, tGlobe);
  float a = clamp(front + back * (1.0 - front), 0.0, 1.0) * uAlpha * vColor.a;
  if (a < 0.004) discard;
  fragColor = vec4(vColor.rgb, a);
}
