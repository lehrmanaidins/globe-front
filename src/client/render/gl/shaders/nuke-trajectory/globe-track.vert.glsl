#version 300 es
precision highp float;

// A line through 3D points over a globe (GlobeFlights.strip), widened on
// screen. Same outputs as nuke-trajectory.vert.glsl, so the trajectory's
// fragment shader serves both.

layout(location = 0) in vec3 aPoint;    // world point (unit sphere)
layout(location = 1) in vec3 aNext;     // the next point (sets the direction)
layout(location = 2) in vec3 aMeta;     // side (-1/+1), t (0..1), distance (tiles)

uniform float uQuadHalfPx;              // halfView-width of the strip in pixels

out float vT;
out float vArcDist;
out float vEdgeDist;
out float vGlobeVis;

#include "globe-place"

void main() {
  vec2 halfView = 0.5 * vec2(gEast.w, gNorth.w);
  vec4 a = globeClip(aPoint);
  vec4 b = globeClip(aNext);
  vT = aMeta.y;
  vArcDist = aMeta.z;
  vEdgeDist = aMeta.x;
  vGlobeVis = globeVisibility(aPoint);
  if (a.x > 1.5 || b.x > 1.5) {
    gl_Position = GLOBE_OFFSCREEN;
    return;
  }
  vec2 sa = a.xy * halfView;
  vec2 d = b.xy * halfView - sa;
  float l = length(d);
  vec2 tang = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  vec2 px = sa + vec2(-tang.y, tang.x) * aMeta.x * uQuadHalfPx;
  gl_Position = vec4(px / halfView, 0.0, 1.0);
}
