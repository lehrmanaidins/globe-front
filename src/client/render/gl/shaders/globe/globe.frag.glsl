#version 300 es
precision highp float;

// Draws the globe: ray-casts a unit sphere per pixel, finds the cube face and
// atlas tile under it (equiangular cube-sphere, see globe/CubeGlobe.ts), and
// samples that face's flat render, which the rest of the renderer drew into
// uFaceTex[i] with the camera uFaceCam[i] (atlas tile -> clip).

uniform sampler2D uFaceTex0;
uniform sampler2D uFaceTex1;
uniform sampler2D uFaceTex2;
uniform sampler2D uFaceTex3;
uniform sampler2D uFaceTex4;
uniform sampler2D uFaceTex5;
uniform mat3 uFaceCam[6];
uniform float uFaceOn[6];    // 1 when the face was rendered this frame
uniform float uFaceInset[6]; // tiles to keep inside the face's edges
uniform vec3 uFaceC[6];      // centre axis
uniform vec3 uFaceR[6];      // atlas +x axis
uniform vec3 uFaceD[6];      // atlas +y axis
uniform vec2 uFaceCell[6];   // atlas cell, in faces
uniform float uFaceSize;     // tiles
uniform vec2 uRes;           // screen size, pixels
uniform vec3 uEye;           // camera position (unit-sphere space)
uniform vec3 uForward;
uniform vec3 uEast;          // screen right
uniform vec3 uNorth;         // screen up
uniform float uFocal;        // pixels
uniform vec3 uFallbackColor;
uniform vec3 uSpaceColor;
uniform vec3 uAtmoColor;

in vec2 vUV;
out vec4 fragColor;

const float QUARTER_PI = 0.7853981633974483;

vec3 sampleFace(int f, vec2 uv) {
  if (f == 0) return texture(uFaceTex0, uv).rgb;
  if (f == 1) return texture(uFaceTex1, uv).rgb;
  if (f == 2) return texture(uFaceTex2, uv).rgb;
  if (f == 3) return texture(uFaceTex3, uv).rgb;
  if (f == 4) return texture(uFaceTex4, uv).rgb;
  return texture(uFaceTex5, uv).rgb;
}

void main() {
  vec2 px = vUV * uRes;
  vec2 uv = (px - 0.5 * uRes) / uFocal;
  vec3 d = normalize(uForward + uv.x * uEast + uv.y * uNorth);
  float b = dot(uEye, d);
  float e2 = dot(uEye, uEye);
  float disc = b * b - (e2 - 1.0);

  if (disc < 0.0) {
    // Off the globe: space, with a thin atmosphere halo past the rim.
    float dmin = sqrt(max(e2 - b * b, 0.0));
    float glow = exp(-(dmin - 1.0) * 28.0);
    fragColor = vec4(mix(uSpaceColor, uAtmoColor, clamp(glow, 0.0, 1.0) * 0.55), 1.0);
    return;
  }

  vec3 q = uEye + (-b - sqrt(disc)) * d;

  // The face whose centre axis is nearest.
  int face = 0;
  float best = -2.0;
  for (int i = 0; i < 6; i++) {
    float k = dot(q, uFaceC[i]);
    if (k > best) {
      best = k;
      face = i;
    }
  }

  vec3 col = uFallbackColor;
  if (uFaceOn[face] > 0.5) {
    float k = dot(q, uFaceC[face]);
    float a = atan(dot(q, uFaceR[face]) / k) / QUARTER_PI;
    float c = atan(dot(q, uFaceD[face]) / k) / QUARTER_PI;
    vec2 local = (vec2(a, c) + 1.0) * 0.5 * uFaceSize;
    // Stay off the face's edge: past it the flat render holds the atlas
    // neighbour, which is void or another part of the globe.
    float inset = uFaceInset[face];
    local = clamp(local, vec2(inset), vec2(uFaceSize - inset));
    vec2 tile = uFaceCell[face] * uFaceSize + local;
    vec3 clip = uFaceCam[face] * vec3(tile, 1.0);
    col = sampleFace(face, clip.xy * 0.5 + 0.5);
  }

  // Darken toward the rim only, so the part being played stays true-colour.
  float facing = dot(q, -uForward);
  col *= mix(0.55, 1.0, smoothstep(0.0, 0.6, facing));
  fragColor = vec4(col, 1.0);
}
