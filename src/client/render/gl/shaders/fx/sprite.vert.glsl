#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec3 aInstPos;   // x, y, fxType
layout(location = 2) in vec2 aInstFlags; // frameIdx (uint8), alpha (uint8)

uniform mat3 uCamera;
uniform vec4 uFxUV[FX_TYPE_COUNT];    // vTop, vSpan, uFrameSpan, 0
uniform vec4 uFxWorld[FX_TYPE_COUNT]; // worldW, worldH, billboard (0/1), 0
// 0 = every sprite (flat map), 1 = only those painted on the ground (a
// globe's face renders), 2 = only the billboards (over a globe, upright).
uniform int uLayer;

out vec2  vAtlasUV;
flat out float vAlpha;

#include "globe-place"

void main() {
  int type = int(aInstPos.z + 0.5);
  float frameIdx = floor(aInstFlags.x + 0.5);
  float alpha = aInstFlags.y / 255.0;

  vec4 uv = uFxUV[type];
  vec4 world = uFxWorld[type];

  bool billboard = world.z > 0.5;
  if ((uLayer == 1 && billboard) || (uLayer == 2 && !billboard)) {
    gl_Position = GLOBE_OFFSCREEN;
    vAtlasUV = vec2(0.0);
    vAlpha = 0.0;
    return;
  }

  vec2 center = vec2(aInstPos.x + 0.5, aInstPos.y + 0.5);
  vec2 offset = (aPos - 0.5) * vec2(world.x, world.y);

  // Flat: the camera transform. Over a globe: a screen-facing quad standing
  // on the sphere at the anchor, upright, hidden on the far side.
  gl_Position = mapPlace(uCamera, center, offset);

  float u = (frameIdx + aPos.x) * uv.z;
  float v = uv.x + aPos.y * uv.y;
  vAtlasUV = vec2(u, v);
  vAlpha = alpha;
}
