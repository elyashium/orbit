import { useEffect, useRef } from "react";
import * as THREE from "three";

/**
 * Orbit's mark: a soft iridescent blob that breathes (vertex noise), with a few paper planes flying
 * tilted loops around it, passing in front of and behind it. Transparent canvas, pauses when the
 * tab is hidden, and slows right down for people who prefer reduced motion.
 */

const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

const BLOB_VERT = /* glsl */ `
uniform float uTime; uniform float uAmp;
varying vec3 vNormal; varying vec3 vView; varying float vNoise; varying vec3 vPos;
${NOISE}
void main(){
  // Low-frequency noise only: a soft, breathing surface rather than a spiky one.
  float n = snoise(normal * 0.9 + vec3(uTime * 0.22));
  n += 0.35 * snoise(normal * 1.7 - vec3(uTime * 0.17));
  vNoise = n;
  vec3 displaced = position + normal * n * uAmp;
  vec4 mv = modelViewMatrix * vec4(displaced, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  vPos = displaced;
  gl_Position = projectionMatrix * mv;
}`;

const BLOB_FRAG = /* glsl */ `
uniform float uTime;
varying vec3 vNormal; varying vec3 vView; varying float vNoise; varying vec3 vPos;
float hash(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164))) * 43758.5453); }
void main(){
  float fres = pow(1.0 - max(dot(vNormal, vView), 0.0), 2.2);
  vec3 deep = vec3(0.95, 0.47, 0.30);   // orange
  vec3 mid  = vec3(0.94, 0.50, 0.91);   // pink
  vec3 rim  = vec3(1.00, 0.93, 0.88);   // cream rim
  vec3 col = mix(deep, mid, smoothstep(-0.6, 0.8, vNoise + vNormal.y * 0.6));
  col = mix(col, rim, fres);
  // soft highlight top-left
  vec3 L = normalize(vec3(-0.5, 0.8, 0.6));
  col += pow(max(dot(reflect(-L, vNormal), vView), 0.0), 24.0) * 0.35;
  // a few twinkles drifting on the surface, like the reference's sparkles
  vec3 grid = vPos * 7.0 + vec3(0.0, uTime * 0.5, 0.0);
  vec3 cell = floor(grid);
  float d = length(fract(grid) - 0.5);
  float tw = step(0.975, hash(cell)) * smoothstep(0.16, 0.0, d) * (0.5 + 0.5 * sin(uTime * 3.0 + hash(cell) * 30.0));
  col += tw * 0.9;
  gl_FragColor = vec4(col, 0.97);
}`;

/**
 * A folded dart, like a classic paper plane: two long swept wings meeting at a centre crease,
 * with the keel folded down underneath. Flat triangles, so the folds catch the light.
 */
function paperPlaneGeometry() {
  const nose = [0, 0.02, 0.62];
  const tipL = [-0.5, 0.1, -0.42], tipR = [0.5, 0.1, -0.42];   // wing tips, slightly raised
  const crease = [0, 0, -0.34];                                 // where the wings meet at the back
  const foldL = [-0.13, 0.02, -0.46], foldR = [0.13, 0.02, -0.46]; // inner flaps by the crease
  const keel = [0, -0.2, -0.44];                                // folded-down body
  const tris = [
    nose, tipL, foldL, nose, foldL, crease,     // left wing (two facets)
    nose, crease, foldR, nose, foldR, tipR,     // right wing (two facets)
    nose, crease, keel,                         // keel
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** The four-point sparkle that trails each plane. */
function sparkleGeometry() {
  const s = new THREE.Shape();
  const r = 0.5, w = 0.11;
  s.moveTo(0, r);
  s.quadraticCurveTo(w, w, r, 0);
  s.quadraticCurveTo(w, -w, 0, -r);
  s.quadraticCurveTo(-w, -w, -r, 0);
  s.quadraticCurveTo(-w, w, 0, r);
  return new THREE.ShapeGeometry(s, 6);
}

interface Flight { mesh: THREE.Mesh; trail: THREE.Mesh[]; radius: number; speed: number; phase: number; tilt: THREE.Euler; bob: number }

export function OrbitScene({ size = 220, planes = 5, className }: { size?: number; planes?: number; className?: string }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Generous canvas so the planes' loops never touch its edges (layout space is trimmed in CSS).
    const width = size * 2.6, height = size * 1.7;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      el.classList.add("no-webgl"); // CSS fallback: a gradient orb
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 100);
    camera.position.set(0, 0.35, 7.2);
    camera.lookAt(0, 0, 0);

    const blobMat = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uAmp: { value: 0.11 } }, vertexShader: BLOB_VERT, fragmentShader: BLOB_FRAG, transparent: true });
    const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 64), blobMat);
    scene.add(blob);

    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-2, 3, 4);
    scene.add(sun);

    const planeGeo = paperPlaneGeometry();
    // Ink-black paper: the folds still show because each facet catches the light differently.
    const planeMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.45, metalness: 0.05, flatShading: true, side: THREE.DoubleSide });
    const sparkGeo = sparkleGeometry();
    const TRAIL = 6; // sparkles left behind each plane, fading out
    const flights: Flight[] = Array.from({ length: planes }, (_, i) => {
      const mesh = new THREE.Mesh(planeGeo, planeMat);
      // A single plane is the hero: larger, on a wider and calmer loop.
      mesh.scale.setScalar(planes === 1 ? 0.62 : 0.4 + (i % 3) * 0.08);
      scene.add(mesh);
      const trail = Array.from({ length: TRAIL }, (_, k) => {
        const m = new THREE.Mesh(sparkGeo, new THREE.MeshBasicMaterial({ color: 0x1a1a1a, side: THREE.DoubleSide, transparent: true, opacity: 1 - k / TRAIL, depthWrite: false }));
        scene.add(m);
        return m;
      });
      return {
        mesh,
        trail,
        radius: planes === 1 ? 2.05 : 1.75 + (i % 3) * 0.45,
        speed: planes === 1 ? 0.42 : (0.32 + i * 0.06) * (i % 2 ? -1 : 1),
        phase: (i / planes) * Math.PI * 2,
        tilt: planes === 1 ? new THREE.Euler(0.42, 0, -0.26) : new THREE.Euler(0.35 + i * 0.22, 0, (i % 2 ? -1 : 1) * (0.25 + i * 0.12)),
        bob: planes === 1 ? 0.28 : 0.15 + (i % 2) * 0.1,
      };
    });

    const pos = new THREE.Vector3(), ahead = new THREE.Vector3(), up = new THREE.Vector3(), behind = new THREE.Vector3();
    const worldUp = new THREE.Vector3(0, 1, 0), toCentre = new THREE.Vector3(), side = new THREE.Vector3();
    // A tilted ellipse with a gentle rise and fall twice per lap, so the plane climbs, banks
    // round the blob, passes behind it and dives back out in front.
    const pathPoint = (f: Flight, t: number, out: THREE.Vector3) => {
      const a = f.phase + t * f.speed;
      out.set(Math.cos(a) * f.radius * 1.3, Math.sin(a * 2) * f.bob, Math.sin(a) * f.radius);
      return out.applyEuler(f.tilt);
    };

    let raf = 0, last = performance.now(), t = 0, visible = true;
    const onVis = () => (visible = !document.hidden);
    document.addEventListener("visibilitychange", onVis);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt * (reduced ? 0.15 : 1);
      blobMat.uniforms.uTime.value = t;
      blob.rotation.y = t * 0.15;
      for (const f of flights) {
        const dir = Math.sign(f.speed);
        pathPoint(f, t, pos);
        pathPoint(f, t + 0.06 * dir, ahead);
        f.mesh.position.copy(pos);
        // Bank into the turn: tilt "up" toward the blob, more where the path curves hardest,
        // plus a slow roll so it feels like it's riding the air rather than on a rail.
        toCentre.copy(pos).negate().normalize();
        side.copy(ahead).sub(pos).normalize().cross(worldUp);
        const bank = 0.55 + 0.15 * Math.sin(t * 0.9 + f.phase);
        up.copy(worldUp).addScaledVector(toCentre, bank).addScaledVector(side, 0.08 * Math.sin(t * 1.7)).normalize();
        f.mesh.up.copy(up);
        f.mesh.lookAt(ahead);
        // Sparkle trail: points along the path just behind, shrinking, fading and twinkling.
        f.trail.forEach((m, k) => {
          pathPoint(f, t - (0.07 + k * 0.075) * dir, behind);
          m.position.copy(behind).addScaledVector(up, -0.08 - k * 0.015);
          m.quaternion.copy(camera.quaternion);
          m.rotateZ(t * (1.4 + k * 0.2) + k);
          const life = 1 - k / f.trail.length;
          m.scale.setScalar((0.05 + 0.11 * life) * (0.75 + 0.25 * Math.sin(t * 5 + k * 1.3)));
          (m.material as THREE.MeshBasicMaterial).opacity = 0.9 * life;
        });
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      planeGeo.dispose();
      planeMat.dispose();
      sparkGeo.dispose();
      for (const f of flights) for (const m of f.trail) (m.material as THREE.Material).dispose();
      blob.geometry.dispose();
      blobMat.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [size, planes]);

  return <div ref={host} className={`orbit-scene ${className ?? ""}`} style={{ width: size * 2.6, height: size * 1.7, margin: `${-size * 0.3}px ${-size * 0.35}px` }} aria-hidden="true" />;
}
