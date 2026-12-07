#version 300 es
precision highp float;

// A trajectory marker (zone circle, intercept X) at a 3D point over a globe.

layout(location = 0) in vec2 aCorner; // [-1, +1]

uniform vec3 uMarkerPoint;   // world point
uniform vec4 uMarker;        // (t, type: 0=circle 1=X, 0, 0)
uniform vec2 uMarkerRadii;   // (circleRadiusPx, xRadiusPx)

out vec2 vUV;
flat out float vType;

#include "globe-place"

void main() {
  vType = uMarker.y;
  vUV = aCorner;
  vec4 c = globeClip(uMarkerPoint);
  if (c.x > 1.5 || globeVisibility(uMarkerPoint) < 0.0) {
    gl_Position = GLOBE_OFFSCREEN;
    return;
  }
  float radius = vType < 0.5 ? uMarkerRadii.x : uMarkerRadii.y;
  vec2 halfView = 0.5 * vec2(gEast.w, gNorth.w);
  gl_Position = vec4(c.xy + aCorner * radius / halfView, 0.0, 1.0);
}
