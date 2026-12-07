#version 300 es
precision highp float;

in vec3 vPoint;
in vec2 vMeta;

uniform vec3 uColor;
uniform float uAlpha;
// 0: a cone's sides, 1: the ground a cone covers, 2: a band, 3: a path line,
// 4: an outline just outside a disc or a band (vMeta.x 0 at its edge, 1
// further out)
uniform int uMode;

out vec4 fragColor;

#include "globe-place"

void main() {
  // Hidden where the globe is between the camera and this point.
  if (globeVisibility(vPoint) < 0.0) discard;
  float a;
  if (uMode == 0) {
    // Faint at the satellite, firmer where the view meets the ground.
    a = mix(0.2, 1.0, vMeta.x * vMeta.x);
  } else if (uMode == 1) {
    // A faint fill; its outline is drawn apart (mode 4), only where no
    // other disc covers it.
    a = 0.35;
  } else if (uMode == 4) {
    // A crisp line a couple of pixels wide along the disc's edge; the rest
    // of the ring is discarded, so it marks no pixels.
    float w = max(fwidth(vMeta.x), 1e-4);
    a = 1.0 - smoothstep(1.5 * w, 2.5 * w, vMeta.x);
  } else if (uMode == 2) {
    // A faint fill; its edges are drawn apart (mode 4), only where no other
    // band covers them.
    a = 0.35;
  } else {
    a = 1.0 - smoothstep(0.3, 1.0, abs(vMeta.y));
  }
  a *= uAlpha;
  if (a < 0.004) discard;
  fragColor = vec4(uColor, a);
}
