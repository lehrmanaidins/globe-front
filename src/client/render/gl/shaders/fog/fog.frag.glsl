#version 300 es
precision highp float;
// Fog of war: darkens the map where the local player's side has no sight.
// uFog is the vision mask, one texel per fog cell (1 = in sight), sampled
// linearly so the fog's edge is soft.
uniform sampler2D uFog;
uniform float uStrength; // darkness in the fog, 0..1
in vec2 vUV;
out vec4 fragColor;
void main() {
  float seen = texture(uFog, vUV).r;
  fragColor = vec4(0.0, 0.0, 0.0, (1.0 - seen) * uStrength);
}
