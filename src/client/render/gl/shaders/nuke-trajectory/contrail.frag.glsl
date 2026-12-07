#version 300 es
precision highp float;

// A missile's contrail over a globe: fades from the launch (t = 0) to full
// at the missile (t = 1), soft across its width.

in float vT;
in float vArcDist;
in float vEdgeDist;
in float vGlobeVis;

uniform vec3 uColor;
uniform float uAlpha;

out vec4 fragColor;

void main() {
  if (vGlobeVis < 0.0) discard;
  float across = 1.0 - smoothstep(0.35, 1.0, abs(vEdgeDist));
  float along = smoothstep(0.0, 1.0, vT);
  float a = across * along * uAlpha;
  if (a < 0.01) discard;
  fragColor = vec4(uColor, a);
}
