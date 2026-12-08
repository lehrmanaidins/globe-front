#version 300 es
precision highp float;
precision highp sampler2D;

flat in vec3 vCenter;
flat in float vRho;
flat in vec4 vColor;
flat in float vSlope;
flat in vec3 vAim;
flat in ivec3 vGroup;

uniform float uTime;
uniform float uAlpha;
// Every shape, two texels each: (tile x, y, range, slope), (aim x, aim y, -, -).
uniform sampler2D uShapes;

out vec4 fragColor;

#include "globe-place"

// cos 30°: a radar sees 30° either side of its aim (Detection.radarFaces).
const float CONE_COS = 0.8660254;
const int MAX_GROUP = 512;

struct Shape {
  vec3 c;
  float rho;
  float slope;
  vec3 aim;
};

// How far p is above the cone that lifts the reach off the horizon
// (Detection.inLiftedDome: h >= slope * d), in world units.
float aboveCut(Shape s, vec3 p) {
  float h = length(p) - 1.0;
  return h - s.slope * length(p - s.c * dot(p, s.c));
}

// How far p is inside a radar's 60° cone (Detection.radarFaces); large all round.
float inCone(Shape s, vec3 p) {
  if (dot(s.aim, s.aim) == 0.0) return 1e9;
  vec3 q = p - s.c;
  vec3 qt = q - s.c * dot(q, s.c);
  return dot(qt, s.aim) - CONE_COS * length(qt);
}

Shape fetchShape(int i) {
  int w = textureSize(uShapes, 0).x;
  int k = 2 * i;
  ivec2 at = ivec2(k % w, k / w);
  vec4 a = texelFetch(uShapes, at, 0);
  vec4 b = texelFetch(uShapes, at + ivec2(1, 0), 0);
  Shape s;
  s.c = globeTileDir(a.xy + 0.5);
  s.rho = a.z / gParams.y;
  s.slope = a.w;
  s.aim = vec3(0.0);
  if (b.x >= 0.0) {
    vec3 d = globeTileDir(b.xy + 0.5) - s.c;
    d -= s.c * dot(d, s.c);
    if (dot(d, d) > 1e-12) s.aim = normalize(d);
  }
  return s;
}

// Whether p is inside another shape of this one's group: its surface there
// is inside the network's volume, not on its outside.
bool insideOther(vec3 p) {
  for (int k = 0; k < MAX_GROUP; k++) {
    if (k >= vGroup.y) break;
    int i = vGroup.x + k;
    if (i == vGroup.z) continue;
    vec4 a = texelFetch(uShapes, ivec2((2 * i) % textureSize(uShapes, 0).x,
                                       (2 * i) / textureSize(uShapes, 0).x), 0);
    // Quick out before the rest: too far from its centre.
    vec3 c = globeTileDir(a.xy + 0.5);
    float rho = a.z / gParams.y;
    float eps = 1e-4 * rho;
    if (length(p - c) >= rho - eps) continue;
    Shape s = fetchShape(i);
    if (aboveCut(s, p) > eps && inCone(s, p) > eps) return true;
  }
  return false;
}

Shape self() {
  Shape s;
  s.c = vCenter;
  s.rho = vRho;
  s.slope = vSlope;
  s.aim = vAim;
  return s;
}

// Opacity of the shell where the view ray meets this shape's ball at t, or
// 0 where that point is cut away, behind the globe, or inside the network.
float shell(vec3 eye, vec3 dir, float t, float tGlobe) {
  if (t <= 0.0 || t >= tGlobe) return 0.0;
  Shape s = self();
  vec3 p = eye + dir * t;
  float cut = aboveCut(s, p);
  float cone = inCone(s, p);
  if (cut < 0.0 || cone < 0.0) return 0.0;
  if (insideOther(p)) return 0.0;
  vec3 n = (p - vCenter) / vRho;
  float facing = abs(dot(n, dir));
  // Glassy: faint face-on, bright at the silhouette.
  float a = 0.07 + 0.6 * pow(1.0 - facing, 3.0);
  // Rings of latitude drifting up the dome.
  float lat = (length(p) - 1.0) / vRho;
  float band = 0.5 + 0.5 * sin((lat * 9.0 - uTime * 0.6) * 6.2831853);
  a += 0.06 * smoothstep(0.85, 1.0, band);
  // Its lower edge, a few degrees over the horizon.
  float w = max(fwidth(cut), 1e-6);
  a += 0.7 * (1.0 - smoothstep(0.0, 2.0 * w, cut));
  // A radar's side edges.
  if (cone < 1e8) {
    float wc = max(fwidth(cone), 1e-6);
    a += 0.5 * (1.0 - smoothstep(0.0, 2.0 * wc, cone));
  }
  return a;
}

// A radar's flat side faces, faintly, where the ray crosses them inside its
// reach and outside the rest of the network.
float sideFace(vec3 eye, vec3 dir, float tGlobe, float side) {
  vec3 across = cross(vCenter, vAim);
  vec3 edge = vAim * CONE_COS + across * (0.5 * side);
  vec3 n = normalize(cross(vCenter, edge));
  float dn = dot(dir, n);
  if (abs(dn) < 1e-6) return 0.0;
  float t = dot(vCenter - eye, n) / dn;
  if (t <= 0.0 || t >= tGlobe) return 0.0;
  vec3 p = eye + dir * t;
  if (length(p - vCenter) > vRho || dot(p - vCenter, edge) < 0.0) return 0.0;
  if (aboveCut(self(), p) < 0.0 || insideOther(p)) return 0.0;
  return 0.05;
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
  float a = front + back * (1.0 - front);
  if (dot(vAim, vAim) > 0.0) {
    a += sideFace(eye, dir, tGlobe, 1.0) + sideFace(eye, dir, tGlobe, -1.0);
  }
  a = clamp(a, 0.0, 1.0) * uAlpha * vColor.a;
  if (a < 0.004) discard;
  fragColor = vec4(vColor.rgb, a);
}
