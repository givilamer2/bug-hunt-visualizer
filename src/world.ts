import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import {
  archivePoint,
  hashString,
  mulberry32,
  sectorHome,
  sitePoint,
  targetPoint,
  terrainHeight,
  zonePoint,
} from "./positions";
import {
  normalizePhase,
  type CouncilState,
  type HuntEvent,
  type HuntSnapshot,
  type Hunter,
  type Phase,
  type Site,
  type SiteStatus,
  type Zone,
} from "./types";

export type WorldMode = "auto" | "focus" | "overview" | "free" | "fly";

export interface WorldCallbacks {
  onModeChange: (mode: WorldMode, label: string) => void;
  onSelectSite: (site: Site) => void;
}

const BG_HEX = "#04070f";
const BG_COLOR = new THREE.Color(BG_HEX);
const PHASE_COLOR: Record<Phase, string> = {
  scouting: "#6fe3ff",
  hunting: "#ff9d4d",
  review: "#b695ff",
  deadend: "#ff4766",
  idle: "#8b99b1",
};
const PHASE_LABEL: Record<Phase, string> = {
  scouting: "Scouting",
  hunting: "Hunting",
  review: "In review",
  deadend: "Dead end",
  idle: "Idle",
};
const EVENT_LABEL: Record<string, string> = {
  scout: "Scouting",
  hunt: "Hunting",
  review: "In review",
  deadend: "Dead end",
  handoff: "Handoff",
  council: "Council convened",
  finding: "New finding",
  claimable: "Claimable",
  submitted: "Submitted",
};
const EVENT_COLOR: Record<string, string> = {
  scout: "#6fe3ff",
  hunt: "#ff9d4d",
  review: "#b695ff",
  deadend: "#ff4766",
  handoff: "#ffd166",
  council: "#c9b3ff",
  finding: "#6fe3ff",
  claimable: "#ffd166",
  submitted: "#fff0c2",
};
const COUNCIL_GEMINI_COLOR = "#4a8dff";
const COUNCIL_ASTRA_COLOR = "#f5f8ff";
const COORDINATOR_FALLBACK_COLOR = "#c9b3ff";

interface CouncilOrb {
  group: THREE.Group;
  meshMaterial: THREE.MeshBasicMaterial;
  glowMaterial: THREE.SpriteMaterial;
  ringMaterial: THREE.MeshBasicMaterial;
  label: HTMLDivElement;
  phase: number;
  speed: number;
  radius: number;
  tilt: number;
  color: string;
}

interface ZoneView {
  zone: Zone;
  material: THREE.ShaderMaterial;
  labelMaterial: THREE.MeshBasicMaterial;
  labelTexture: THREE.CanvasTexture;
  labelGroup: THREE.Group;
}
const STATUS_COLOR: Record<SiteStatus, string> = {
  "to_review": "#ff9d4d",
  "non-claimable": "#ff4766",
  claimable: "#ffd166",
  submitted: "#fff0c2",
};
const TRAIL_COUNT = 46;
const WORLD_SIZE = 128;
const WATER_Y = -4.15;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function shortestAngle(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function makeGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.22, "rgba(255,255,255,0.72)");
  gradient.addColorStop(0.5, "rgba(255,255,255,0.24)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeSiteLabelTexture(id: number, status: SiteStatus, archive: boolean): THREE.CanvasTexture {
  const width = 220;
  const height = 82;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const accent = STATUS_COLOR[status];
  ctx.clearRect(0, 0, width, height);
  const x = 8;
  const y = 8;
  const w = width - 16;
  const h = height - 16;
  const r = 18;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fillStyle = archive ? "rgba(5,8,16,0.68)" : "rgba(5,9,18,0.86)";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = accent;
  ctx.globalAlpha = status === "non-claimable" ? 0.55 : 0.8;
  ctx.stroke();
  ctx.globalAlpha = 1;
  const text = `#${id}`;
  ctx.font =
    "700 38px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = status === "non-claimable" ? "#ff8a9d" : "#f6f9ff";
  ctx.fillText(text, width / 2, height / 2 + 1);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

interface BugAssets {
  geoBody: THREE.BufferGeometry;
  geoWire: THREE.BufferGeometry;
  geoHead: THREE.BufferGeometry;
  geoLines: THREE.BufferGeometry;
  matBody: THREE.MeshStandardMaterial;
  matWire: THREE.MeshBasicMaterial;
  matLine: THREE.LineBasicMaterial;
  matGlow: THREE.SpriteMaterial;
}

function makeBugAssets(kind: "active" | "claimable", glowTexture: THREE.Texture): BugAssets {
  const accent = kind === "claimable" ? "#ffd166" : "#ff7a45";
  const bodyColor = kind === "claimable" ? "#5b3c0a" : "#2a0e14";
  const geoBody = new THREE.IcosahedronGeometry(0.55, 1);
  geoBody.scale(0.88, 0.56, 1.12);
  const geoWire = new THREE.IcosahedronGeometry(0.575, 1);
  geoWire.scale(0.9, 0.58, 1.14);
  const geoHead = new THREE.SphereGeometry(0.24, 12, 10);
  const linePositions = new Float32Array([
    // antennae
    -0.1, 0.2, 0.72, -0.32, 0.62, 1.15,
    0.1, 0.2, 0.72, 0.32, 0.62, 1.15,
    // legs
    -0.36, -0.08, -0.28, -0.9, -0.38, -0.62,
    0.36, -0.08, -0.28, 0.9, -0.38, -0.62,
    -0.36, -0.08, 0.22, -0.95, -0.42, 0.35,
    0.36, -0.08, 0.22, 0.95, -0.42, 0.35,
  ]);
  const geoLines = new THREE.BufferGeometry();
  geoLines.setAttribute("position", new THREE.BufferAttribute(linePositions, 3));
  const matBody = new THREE.MeshStandardMaterial({
    color: bodyColor,
    emissive: accent,
    emissiveIntensity: kind === "claimable" ? 0.72 : 0.88,
    metalness: 0.45,
    roughness: 0.32,
    flatShading: true,
  });
  const matWire = new THREE.MeshBasicMaterial({
    color: accent,
    wireframe: true,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const matLine = new THREE.LineBasicMaterial({
    color: accent,
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const matGlow = new THREE.SpriteMaterial({
    map: glowTexture,
    color: accent,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  return { geoBody, geoWire, geoHead, geoLines, matBody, matWire, matLine, matGlow };
}

function createBug(assets: BugAssets): THREE.Group {
  const group = new THREE.Group();
  const glow = new THREE.Sprite(assets.matGlow);
  glow.scale.set(1.9, 1.9, 1);
  const body = new THREE.Mesh(assets.geoBody, assets.matBody);
  const wire = new THREE.Mesh(assets.geoWire, assets.matWire);
  const head = new THREE.Mesh(assets.geoHead, assets.matBody);
  head.position.set(0, 0.04, 0.6);
  const lines = new THREE.LineSegments(assets.geoLines, assets.matLine);
  group.add(glow, body, wire, head, lines);
  return group;
}

function makeBeamMaterial(color: THREE.ColorRepresentation, power = 1.8): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: 0 },
      uPower: { value: power },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uPower;
      varying vec2 vUv;
      void main() {
        float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), uPower);
        gl_FragColor = vec4(uColor * (0.55 + 0.7 * fade), fade * uOpacity);
      }
    `,
  });
}

interface SiteView {
  site: Site;
  x: number;
  z: number;
  y: number;
  group: THREE.Group;
  ring: THREE.Mesh;
  ringMaterial: THREE.MeshBasicMaterial;
  pivot: THREE.Group;
  content: THREE.Group | null;
  contentBaseY: number;
  label: THREE.Sprite | null;
  labelY: number;
  phase: number;
}

interface Effect {
  object: THREE.Object3D;
  update: (dt: number, time: number) => boolean;
  dispose: () => void;
}

interface Callout {
  element: HTMLDivElement;
  anchor: THREE.Vector3;
  expires: number;
  offsetY: number;
  halfWidth: number;
  hunterKey: string | null;
}

interface ChatBubble {
  element: HTMLDivElement;
  anchor: THREE.Vector3;
  expires: number;
  halfWidth: number;
  followKey: string | null;
  followOffset: number;
}

class RippleEffect implements Effect {
  object: THREE.Group;
  private rings: { mesh: THREE.Mesh; delay: number }[] = [];
  private materials: THREE.MeshBasicMaterial[] = [];
  private elapsed = 0;
  private duration: number;
  private maxScale: number;

  constructor(
    geometry: THREE.BufferGeometry,
    color: THREE.ColorRepresentation,
    position: THREE.Vector3,
    { maxScale = 8, duration = 1.35, count = 2, opacity = 0.9 } = {},
  ) {
    this.object = new THREE.Group();
    this.object.position.copy(position);
    this.duration = duration;
    this.maxScale = maxScale;
    for (let i = 0; i < count; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.scale.setScalar(0.2);
      this.materials.push(material);
      this.rings.push({ mesh, delay: i * duration * 0.18 });
      this.object.add(mesh);
    }
    this.opacity = opacity;
  }

  private opacity: number;

  update(dt: number): boolean {
    this.elapsed += dt;
    let alive = false;
    for (const ring of this.rings) {
      const local = clamp((this.elapsed - ring.delay) / (this.duration - ring.delay), 0, 1);
      if (local < 1) alive = true;
      const scale = 0.2 + easeInOutCubic(local) * this.maxScale;
      ring.mesh.scale.set(scale, scale, 1);
      const material = ring.mesh.material as THREE.MeshBasicMaterial;
      material.opacity = (1 - local) * (1 - local) * this.opacity;
    }
    return alive;
  }

  dispose(): void {
    for (const material of this.materials) material.dispose();
  }
}

class PillarEffect implements Effect {
  object: THREE.Mesh;
  private material: THREE.MeshBasicMaterial;
  private elapsed = 0;
  private duration: number;
  private height: number;
  private baseY: number;
  private width: number;

  constructor(
    geometry: THREE.BufferGeometry,
    color: THREE.ColorRepresentation,
    position: THREE.Vector3,
    { height = 10, duration = 2.0, width = 1.0, opacity = 0.55 } = {},
  ) {
    this.material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.object = new THREE.Mesh(geometry, this.material);
    this.object.position.set(position.x, position.y + height / 2, position.z);
    this.object.scale.set(width, height, width);
    this.baseY = position.y;
    this.height = height;
    this.width = width;
    this.duration = duration;
    this.maxOpacity = opacity;
  }

  private maxOpacity: number;

  update(dt: number): boolean {
    this.elapsed += dt;
    const t = clamp(this.elapsed / this.duration, 0, 1);
    this.material.opacity = (1 - t) * (1 - t) * this.maxOpacity;
    this.object.scale.set(this.width * (1 - t * 0.6), this.height * (0.5 + 0.5 * t), this.width * (1 - t * 0.6));
    this.object.position.y = this.baseY + (this.height * (0.5 + 0.5 * t)) / 2;
    return t < 1;
  }

  dispose(): void {
    this.material.dispose();
  }
}

class SparkEffect implements Effect {
  object: THREE.Points;
  private material: THREE.PointsMaterial;
  private positions: Float32Array;
  private velocities: Float32Array;
  private geometry: THREE.BufferGeometry;
  private elapsed = 0;
  private duration: number;

  constructor(
    texture: THREE.Texture,
    color: THREE.ColorRepresentation,
    position: THREE.Vector3,
    { count = 26, speed = 4, duration = 1.5, size = 0.5 } = {},
  ) {
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const radial = speed * (0.25 + Math.random() * 0.85);
      positions[i * 3] = position.x + (Math.random() - 0.5) * 0.6;
      positions[i * 3 + 1] = position.y + 0.4 + Math.random() * 0.5;
      positions[i * 3 + 2] = position.z + (Math.random() - 0.5) * 0.6;
      velocities[i * 3] = Math.cos(angle) * radial;
      velocities[i * 3 + 1] = speed * (0.55 + Math.random() * 0.8);
      velocities[i * 3 + 2] = Math.sin(angle) * radial;
    }
    this.positions = positions;
    this.velocities = velocities;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.material = new THREE.PointsMaterial({
      map: texture,
      color,
      size,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.object = new THREE.Points(this.geometry, this.material);
    this.duration = duration;
  }

  update(dt: number): boolean {
    this.elapsed += dt;
    const count = this.positions.length / 3;
    for (let i = 0; i < count; i += 1) {
      this.velocities[i * 3 + 1] -= 7.5 * dt;
      this.positions[i * 3] += this.velocities[i * 3] * dt;
      this.positions[i * 3 + 1] += this.velocities[i * 3 + 1] * dt;
      this.positions[i * 3 + 2] += this.velocities[i * 3 + 2] * dt;
      if (this.positions[i * 3 + 1] < terrainHeight(this.positions[i * 3], this.positions[i * 3 + 2]) + 0.2) {
        this.positions[i * 3 + 1] = terrainHeight(this.positions[i * 3], this.positions[i * 3 + 2]) + 0.2;
        this.velocities[i * 3 + 1] *= -0.25;
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    const t = clamp(this.elapsed / this.duration, 0, 1);
    this.material.opacity = (1 - t) * 0.95;
    return t < 1;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

class EnergyOrbEffect implements Effect {
  object: THREE.Group;
  private outerMaterial: THREE.SpriteMaterial;
  private innerMaterial: THREE.SpriteMaterial;
  private from: THREE.Vector3;
  private to: THREE.Vector3;
  private control: THREE.Vector3;
  private elapsed = 0;
  private duration: number;
  private onArrive?: () => void;
  private arrived = false;

  constructor(
    texture: THREE.Texture,
    color: THREE.ColorRepresentation,
    from: THREE.Vector3,
    to: THREE.Vector3,
    {
      duration = 1.45,
      size = 0.9,
      arc = 3.2,
      onArrive,
    }: { duration?: number; size?: number; arc?: number; onArrive?: () => void } = {},
  ) {
    this.from = from.clone();
    this.to = to.clone();
    this.duration = duration;
    this.onArrive = onArrive;
    const distance = this.from.distanceTo(this.to);
    const control = this.from.clone().add(this.to).multiplyScalar(0.5);
    control.y += Math.max(1.4, distance * 0.16) + arc;
    const sideways = new THREE.Vector3(this.to.z - this.from.z, 0, this.from.x - this.to.x).normalize();
    control.addScaledVector(sideways, arc * 0.35);
    this.control = control;

    this.object = new THREE.Group();
    this.outerMaterial = new THREE.SpriteMaterial({
      map: texture,
      color: new THREE.Color(color),
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outer = new THREE.Sprite(this.outerMaterial);
    outer.scale.setScalar(size * 2.4);
    this.innerMaterial = new THREE.SpriteMaterial({
      map: texture,
      color: new THREE.Color("#ffffff"),
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const inner = new THREE.Sprite(this.innerMaterial);
    inner.scale.setScalar(size * 1.05);
    this.object.add(outer, inner);
    this.object.position.copy(this.from);
  }

  update(dt: number): boolean {
    this.elapsed += dt;
    const t = clamp(this.elapsed / this.duration, 0, 1);
    const e = easeInOutCubic(t);
    const oneMinus = 1 - e;
    this.object.position.set(
      oneMinus * oneMinus * this.from.x + 2 * oneMinus * e * this.control.x + e * e * this.to.x,
      oneMinus * oneMinus * this.from.y + 2 * oneMinus * e * this.control.y + e * e * this.to.y,
      oneMinus * oneMinus * this.from.z + 2 * oneMinus * e * this.control.z + e * e * this.to.z,
    );
    const pulse = 1 + Math.sin(t * Math.PI * 5) * 0.12;
    this.object.scale.setScalar((0.55 + Math.sin(t * Math.PI) * 0.55) * pulse);
    const fade = t < 0.82 ? 1 : clamp((1 - t) / 0.18, 0, 1);
    this.outerMaterial.opacity = 0.92 * fade;
    this.innerMaterial.opacity = 0.95 * fade;
    if (t >= 1 && !this.arrived) {
      this.arrived = true;
      this.onArrive?.();
    }
    return t < 1;
  }

  dispose(): void {
    this.outerMaterial.dispose();
    this.innerMaterial.dispose();
  }
}

class TelepathicLinkEffect implements Effect {
  object: THREE.Line;
  private geometry: THREE.BufferGeometry;
  private material: THREE.LineBasicMaterial;
  private positions: Float32Array;
  private segments = 30;
  private elapsed = 0;
  private duration: number;
  private getFrom: () => THREE.Vector3;
  private getTo: () => THREE.Vector3;
  private phase: number;

  constructor(
    color: THREE.ColorRepresentation,
    getFrom: () => THREE.Vector3,
    getTo: () => THREE.Vector3,
    { duration = 3.4 }: { duration?: number } = {},
  ) {
    this.getFrom = getFrom;
    this.getTo = getTo;
    this.duration = duration;
    this.phase = Math.random() * Math.PI * 2;
    this.positions = new Float32Array((this.segments + 1) * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.positions, 3),
    );
    this.material = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.object = new THREE.Line(this.geometry, this.material);
    this.object.frustumCulled = false;
    this.updatePoints(0);
  }

  private updatePoints(time: number): void {
    const from = this.getFrom();
    const to = this.getTo();
    const mid = from.clone().add(to).multiplyScalar(0.5);
    const lift = Math.min(5.5, from.distanceTo(to) * 0.16);
    mid.y += lift;
    const sideways = new THREE.Vector3(to.z - from.z, 0, from.x - to.x);
    if (sideways.lengthSq() > 0.001) sideways.normalize().multiplyScalar(0.6);
    const control = mid.add(sideways);
    for (let i = 0; i <= this.segments; i += 1) {
      const t = i / this.segments;
      const oneMinus = 1 - t;
      const wave = Math.sin(t * Math.PI) * Math.sin(time * 5.5 + this.phase) * 0.18;
      const x = oneMinus * oneMinus * from.x + 2 * oneMinus * t * control.x + t * t * to.x;
      const y =
        oneMinus * oneMinus * from.y +
        2 * oneMinus * t * control.y +
        t * t * to.y +
        wave;
      const z = oneMinus * oneMinus * from.z + 2 * oneMinus * t * control.z + t * t * to.z;
      this.positions[i * 3] = x;
      this.positions[i * 3 + 1] = y;
      this.positions[i * 3 + 2] = z;
    }
    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number, time: number): boolean {
    this.elapsed += dt;
    const t = clamp(this.elapsed / this.duration, 0, 1);
    this.updatePoints(time);
    const fadeIn = clamp(t / 0.12, 0, 1);
    const fadeOut = clamp((1 - t) / 0.22, 0, 1);
    const shimmer = 0.72 + 0.2 * Math.sin(time * 7.2 + this.phase);
    this.material.opacity = fadeIn * fadeOut * shimmer;
    return t < 1;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface HunterEntityInit {
  scene: THREE.Scene;
  overlay: HTMLElement;
  data: Hunter;
  index: number;
  glowTexture: THREE.Texture;
  ringGeometry: THREE.BufferGeometry;
}

class HunterEntity {
  readonly key: string;
  readonly index: number;
  readonly group: THREE.Group;
  readonly labelElement: HTMLDivElement;
  readonly thoughtElement: HTMLDivElement;
  readonly identityColor: THREE.Color;
  phaseColor: THREE.Color;
  phase: Phase = "idle";
  data: Hunter;

  private scene: THREE.Scene;
  private craft: THREE.Group;
  private core: THREE.Mesh;
  private coreMaterial: THREE.MeshStandardMaterial;
  private wireMaterial: THREE.MeshBasicMaterial;
  private glowSprite: THREE.Sprite;
  private rings: THREE.Mesh[] = [];
  private ringMaterials: THREE.MeshBasicMaterial[] = [];
  private wings: THREE.Mesh[] = [];
  private wingBaseRotations: number[] = [];
  private beam: THREE.Mesh;
  private beamMaterial: THREE.ShaderMaterial;
  private reticle: THREE.Mesh;
  private reticleMaterial: THREE.MeshBasicMaterial;
  private reviewBeam: THREE.Line;
  private reviewBeamMaterial: THREE.LineBasicMaterial;
  private reviewBeamPositions: Float32Array;
  private trail: THREE.Points;
  private trailMaterial: THREE.ShaderMaterial;
  private trailPositions: Float32Array;
  private trailTimer = 0;
  private drones: THREE.Mesh[] = [];
  private droneMaterials: THREE.MeshBasicMaterial[] = [];
  private droneGlow: THREE.Sprite[] = [];
  private droneGlowMaterial: THREE.SpriteMaterial;

  private position = new THREE.Vector3();
  private previousPosition = new THREE.Vector3();
  private hasPosition = false;
  private targetX = 0;
  private targetZ = 0;
  private isHub = false;
  private focusKey = "";
  private travel: {
    from: THREE.Vector3;
    baseX: number;
    baseZ: number;
    hub: boolean;
    elapsed: number;
    duration: number;
    arc: number;
  } | null = null;
  private yaw = 0;
  private seed: number;
  private bob = 0;
  private speed = 0;
  private hasTarget = false;

  private labelDot: HTMLSpanElement;
  private labelName: HTMLSpanElement;
  private labelPhase: HTMLSpanElement;
  private labelTarget: HTMLSpanElement;
  private thoughtKey = "";
  private thoughtFreshTimer = 0;

  constructor(init: HunterEntityInit) {
    this.scene = init.scene;
    this.index = init.index;
    this.data = init.data;
    this.key = init.data.key;
    this.seed = (hashString(init.data.key) % 1000) / 100;
    this.identityColor = new THREE.Color(init.data.color);
    this.phaseColor = new THREE.Color(PHASE_COLOR.idle);

    this.group = new THREE.Group();
    this.group.visible = false;
    init.scene.add(this.group);

    this.craft = new THREE.Group();
    this.craft.scale.setScalar(1.42);
    this.group.add(this.craft);

    this.coreMaterial = new THREE.MeshStandardMaterial({
      color: "#101a2c",
      emissive: this.identityColor.clone(),
      emissiveIntensity: 1.25,
      metalness: 0.55,
      roughness: 0.28,
      flatShading: true,
    });
    this.core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.58, 1), this.coreMaterial);
    this.craft.add(this.core);

    this.wireMaterial = new THREE.MeshBasicMaterial({
      color: this.identityColor.clone().lerp(new THREE.Color("#ffffff"), 0.35),
      wireframe: true,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wire = new THREE.Mesh(new THREE.IcosahedronGeometry(0.86, 1), this.wireMaterial);
    this.craft.add(wire);

    const glowMaterial = new THREE.SpriteMaterial({
      map: init.glowTexture,
      color: this.identityColor.clone(),
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.glowSprite = new THREE.Sprite(glowMaterial);
    this.glowSprite.scale.set(2.55, 2.55, 1);
    this.craft.add(this.glowSprite);

    const ringSpecs = [
      { radius: 0.98, tube: 0.034 },
      { radius: 1.24, tube: 0.024 },
      { radius: 1.5, tube: 0.018 },
    ];
    for (const spec of ringSpecs) {
      const material = new THREE.MeshBasicMaterial({
        color: this.phaseColor.clone(),
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(new THREE.TorusGeometry(spec.radius, spec.tube, 8, 72), material);
      mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      this.rings.push(mesh);
      this.ringMaterials.push(material);
      this.craft.add(mesh);
    }

    const wingGeometry = new THREE.ConeGeometry(0.12, 0.95, 4);
    const wingMaterial = new THREE.MeshStandardMaterial({
      color: "#101a2c",
      emissive: this.identityColor.clone(),
      emissiveIntensity: 1.35,
      metalness: 0.4,
      roughness: 0.3,
      flatShading: true,
    });
    for (let i = 0; i < 4; i += 1) {
      const wing = new THREE.Mesh(wingGeometry, wingMaterial);
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      wing.position.set(Math.cos(angle) * 0.62, -0.18, Math.sin(angle) * 0.62);
      wing.rotation.z = -Math.cos(angle) * 1.05;
      wing.rotation.x = Math.sin(angle) * 1.05;
      wing.scale.set(1, 1, 0.55);
      this.wings.push(wing);
      this.wingBaseRotations.push(wing.rotation.z);
      this.craft.add(wing);
    }

    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.16, 0.7, 5),
      new THREE.MeshStandardMaterial({
        color: "#ffffff",
        emissive: new THREE.Color("#dff6ff"),
        emissiveIntensity: 2.4,
        roughness: 0.2,
      }),
    );
    nose.rotation.x = Math.PI / 2;
    nose.position.z = 1.02;
    this.craft.add(nose);

    this.beamMaterial = makeBeamMaterial(this.phaseColor, 1.7);
    this.beam = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 32, 1, true), this.beamMaterial);
    this.group.add(this.beam);

    this.reticleMaterial = new THREE.MeshBasicMaterial({
      color: this.phaseColor.clone(),
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.reticle = new THREE.Mesh(init.ringGeometry, this.reticleMaterial);
    this.reticle.rotation.x = -Math.PI / 2;
    this.reticle.visible = false;
    this.scene.add(this.reticle);

    this.reviewBeamPositions = new Float32Array(6);
    const reviewGeometry = new THREE.BufferGeometry();
    reviewGeometry.setAttribute("position", new THREE.BufferAttribute(this.reviewBeamPositions, 3));
    this.reviewBeamMaterial = new THREE.LineBasicMaterial({
      color: new THREE.Color(PHASE_COLOR.review),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.reviewBeam = new THREE.Line(reviewGeometry, this.reviewBeamMaterial);
    this.reviewBeam.visible = false;
    this.reviewBeam.frustumCulled = false;
    this.scene.add(this.reviewBeam);

    // A trail of glowing motes that streams behind the hunter.
    this.trailPositions = new Float32Array(TRAIL_COUNT * 3);
    const trailAlpha = new Float32Array(TRAIL_COUNT);
    const trailSize = new Float32Array(TRAIL_COUNT);
    for (let i = 0; i < TRAIL_COUNT; i += 1) {
      const t = i / (TRAIL_COUNT - 1);
      trailAlpha[i] = Math.pow(1 - t, 1.65);
      trailSize[i] = 2.4 + (1 - t) * 4.2;
    }
    const trailGeometry = new THREE.BufferGeometry();
    trailGeometry.setAttribute("position", new THREE.BufferAttribute(this.trailPositions, 3));
    trailGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(trailAlpha, 1));
    trailGeometry.setAttribute("aSize", new THREE.BufferAttribute(trailSize, 1));
    this.trailMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: this.identityColor.clone().lerp(new THREE.Color("#ffffff"), 0.25) },
        uEnergy: { value: 1.0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aAlpha;
        attribute float aSize;
        uniform float uEnergy;
        varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aSize * uEnergy * (52.0 / max(1.0, -mv.z));
          vAlpha = aAlpha;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(uColor, a * a * vAlpha);
        }
      `,
    });
    this.trail = new THREE.Points(trailGeometry, this.trailMaterial);
    this.trail.frustumCulled = false;
    this.scene.add(this.trail);

    // Orbiting subagent drones.
    this.droneGlowMaterial = new THREE.SpriteMaterial({
      map: init.glowTexture,
      color: new THREE.Color(PHASE_COLOR.review),
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const droneGeometry = new THREE.OctahedronGeometry(0.18, 0);
    for (let i = 0; i < 4; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(PHASE_COLOR.review),
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const drone = new THREE.Mesh(droneGeometry, material);
      drone.visible = false;
      this.group.add(drone);
      this.drones.push(drone);
      this.droneMaterials.push(material);
      const glow = new THREE.Sprite(this.droneGlowMaterial.clone());
      glow.scale.set(0.9, 0.9, 1);
      glow.visible = false;
      drone.add(glow);
      this.droneGlow.push(glow);
    }

    // DOM nameplate.
    this.labelElement = document.createElement("div");
    this.labelElement.className = "hunter-tag";
    const inner = document.createElement("div");
    inner.className = "hunter-tag-inner";
    this.labelDot = document.createElement("span");
    this.labelDot.className = "hunter-tag-dot";
    this.labelDot.style.background = init.data.color;
    this.labelDot.style.boxShadow = `0 0 8px ${init.data.color}`;
    this.labelName = document.createElement("span");
    this.labelName.className = "hunter-tag-name";
    this.labelName.textContent = init.data.short;
    this.labelPhase = document.createElement("span");
    this.labelPhase.className = "hunter-tag-phase";
    inner.append(this.labelDot, this.labelName, this.labelPhase);
    this.labelTarget = document.createElement("span");
    this.labelTarget.className = "hunter-tag-target";
    this.labelElement.append(inner, this.labelTarget);
    init.overlay.append(this.labelElement);

    // Floating thought bubble above the hunter's head.
    this.thoughtElement = document.createElement("div");
    this.thoughtElement.className = "hunter-thought";
    this.thoughtElement.style.setProperty("--hunter-color", init.data.color);
    this.thoughtElement.style.opacity = "0";
    init.overlay.append(this.thoughtElement);
  }

  private hoverPoint(baseX: number, baseZ: number, time: number, out: THREE.Vector3): THREE.Vector3 {
    const gy = terrainHeight(baseX, baseZ);
    const hx = baseX + Math.cos(time * 0.5 + this.seed) * 0.32;
    const hz = baseZ + Math.sin(time * 0.44 + this.seed * 1.3) * 0.32;
    out.set(hx, gy + 3.25 + Math.sin(time * 1.65 + this.seed) * 0.18, hz);
    return out;
  }

  private hubPoint(time: number, out: THREE.Vector3): THREE.Vector3 {
    const angle = time * 0.22 + (this.index * Math.PI) / 2 + 0.4;
    const radius = 6.0;
    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;
    out.set(x, terrainHeight(x, z) + 4.7 + Math.sin(time * 1.4 + this.index) * 0.28, z);
    return out;
  }

  setSnapshot(
    hunter: Hunter,
    point: { x: number; z: number } | null,
    isHub: boolean,
    focusKey: string,
    { initial = false, time = 0 }: { initial?: boolean; time?: number } = {},
  ): void {
    this.data = hunter;
    const phase = normalizePhase(hunter.phase);
    this.phase = phase;
    this.labelName.textContent = hunter.short;
    this.labelPhase.textContent = PHASE_LABEL[phase];
    this.labelPhase.style.color = PHASE_COLOR[phase];
    this.labelTarget.textContent = hunter.focus ? hunter.focus.label : "Open terrain";
    this.labelElement.style.setProperty("--phase-color", PHASE_COLOR[phase]);
    this.thoughtElement.style.setProperty("--hunter-color", hunter.color);

    const thought = hunter.thought;
    const nextThoughtKey = thought?.text ? `${thought.ts || ""}:${thought.text}` : "";
    if (nextThoughtKey !== this.thoughtKey) {
      const hadThought = Boolean(this.thoughtKey);
      this.thoughtKey = nextThoughtKey;
      this.thoughtElement.textContent = thought?.text || "";
      this.thoughtElement.title = thought?.text || "";
      if (thought?.text && hadThought) {
        this.thoughtElement.classList.remove("fresh");
        // Restart the subtle update flash.
        void this.thoughtElement.offsetWidth;
        this.thoughtElement.classList.add("fresh");
        window.clearTimeout(this.thoughtFreshTimer);
        this.thoughtFreshTimer = window.setTimeout(() => {
          this.thoughtElement.classList.remove("fresh");
        }, 1400);
      }
    }

    const changedTarget = focusKey !== this.focusKey || isHub !== this.isHub;
    this.focusKey = focusKey;
    this.isHub = isHub;

    if (point) {
      this.hasTarget = true;
      const nextX = point.x;
      const nextZ = point.z;
      const targetMoved = Math.hypot(nextX - this.targetX, nextZ - this.targetZ) > 0.4;
      this.targetX = nextX;
      this.targetZ = nextZ;

      if (!this.hasPosition) {
        const dest = new THREE.Vector3();
        if (isHub) this.hubPoint(time, dest);
        else this.hoverPoint(nextX, nextZ, time, dest);
        // Descend dramatically from above on first load.
        this.position.copy(dest).add(new THREE.Vector3(0, 15 + (this.index % 2) * 3, 0));
        this.previousPosition.copy(this.position);
        this.hasPosition = true;
        this.group.visible = true;
        this.travel = {
          from: this.position.clone(),
          baseX: nextX,
          baseZ: nextZ,
          hub: isHub,
          elapsed: 0,
          duration: 2.2 + this.index * 0.15,
          arc: 0,
        };
        this.startTrail();
      } else if (initial || changedTarget || targetMoved) {
        if (isHub) {
          const dest = this.hubPoint(time, new THREE.Vector3());
          const dist = this.position.distanceTo(dest);
          if (dist > 1.2) this.beginTravel(nextX, nextZ, true, dist);
        } else {
          const dest = this.hoverPoint(nextX, nextZ, time, new THREE.Vector3());
          const dist = this.position.distanceTo(dest);
          if (dist > 0.9) this.beginTravel(nextX, nextZ, false, dist);
        }
      }
    } else if (!this.hasTarget) {
      // Give a brand-new hunter a home in its sector until the first target arrives.
      this.hasTarget = true;
      this.targetX = sectorHome(this.index).x;
      this.targetZ = sectorHome(this.index).z;
      if (!this.hasPosition) {
        const dest = this.hoverPoint(this.targetX, this.targetZ, time, new THREE.Vector3());
        this.position.copy(dest).add(new THREE.Vector3(0, 14, 0));
        this.previousPosition.copy(this.position);
        this.hasPosition = true;
        this.group.visible = true;
        this.beginTravel(this.targetX, this.targetZ, false, 14);
        this.startTrail();
      }
    }
  }

  private startTrail(): void {
    for (let i = 0; i < TRAIL_COUNT; i += 1) {
      this.trailPositions[i * 3] = this.position.x;
      this.trailPositions[i * 3 + 1] = this.position.y;
      this.trailPositions[i * 3 + 2] = this.position.z;
    }
  }

  private beginTravel(baseX: number, baseZ: number, hub: boolean, dist: number): void {
    this.travel = {
      from: this.position.clone(),
      baseX,
      baseZ,
      hub,
      elapsed: 0,
      duration: clamp(dist / 8.5, 1.25, 4.4),
      arc: clamp(dist * 0.13, 0.9, 6.5),
    };
  }

  update(
    dt: number,
    time: number,
    councilCrystal: THREE.Vector3,
    onDrone?: (index: number) => void,
  ): void {
    if (!this.hasPosition) {
      this.labelElement.style.opacity = "0";
      return;
    }
    void onDrone;
    const hover = new THREE.Vector3();
    let targetVec: THREE.Vector3;
    if (this.isHub) {
      targetVec = this.hubPoint(time, hover);
    } else {
      targetVec = this.hoverPoint(this.targetX, this.targetZ, time, hover);
    }

    const previous = this.position.clone();
    let arrivedNow = false;
    if (this.travel) {
      this.travel.elapsed += dt;
      const t = clamp(this.travel.elapsed / this.travel.duration, 0, 1);
      const e = easeInOutCubic(t);
      const end = new THREE.Vector3();
      if (this.travel.hub) this.hubPoint(time, end);
      else this.hoverPoint(this.travel.baseX, this.travel.baseZ, time, end);
      const control = new THREE.Vector3()
        .addVectors(this.travel.from, end)
        .multiplyScalar(0.5);
      control.y += this.travel.arc;
      const oneMinus = 1 - e;
      this.position.set(
        oneMinus * oneMinus * this.travel.from.x + 2 * oneMinus * e * control.x + e * e * end.x,
        oneMinus * oneMinus * this.travel.from.y + 2 * oneMinus * e * control.y + e * e * end.y,
        oneMinus * oneMinus * this.travel.from.z + 2 * oneMinus * e * control.z + e * e * end.z,
      );
      if (t >= 1) {
        this.travel = null;
        arrivedNow = true;
      }
    } else {
      const k = 1 - Math.exp(-dt * 4.2);
      this.position.lerp(targetVec, k);
    }
    this.speed = dt > 0 ? this.position.distanceTo(previous) / dt : 0;
    this.group.position.copy(this.position);

    const phase = this.phase;
    const phaseColor = new THREE.Color(PHASE_COLOR[phase]);
    this.phaseColor.lerp(phaseColor, 1 - Math.exp(-dt * 5));
    this.coreMaterial.emissiveIntensity = 1.0 + (phase === "hunting" ? 0.48 : 0) + Math.sin(time * 3 + this.seed) * 0.09;
    (this.glowSprite.material as THREE.SpriteMaterial).opacity =
      phase === "idle" ? 0.2 : 0.3 + 0.08 * Math.sin(time * 2.4 + this.seed);
    for (const material of this.ringMaterials) material.color.copy(this.phaseColor);
    (this.beamMaterial.uniforms.uColor.value as THREE.Color).copy(this.phaseColor);
    this.reticleMaterial.color.copy(this.phaseColor);

    // Orient craft along movement.
    const velocity = dt > 0 ? this.position.clone().sub(previous).multiplyScalar(1 / dt) : new THREE.Vector3();
    const planarSpeed = Math.hypot(velocity.x, velocity.z);
    if (planarSpeed > 0.35) {
      const targetYaw = Math.atan2(velocity.x, velocity.z);
      this.yaw += shortestAngle(this.yaw, targetYaw) * (1 - Math.exp(-dt * 4.5));
    } else {
      this.yaw += dt * (phase === "review" ? 0.55 : 0.22);
    }
    this.craft.rotation.y = this.yaw;
    const targetPitch = clamp(planarSpeed * 0.035, 0, 0.38);
    this.craft.rotation.x += (targetPitch - this.craft.rotation.x) * (1 - Math.exp(-dt * 3));
    this.bob += dt;
    this.craft.position.y = Math.sin(time * 1.7 + this.seed) * 0.15;
    this.craft.position.x = Math.sin(time * 1.1 + this.seed * 2) * 0.08;

    // Spin rings and pulse the core.
    const ringSpeed =
      (phase === "hunting" ? 2.3 : phase === "scouting" ? 1.45 : phase === "review" ? 1.05 : phase === "deadend" ? 0.35 : 0.5) *
      (1 + Math.min(0.7, this.data.momentum * 0.04));
    this.rings[0].rotation.x += dt * ringSpeed;
    this.rings[0].rotation.y += dt * ringSpeed * 0.6;
    this.rings[1].rotation.y -= dt * ringSpeed * 0.8;
    this.rings[1].rotation.z += dt * ringSpeed * 0.45;
    this.rings[2].rotation.x -= dt * ringSpeed * 0.5;
    this.rings[2].rotation.z += dt * ringSpeed * 0.7;
    for (let i = 0; i < this.wings.length; i += 1) {
      this.wings[i].rotation.z = this.wingBaseRotations[i] + Math.sin(time * 3.2 + this.seed + i) * 0.1;
    }
    const coreScale = 1 + Math.sin(time * 2.6 + this.seed) * 0.045;
    this.core.scale.setScalar(coreScale);

    // Scanning beam down to the terrain.
    const ground = terrainHeight(this.position.x, this.position.z);
    const beamHeight = Math.max(0.6, this.position.y - ground - 0.25);
    let beamRadius = 0.82;
    let beamOpacity = 0.1;
    if (phase === "scouting") {
      beamRadius = 0.95 + Math.sin(time * 2.6 + this.seed) * 0.1;
      beamOpacity = 0.15;
    } else if (phase === "hunting") {
      beamRadius = 0.58 + Math.sin(time * 4.2 + this.seed) * 0.05;
      beamOpacity = 0.28;
    } else if (phase === "review") {
      beamRadius = 0.6;
      beamOpacity = 0.13;
    } else if (phase === "deadend") {
      beamRadius = 1.15;
      beamOpacity = 0.075;
    }
    this.beam.scale.set(beamRadius, beamHeight, beamRadius);
    this.beam.position.set(0, -beamHeight / 2, 0);
    const beamUniformOpacity = this.beamMaterial.uniforms.uOpacity;
    beamUniformOpacity.value += (beamOpacity - beamUniformOpacity.value) * (1 - Math.exp(-dt * 4));

    // Reticle sits on the terrain under the current lead.
    if (this.hasTarget) {
      let rx = this.targetX;
      let rz = this.targetZ;
      let ry = terrainHeight(rx, rz) + 0.1;
      if (this.isHub) {
        rx = 0;
        rz = 0;
        ry = terrainHeight(0, 0) + 0.12;
      }
      this.reticle.visible = true;
      this.reticle.position.set(rx, ry, rz);
      this.reticle.rotation.z += dt * 0.7;
      const pulse = 1 + Math.sin(time * 3 + this.seed) * 0.08;
      this.reticle.scale.setScalar((phase === "hunting" ? 1.25 : 1.1) * pulse);
      this.reticleMaterial.opacity = phase === "idle" ? 0.25 : 0.48 + Math.sin(time * 2.7 + this.seed) * 0.12;
    } else {
      this.reticle.visible = false;
    }

    // Review link to the Council Spire.
    if (phase === "review") {
      this.reviewBeam.visible = true;
      this.reviewBeamPositions[0] = this.position.x;
      this.reviewBeamPositions[1] = this.position.y;
      this.reviewBeamPositions[2] = this.position.z;
      this.reviewBeamPositions[3] = councilCrystal.x;
      this.reviewBeamPositions[4] = councilCrystal.y;
      this.reviewBeamPositions[5] = councilCrystal.z;
      (this.reviewBeam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.reviewBeamMaterial.opacity = 0.24 + Math.sin(time * 3.4 + this.seed) * 0.09;
    } else {
      this.reviewBeam.visible = false;
    }

    // Trail emission.
    this.trailTimer += dt;
    const step = 0.036;
    if (this.trailTimer >= step) {
      const steps = Math.min(3, Math.floor(this.trailTimer / step));
      this.trailTimer %= step;
      for (let s = 0; s < steps; s += 1) {
        for (let i = TRAIL_COUNT - 1; i > 0; i -= 1) {
          this.trailPositions[i * 3] = this.trailPositions[(i - 1) * 3];
          this.trailPositions[i * 3 + 1] = this.trailPositions[(i - 1) * 3 + 1];
          this.trailPositions[i * 3 + 2] = this.trailPositions[(i - 1) * 3 + 2];
        }
        this.trailPositions[0] = this.position.x + (Math.random() - 0.5) * 0.18;
        this.trailPositions[1] = this.position.y - 0.15 + (Math.random() - 0.5) * 0.18;
        this.trailPositions[2] = this.position.z + (Math.random() - 0.5) * 0.18;
      }
      (this.trail.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
    this.trailMaterial.uniforms.uEnergy.value = 1 + Math.min(1.4, this.speed * 0.08) + (this.travel ? 0.25 : 0);

    // Subagent drones orbit the craft in local space.
    const subagents = this.data.activeSubagents.slice(0, this.drones.length);
    for (let i = 0; i < this.drones.length; i += 1) {
      const drone = this.drones[i];
      const info = subagents[i];
      if (!info) {
        drone.visible = false;
        this.droneGlow[i].visible = false;
        continue;
      }
      drone.visible = true;
      this.droneGlow[i].visible = true;
      const droneColor = info.kind === "review" ? PHASE_COLOR.review : PHASE_COLOR.hunting;
      this.droneMaterials[i].color.set(droneColor);
      (this.droneGlow[i].material as THREE.SpriteMaterial).color.set(droneColor);
      const dir = i % 2 === 0 ? 1 : -1;
      const angle = time * (0.85 + i * 0.2) * dir + i * 1.7 + this.seed;
      const radius = 1.9 + i * 0.28;
      drone.position.set(
        Math.cos(angle) * radius,
        0.25 + Math.sin(time * 2.2 + i * 1.3) * 0.45,
        Math.sin(angle) * radius,
      );
      drone.rotation.y += dt * 2.5;
      drone.rotation.x += dt * 1.2;
    }

    if (arrivedNow && this.travel === null) {
      // Small landing shimmer is triggered elsewhere; reset for next trip.
    }
  }

  dispose(overlay: HTMLElement): void {
    this.labelElement.remove();
    this.thoughtElement.remove();
    window.clearTimeout(this.thoughtFreshTimer);
    this.scene.remove(this.group, this.reticle, this.reviewBeam, this.trail);
    this.trail.geometry.dispose();
    this.trailMaterial.dispose();
    this.reviewBeam.geometry.dispose();
    this.reviewBeamMaterial.dispose();
    this.beam.geometry.dispose();
    this.beamMaterial.dispose();
    this.reticle.geometry.dispose();
    this.reticleMaterial.dispose();
    this.core.geometry.dispose();
    this.coreMaterial.dispose();
    this.wireMaterial.dispose();
    void overlay;
  }
}

interface DirectorShot {
  type: "wide" | "hunter" | "event" | "overview";
  hunterKey?: string;
  point?: THREE.Vector3;
  start: number;
  duration: number;
  yaw0: number;
  radius: number;
  height: number;
  speed: number;
  direction: number;
  tight: boolean;
  kind?: string;
}

export class HuntWorld {
  readonly mode: WorldMode = "auto";
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private time = 0;
  private raf = 0;
  private lite: boolean;
  private callbacks: WorldCallbacks;
  private overlay: HTMLElement;
  private glowTexture: THREE.CanvasTexture;
  private ringGeometry: THREE.RingGeometry;
  private siteRingGeometry: THREE.RingGeometry;
  private hitGeometry: THREE.SphereGeometry;
  private hitMaterial: THREE.MeshBasicMaterial;
  private pillarGeometry: THREE.CylinderGeometry;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDown = { x: 0, y: 0 };
  private canvas: HTMLCanvasElement;

  private terrainMaterial!: THREE.ShaderMaterial;
  private waterMaterial!: THREE.ShaderMaterial;
  private dustMaterial!: THREE.ShaderMaterial;
  private smokeMaterial: THREE.ShaderMaterial | null = null;
  private councilGroup!: THREE.Group;
  private councilCrystalPosition = new THREE.Vector3(0, 7.6, 0);
  private councilCrystal!: THREE.Group;
  private councilRings: THREE.Mesh[] = [];
  private councilRingMaterials: THREE.MeshBasicMaterial[] = [];
  private councilCoreMaterial!: THREE.MeshStandardMaterial;
  private councilBeamMaterial!: THREE.ShaderMaterial;
  private councilLight!: THREE.PointLight;
  private councilLabel!: HTMLDivElement;
  private councilBadge!: HTMLSpanElement;
  private coordinatorNameEl!: HTMLSpanElement;
  private coordinatorActionEl!: HTMLDivElement;
  private coordinatorPhaseEl!: HTMLSpanElement;
  private councilOrbs: CouncilOrb[] = [];
  private councilOrbsGroup!: THREE.Group;
  private councilPulse = 0;
  private councilActive = false;
  private councilState: CouncilState | null = null;
  private coordinatorData: Hunter | null = null;
  private coordinatorActivity = 0;
  private orbEmitTimer = 0;
  private orbEmitFlash = 0;
  private zoneRoot: THREE.Group | null = null;
  private zoneViews: ZoneView[] = [];
  private zoneSignature = "";
  private panelOpen = true;
  private planet!: THREE.Mesh;

  private ownersRoot = new THREE.Group();
  private sitesRoot: THREE.Group | null = null;
  private effectsRoot = new THREE.Group();
  private effects: Effect[] = [];
  private ownedDisposables: { dispose: () => void }[] = [];
  private siteViews = new Map<number, SiteView>();
  private siteHits: THREE.Mesh[] = [];
  private sitePulse = new Map<number, { until: number; strength: number }>();
  private bugAssets: Record<"active" | "claimable", BugAssets>;
  private spireMaterial: THREE.MeshStandardMaterial;
  private spireGeometry: THREE.ConeGeometry;
  private haloGeometry: THREE.TorusGeometry;
  private haloMaterial: THREE.MeshBasicMaterial;
  private matBase: THREE.MeshStandardMaterial;
  private geoBase: THREE.CylinderGeometry;
  private matDeadX: THREE.MeshStandardMaterial;
  private matArchiveGold: THREE.MeshStandardMaterial;
  private matArchiveWhite: THREE.MeshStandardMaterial;
  private matArchiveActive: THREE.MeshStandardMaterial;
  private geoArchiveGold: THREE.OctahedronGeometry;
  private geoArchiveWhite: THREE.ConeGeometry;
  private geoArchiveActive: THREE.OctahedronGeometry;

  private hunters = new Map<string, HunterEntity>();
  private staticHunters: Hunter[] = [];
  private hunterIndex = new Map<string, number>();
  private siteById = new Map<number, Site>();
  private sites: Site[] = [];
  private snapshot: HuntSnapshot | null = null;
  private instanceId = "";
  private lastSeq = 0;
  private siteSignature = "";
  private hunterSignature = "";

  private callouts: Callout[] = [];
  private chatBubbles: ChatBubble[] = [];
  private _v1 = new THREE.Vector3();
  private _v2 = new THREE.Vector3();
  private nextSwitchAt = 0;
  private currentShot: DirectorShot | null = null;
  private autoCycle = 0;
  private focusHunterKey: string | null = null;
  private lastDirectorEventAt = -100;
  private lastWideAt = -100;
  private directorOverride: DirectorShot | null = null;
  private overviewStart = 0;
  private disposed = false;

  // Free-fly camera state.
  private flyYaw = 0;
  private flyPitch = 0;
  private flySpeed = 16;
  private flyLooking = false;
  private flyPanning = false;
  private flyLast = { x: 0, y: 0 };
  private flyPointers = new Map<number, { x: number; y: number; type: string }>();
  private flyPinchDist = 0;
  private flyPinchAngle = 0;
  private flyPinchMid = { x: 0, y: 0 };
  private keys = new Set<string>();
  private _flyForward = new THREE.Vector3();
  private _flyRight = new THREE.Vector3();
  private _flyCamUp = new THREE.Vector3();
  private _flyMove = new THREE.Vector3();
  private _flyUp = new THREE.Vector3(0, 1, 0);
  private _zoneVec = new THREE.Vector3();
  private _orbVec = new THREE.Vector3();

  constructor(
    canvas: HTMLCanvasElement,
    overlay: HTMLElement,
    callbacks: WorldCallbacks,
    { lite = false }: { lite?: boolean } = {},
  ) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.callbacks = callbacks;
    this.lite = lite;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !lite,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(lite ? 1 : Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.setClearColor(BG_COLOR, 1);

    this.scene = new THREE.Scene();
    this.scene.background = BG_COLOR.clone();
    this.scene.fog = new THREE.FogExp2(BG_COLOR.getHex(), 0.0052);

    this.camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 700);
    this.camera.position.set(0, 37, 52);
    this.scene.add(this.camera);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 1.8, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 88;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.minPolarAngle = 0.15;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.8;
    this.controls.addEventListener("start", () => {
      if (this.mode !== "free" && this.mode !== "fly") {
        this.directorOverride = null;
        this.setModeState("free", "Free orbit");
      }
    });

    this.glowTexture = makeGlowTexture();
    this.ringGeometry = new THREE.RingGeometry(0.86, 1.0, 64);
    this.siteRingGeometry = new THREE.RingGeometry(1.06, 1.22, 56);
    this.hitGeometry = new THREE.SphereGeometry(1, 8, 6);
    this.hitMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });
    this.pillarGeometry = new THREE.CylinderGeometry(0.24, 0.36, 1, 14, 1, true);

    // Reusable site assets.
    this.matBase = new THREE.MeshStandardMaterial({
      color: "#0a1322",
      emissive: new THREE.Color("#0c2142"),
      emissiveIntensity: 0.45,
      metalness: 0.55,
      roughness: 0.35,
      flatShading: true,
    });
    this.geoBase = new THREE.CylinderGeometry(0.84, 1.0, 0.14, 6);
    this.bugAssets = {
      active: makeBugAssets("active", this.glowTexture),
      claimable: makeBugAssets("claimable", this.glowTexture),
    };
    this.spireGeometry = new THREE.ConeGeometry(0.5, 2.35, 4);
    this.spireGeometry.rotateY(Math.PI / 4);
    this.spireMaterial = new THREE.MeshStandardMaterial({
      color: "#3a3322",
      emissive: new THREE.Color("#ffe4a6"),
      emissiveIntensity: 1.15,
      metalness: 0.5,
      roughness: 0.28,
      flatShading: true,
    });
    this.haloGeometry = new THREE.TorusGeometry(0.85, 0.035, 8, 48);
    this.haloMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#fff0c2"),
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.matDeadX = new THREE.MeshStandardMaterial({
      color: "#3d0d17",
      emissive: new THREE.Color("#ff2f4f"),
      emissiveIntensity: 1.15,
      metalness: 0.2,
      roughness: 0.4,
    });
    this.matArchiveGold = new THREE.MeshStandardMaterial({
      color: "#8a6420",
      emissive: new THREE.Color("#ffb937"),
      emissiveIntensity: 0.8,
      metalness: 0.55,
      roughness: 0.25,
      flatShading: true,
    });
    this.matArchiveWhite = new THREE.MeshStandardMaterial({
      color: "#e6d8b0",
      emissive: new THREE.Color("#fff0c2"),
      emissiveIntensity: 0.75,
      metalness: 0.4,
      roughness: 0.3,
      flatShading: true,
    });
    this.matArchiveActive = new THREE.MeshStandardMaterial({
      color: "#3a1414",
      emissive: new THREE.Color("#ff9d4d"),
      emissiveIntensity: 0.9,
      metalness: 0.3,
      roughness: 0.35,
    });
    this.geoArchiveGold = new THREE.OctahedronGeometry(0.55, 0);
    this.geoArchiveWhite = new THREE.ConeGeometry(0.34, 1.8, 4);
    this.geoArchiveActive = new THREE.OctahedronGeometry(0.36, 0);

    this.scene.add(this.ownersRoot);
    this.buildSky();
    this.buildLights();
    this.buildTerrain();
    this.buildWater();
    this.buildStars();
    this.buildDust();
    this.buildCouncil();
    this.scene.add(this.effectsRoot);

    this.composer = new EffectComposer(this.renderer);
    this.composer.setPixelRatio(lite ? 1 : Math.min(window.devicePixelRatio || 1, 1.75));
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      lite ? 0 : 0.56,
      0.58,
      0.62,
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
    const vignetteShader = {
      uniforms: {
        tDiffuse: { value: null },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          vec2 d = vUv - 0.5;
          float dist = length(d);
          vec2 shift = d * (0.0011 + dist * 0.0022);
          vec4 base = texture2D(tDiffuse, vUv);
          float r = texture2D(tDiffuse, vUv + shift).r;
          float b = texture2D(tDiffuse, vUv - shift).b;
          vec3 col = vec3(mix(base.r, r, 0.55), base.g, mix(base.b, b, 0.55));
          float vig = smoothstep(0.92, 0.28, dist);
          col *= mix(0.42, 1.0, vig);
          col = mix(col, col * vec3(0.72, 0.82, 1.0), (1.0 - vig) * 0.55);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    };
    this.composer.addPass(new ShaderPass(vignetteShader));

    this.bindEvents();
    this.updateSize();
    this.enterAuto(true);
    this.last = performance.now();
    this.loop();
  }

  private last = 0;

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight(0x7c9bff, 0x05070d, 1.15);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xd5e4ff, 1.55);
    key.position.set(26, 46, 18);
    this.scene.add(key);
    const warm = new THREE.DirectionalLight(0xff9f72, 0.38);
    warm.position.set(-24, 14, -28);
    this.scene.add(warm);
  }

  private buildSky(): void {
    const sky = new THREE.Group();
    this.camera.add(sky);

    const planet = new THREE.Mesh(
      new THREE.SphereGeometry(23, 48, 48),
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: `
          varying vec3 vPos;
          varying vec3 vNormalW;
          void main() {
            vPos = position;
            vNormalW = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          varying vec3 vPos;
          varying vec3 vNormalW;
          void main() {
            vec3 n = normalize(vNormalW);
            float ndv = max(dot(n, vec3(0.0, 0.0, 1.0)), 0.0);
            float fresnel = pow(1.0 - ndv, 2.6);
            float bands = sin(vPos.y * 0.42 + sin(vPos.x * 0.13) * 2.2 + uTime * 0.015) * 0.5 + 0.5;
            float swirl = sin(vPos.x * 0.21 - vPos.z * 0.17 + vPos.y * 0.09) * 0.5 + 0.5;
            vec3 deep = vec3(0.018, 0.032, 0.078);
            vec3 mid = vec3(0.075, 0.105, 0.24);
            vec3 glow = vec3(0.92, 0.45, 0.33);
            vec3 cool = vec3(0.25, 0.5, 0.95);
            vec3 base = mix(deep, mid, bands * 0.6 + swirl * 0.4);
            base += mix(cool, glow, bands * 0.65) * fresnel * 0.95;
            gl_FragColor = vec4(base, 1.0);
          }
        `,
      }),
    );
    planet.position.set(-54, 25, -155);
    planet.rotation.z = 0.35;
    this.planet = planet;
    sky.add(planet);

    const ringMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#8fb8ff"),
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    const ringOuter = new THREE.Mesh(new THREE.TorusGeometry(35, 0.28, 6, 128), ringMaterial);
    ringOuter.position.copy(planet.position);
    ringOuter.rotation.set(1.22, 0.12, -0.3);
    sky.add(ringOuter);
    const ringInner = new THREE.Mesh(
      new THREE.TorusGeometry(28.5, 0.15, 6, 128),
      ringMaterial.clone(),
    );
    (ringInner.material as THREE.MeshBasicMaterial).opacity = 0.13;
    ringInner.position.copy(planet.position);
    ringInner.rotation.copy(ringOuter.rotation);
    sky.add(ringInner);

    const nebulaSpecs: { pos: [number, number, number]; scale: number; color: string; opacity: number }[] = [
      { pos: [-86, 12, -178], scale: 150, color: "#1a5f8c", opacity: 0.22 },
      { pos: [44, 56, -190], scale: 120, color: "#7a2c5c", opacity: 0.16 },
      { pos: [92, -10, -185], scale: 150, color: "#8d4628", opacity: 0.12 },
      { pos: [-20, -30, -190], scale: 130, color: "#27467d", opacity: 0.16 },
    ];
    for (const spec of nebulaSpecs) {
      const material = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: new THREE.Color(spec.color),
        transparent: true,
        opacity: spec.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.position.set(...spec.pos);
      sprite.scale.set(spec.scale, spec.scale, 1);
      sky.add(sprite);
    }
    // A subtle far sun glow.
    const sunGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: new THREE.Color("#ffd6b0"),
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    sunGlow.position.set(78, 42, -190);
    sunGlow.scale.set(62, 62, 1);
    sky.add(sunGlow);
  }

  private buildTerrain(): void {
    const segments = this.lite ? 96 : 180;
    const geometry = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, segments, segments);
    geometry.rotateX(-Math.PI / 2);
    const position = geometry.attributes.position as THREE.BufferAttribute;
    const tint = new Float32Array(position.count * 3);
    const hunterColors = [
      new THREE.Color("#1b9fc4"),
      new THREE.Color("#c98a32"),
      new THREE.Color("#c63d82"),
      new THREE.Color("#35ad7a"),
    ];
    const archiveTint = new THREE.Color("#463a72");
    const sectorCenters = [-135, -45, 45, 135].map((deg) => (deg * Math.PI) / 180);
    const color = new THREE.Color();
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i);
      const z = position.getZ(i);
      const y = terrainHeight(x, z);
      position.setY(i, y);

      const r = Math.hypot(x, z);
      const angle = Math.atan2(x, z);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;
      for (let s = 0; s < 4; s += 1) {
        let diff = angle - sectorCenters[s];
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        const w = Math.pow(Math.max(0, Math.cos(diff * 1.5)), 3) + 0.02;
        sumR += hunterColors[s].r * w;
        sumG += hunterColors[s].g * w;
        sumB += hunterColors[s].b * w;
        sumW += w;
      }
      color.setRGB(sumR / sumW, sumG / sumW, sumB / sumW);
      if (r > 30) color.lerp(archiveTint, clamp((r - 30) / 18, 0, 1) * 0.85);
      const brightness = 0.74 + 0.22 * (0.5 + 0.5 * Math.sin(x * 0.31 + z * 0.23));
      tint[i * 3] = color.r * brightness;
      tint[i * 3 + 1] = color.g * brightness;
      tint[i * 3 + 2] = color.b * brightness;
    }
    geometry.setAttribute("aTint", new THREE.BufferAttribute(tint, 3));
    geometry.computeVertexNormals();

    const uniforms = {
      uTime: { value: 0 },
      uFogColor: { value: BG_COLOR.clone() },
      uCoreColor: { value: new THREE.Color("#8f7bff") },
      uHunters: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
      uHunterColors: {
        value: [
          new THREE.Color("#2fb6e0"),
          new THREE.Color("#e2a044"),
          new THREE.Color("#e04a93"),
          new THREE.Color("#46ca8e"),
        ],
      },
    };
    this.terrainMaterial = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: `
        attribute vec3 aTint;
        varying vec3 vWorldPos;
        varying vec3 vNormalW;
        varying vec3 vTint;
        varying float vHeight;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorldPos = world.xyz;
          vNormalW = normalize(mat3(modelMatrix) * normal);
          vTint = aTint;
          vHeight = position.y;
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uFogColor;
        uniform vec3 uCoreColor;
        uniform vec4 uHunters[4];
        uniform vec3 uHunterColors[4];
        varying vec3 vWorldPos;
        varying vec3 vNormalW;
        varying vec3 vTint;
        varying float vHeight;

        void main() {
          vec3 N = normalize(vNormalW);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float ndv = max(dot(N, V), 0.0);
          vec3 lightDir = normalize(vec3(-0.45, 0.85, 0.35));
          float diff = max(dot(N, lightDir), 0.0);
          float rim = pow(1.0 - ndv, 3.2);
          float radial = length(vWorldPos.xz);
          float elevation = smoothstep(-3.2, 5.0, vHeight);
          vec3 deep = vec3(0.006, 0.011, 0.024);
          vec3 base = mix(deep, vTint * 0.115, elevation * 0.9);
          base += vTint * 0.045 * diff;
          vec3 col = base;

          // Thin glowing elevation contours.
          float level = vHeight * 0.74;
          float f = abs(fract(level) - 0.5) * 2.0;
          float line = smoothstep(0.88, 1.0, f);
          col += mix(vTint, vec3(0.62, 0.8, 1.0), 0.28) * line * (0.075 + 0.15 * elevation);
          float fine = smoothstep(0.965, 1.0, abs(fract(vHeight * 3.1) - 0.5) * 2.0);
          col += vTint * fine * 0.028;

          // Sector spokes radiating from the council plaza.
          float ang = atan(vWorldPos.z, vWorldPos.x);
          float spokes = smoothstep(0.988, 1.0, abs(fract(ang * 1.2732395) - 0.5) * 2.0);
          col += vTint * spokes * 0.035 * smoothstep(7.0, 23.0, radial);

          // Hunter light pools and scanning ripples.
          vec3 glow = vec3(0.0);
          for (int i = 0; i < 4; i++) {
            vec2 d = vWorldPos.xz - uHunters[i].xy;
            float dist = length(d);
            float local = exp(-dist * dist / 105.0);
            float wave = pow(max(0.0, sin(dist * 1.35 - uTime * 3.1)), 12.0);
            float waveFall = exp(-dist * dist / 720.0);
            glow += uHunterColors[i] * (local * 0.23 * uHunters[i].z + wave * waveFall * 0.14 * uHunters[i].w);
          }
          col += glow;

          // Council glow.
          float coreDist = length(vWorldPos.xz);
          float coreGlow = exp(-coreDist * coreDist / 26.0);
          float coreWave = pow(max(0.0, sin(coreDist * 1.7 - uTime * 2.0)), 14.0) * exp(-coreDist * coreDist / 190.0);
          col += uCoreColor * (coreGlow * 0.2 + coreWave * 0.14);

          col += rim * vTint * 0.08;

          float edge = smoothstep(46.0, 60.0, radial);
          col = mix(col, uFogColor, edge * 0.96);
          float camDist = length(cameraPosition - vWorldPos);
          float fog = smoothstep(38.0, 98.0, camDist);
          col = mix(col, uFogColor, fog * 0.82);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const mesh = new THREE.Mesh(geometry, this.terrainMaterial);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  private buildWater(): void {
    const geometry = new THREE.PlaneGeometry(360, 360, 1, 1);
    geometry.rotateX(-Math.PI / 2);
    this.waterMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uFogColor: { value: BG_COLOR.clone() },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorldPos = world.xyz;
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uFogColor;
        varying vec3 vWorldPos;
        void main() {
          float r = length(vWorldPos.xz);
          vec3 deep = vec3(0.006, 0.013, 0.030);
          float wave1 = pow(max(0.0, sin(r * 0.34 - uTime * 0.65)), 18.0);
          float wave2 = pow(max(0.0, sin(r * 0.17 - uTime * 0.35 + 1.4)), 24.0);
          float fall = exp(-r * 0.035);
          vec3 col = mix(deep, uFogColor, smoothstep(22.0, 125.0, r));
          col += vec3(0.12, 0.35, 0.55) * wave1 * fall * 0.28;
          col += vec3(0.24, 0.22, 0.52) * wave2 * fall * 0.2;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const mesh = new THREE.Mesh(geometry, this.waterMaterial);
    mesh.position.y = WATER_Y;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  private buildStars(): void {
    const count = 1700;
    const rng = mulberry32(987654321);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const palette = [
      new THREE.Color("#dce9ff"),
      new THREE.Color("#95b8ff"),
      new THREE.Color("#ffd2a6"),
      new THREE.Color("#7ad8ff"),
      new THREE.Color("#b9a1ff"),
    ];
    for (let i = 0; i < count; i += 1) {
      const theta = rng() * Math.PI * 2;
      const y = -0.12 + rng() * 1.12;
      const r = 100 + rng() * 150;
      const horizontal = Math.sqrt(Math.max(0, 1 - y * y));
      positions[i * 3] = Math.cos(theta) * horizontal * r;
      positions[i * 3 + 1] = y * r - 10;
      positions[i * 3 + 2] = Math.sin(theta) * horizontal * r;
      const c = palette[Math.floor(rng() * palette.length)];
      const b = 0.35 + rng() * 0.65;
      colors[i * 3] = c.r * b;
      colors[i * 3 + 1] = c.g * b;
      colors[i * 3 + 2] = c.b * b;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const material = new THREE.PointsMaterial({
      map: this.glowTexture,
      size: 0.95,
      transparent: true,
      opacity: 0.85,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
      fog: false,
    });
    const stars = new THREE.Points(geometry, material);
    stars.frustumCulled = false;
    this.scene.add(stars);
  }

  private buildDust(): void {
    const count = 260;
    const rng = mulberry32(13579);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const phases = new Float32Array(count);
    const sizes = new Float32Array(count);
    const palette = [
      new THREE.Color("#8fe9ff"),
      new THREE.Color("#ffd08a"),
      new THREE.Color("#b9a7ff"),
      new THREE.Color("#eaf4ff"),
    ];
    for (let i = 0; i < count; i += 1) {
      const angle = rng() * Math.PI * 2;
      const r = 4 + Math.sqrt(rng()) * 49;
      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;
      positions[i * 3] = x;
      positions[i * 3 + 1] = Math.max(terrainHeight(x, z), -1) + 0.6 + rng() * 10;
      positions[i * 3 + 2] = z;
      const c = palette[Math.floor(rng() * palette.length)];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      phases[i] = rng();
      sizes[i] = 0.7 + rng() * 1.9;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    this.dustMaterial = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        uniform float uTime;
        attribute vec3 aColor;
        attribute float aPhase;
        attribute float aSize;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          p.x += sin(uTime * 0.12 + aPhase * 6.283) * 1.5;
          p.z += cos(uTime * 0.1 + aPhase * 4.2) * 1.5;
          p.y += sin(uTime * 0.32 + aPhase * 9.0) * 0.9;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 0.55 + 0.45 * sin(uTime * 1.25 + aPhase * 21.0);
          gl_PointSize = aSize * tw * (58.0 / max(1.0, -mv.z));
          vAlpha = (0.25 + 0.55 * tw) * smoothstep(95.0, 18.0, -mv.z);
          vColor = aColor;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(vColor, a * a * vAlpha);
        }
      `,
    });
    const dust = new THREE.Points(geometry, this.dustMaterial);
    dust.frustumCulled = false;
    this.scene.add(dust);
  }

  private buildCouncil(): void {
    const group = new THREE.Group();
    const plazaY = terrainHeight(0, 0);
    group.position.set(0, plazaY, 0);
    this.councilGroup = group;
    this.scene.add(group);

    const dais = new THREE.Mesh(
      new THREE.CylinderGeometry(4.15, 4.7, 0.5, 48),
      new THREE.MeshStandardMaterial({
        color: "#0a1120",
        metalness: 0.62,
        roughness: 0.3,
        emissive: new THREE.Color("#1a1536"),
        emissiveIntensity: 0.72,
      }),
    );
    dais.position.y = 0.25;
    group.add(dais);

    const rimMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#d3c6ff"),
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(4.34, 0.06, 8, 128), rimMaterial);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.52;
    group.add(rim);
    const groundRing = new THREE.Mesh(
      new THREE.RingGeometry(4.95, 5.16, 88),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color("#b9a7ff"),
        transparent: true,
        opacity: 0.46,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    groundRing.rotation.x = -Math.PI / 2;
    groundRing.position.y = 0.06;
    group.add(groundRing);
    const groundRingBlue = new THREE.Mesh(
      new THREE.RingGeometry(5.32, 5.42, 72, 1, 0, Math.PI),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(COUNCIL_GEMINI_COLOR),
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    groundRingBlue.rotation.x = -Math.PI / 2;
    groundRingBlue.position.y = 0.05;
    group.add(groundRingBlue);
    const groundRingWhite = new THREE.Mesh(
      new THREE.RingGeometry(5.32, 5.42, 72, 1, Math.PI, Math.PI),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(COUNCIL_ASTRA_COLOR),
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    groundRingWhite.rotation.x = -Math.PI / 2;
    groundRingWhite.position.y = 0.05;
    group.add(groundRingWhite);

    // The coordinator is the centrepiece: a tall armillary construct at plaza centre.
    this.councilCrystal = new THREE.Group();
    this.councilCrystal.position.y = 6.4;
    group.add(this.councilCrystal);
    this.councilCrystalPosition = new THREE.Vector3(0, plazaY + 6.4, 0);

    this.councilCoreMaterial = new THREE.MeshStandardMaterial({
      color: "#14142e",
      emissive: new THREE.Color("#8e79ff"),
      emissiveIntensity: 1.0,
      metalness: 0.48,
      roughness: 0.2,
      flatShading: true,
    });
    const coreMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1.34, 1), this.councilCoreMaterial);
    coreMesh.scale.set(1, 1.85, 1);
    this.councilCrystal.add(coreMesh);
    const crystalWire = new THREE.Mesh(
      new THREE.IcosahedronGeometry(2.02, 1),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color("#cfc2ff"),
        wireframe: true,
        transparent: true,
        opacity: 0.26,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    crystalWire.scale.set(1, 1.72, 1);
    this.councilCrystal.add(crystalWire);
    const crystalGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: new THREE.Color("#b7a4ff"),
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    crystalGlow.scale.set(8.5, 8.5, 1);
    this.councilCrystal.add(crystalGlow);

    // Four slender attendant pylons frame the central coordinator.
    const pylonPositions = [0, 1, 2, 3].map((i) => {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      return new THREE.Vector3(Math.cos(a) * 3.55, 0, Math.sin(a) * 3.55);
    });
    for (let i = 0; i < pylonPositions.length; i += 1) {
      const p = pylonPositions[i];
      const pylon = new THREE.Mesh(
        new THREE.ConeGeometry(0.34, 2.3 + (i % 2) * 0.45, 4),
        new THREE.MeshStandardMaterial({
          color: "#14162e",
          emissive: new THREE.Color(i % 2 === 0 ? "#8d7bff" : "#5f9cff"),
          emissiveIntensity: 0.9,
          metalness: 0.45,
          roughness: 0.3,
          flatShading: true,
        }),
      );
      pylon.position.set(p.x, 1.65, p.z);
      pylon.rotation.y = Math.PI / 4;
      group.add(pylon);
    }

    const ringRadii = [2.75, 3.55, 4.35];
    for (let i = 0; i < ringRadii.length; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color([COUNCIL_ASTRA_COLOR, "#a99bff", COUNCIL_GEMINI_COLOR][i]),
        transparent: true,
        opacity: 0.5 - i * 0.08,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(ringRadii[i], 0.036, 8, 96), material);
      ring.rotation.set(0.72 + i * 0.58, i * 0.9, i * 0.4);
      ring.position.y = 6.4;
      group.add(ring);
      this.councilRings.push(ring);
      this.councilRingMaterials.push(material);
    }

    this.councilBeamMaterial = makeBeamMaterial("#c7b7ff", 2.5);
    this.councilBeamMaterial.uniforms.uOpacity.value = 0.17;
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 1.85, 21, 24, 1, true), this.councilBeamMaterial);
    beam.position.y = 12;
    group.add(beam);

    this.councilLight = new THREE.PointLight(new THREE.Color("#b7a4ff"), 18, 26, 2);
    this.councilLight.position.set(0, 7, 0);
    group.add(this.councilLight);

    // Coordinator live label.
    this.councilLabel = document.createElement("div");
    this.councilLabel.className = "coordinator-tag";
    const inner = document.createElement("div");
    inner.className = "coordinator-tag-inner";
    const dot = document.createElement("span");
    dot.className = "coordinator-tag-dot";
    const name = document.createElement("span");
    name.className = "coordinator-tag-name";
    name.textContent = "COORDINATOR";
    this.coordinatorNameEl = name;
    this.coordinatorPhaseEl = document.createElement("span");
    this.coordinatorPhaseEl.className = "coordinator-tag-phase";
    this.coordinatorPhaseEl.textContent = "Coordinating";
    this.councilBadge = document.createElement("span");
    this.councilBadge.className = "coordinator-tag-council";
    this.councilBadge.hidden = true;
    inner.append(dot, name, this.coordinatorPhaseEl, this.councilBadge);
    this.coordinatorActionEl = document.createElement("div");
    this.coordinatorActionEl.className = "coordinator-tag-action";
    this.coordinatorActionEl.textContent = "Awaiting live coordinator feed";
    this.councilLabel.append(inner, this.coordinatorActionEl);
    this.overlay.append(this.councilLabel);

    // The council: two energy orbs orbiting the coordinator, only when convened.
    this.councilOrbsGroup = new THREE.Group();
    this.councilOrbsGroup.position.y = 6.4;
    this.councilOrbsGroup.visible = false;
    group.add(this.councilOrbsGroup);
    const orbDefs = [
      {
        color: COUNCIL_GEMINI_COLOR,
        label: "GEMINI",
        phase: 0,
        speed: 1.12,
        radius: 3.2,
        tilt: 0.32,
      },
      {
        color: COUNCIL_ASTRA_COLOR,
        label: "ASTRA",
        phase: Math.PI * 0.9,
        speed: -0.82,
        radius: 3.85,
        tilt: -0.26,
      },
    ];
    const orbGeo = new THREE.SphereGeometry(0.54, 24, 18);
    for (const def of orbDefs) {
      const orbGroup = new THREE.Group();
      const meshMaterial = new THREE.MeshBasicMaterial({
        color: new THREE.Color(def.color),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(orbGeo, meshMaterial);
      orbGroup.add(mesh);
      const glowMaterial = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: new THREE.Color(def.color),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const glow = new THREE.Sprite(glowMaterial);
      glow.scale.set(4.2, 4.2, 1);
      orbGroup.add(glow);
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: new THREE.Color(def.color),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.032, 8, 56), ringMaterial);
      ring.rotation.set(1.1, 0.4, 0.3);
      orbGroup.add(ring);
      this.councilOrbsGroup.add(orbGroup);
      const label = document.createElement("div");
      label.className = "council-orb-tag";
      label.textContent = def.label;
      label.style.setProperty("--orb-color", def.color);
      label.style.opacity = "0";
      this.overlay.append(label);
      this.councilOrbs.push({
        group: orbGroup,
        meshMaterial,
        glowMaterial,
        ringMaterial,
        label,
        phase: def.phase,
        speed: def.speed,
        radius: def.radius,
        tilt: def.tilt,
        color: def.color,
      });
    }
  }

  private clearSites(): void {
    if (this.sitesRoot) {
      this.scene.remove(this.sitesRoot);
      this.sitesRoot.traverse((object) => {
        if (object instanceof THREE.Sprite) {
          // Label materials/textures are tracked in ownedDisposables.
          void object;
        }
      });
      this.sitesRoot = null;
    }
    for (const disposable of this.ownedDisposables) disposable.dispose();
    this.ownedDisposables = [];
    this.siteViews.clear();
    this.siteHits = [];
    this.smokeMaterial = null;
  }

  private rebuildSites(): void {
    this.clearSites();
    const root = new THREE.Group();
    this.sitesRoot = root;
    this.scene.add(root);

    const mappedGoogle = this.sites.filter((site) => !site.archive && this.hunterIndex.has(site.hunterKey));
    const otherSites = this.sites.filter((site) => !mappedGoogle.includes(site));
    const mappedIds = new Set(mappedGoogle.map((site) => site.id));

    // Dead ends: crossed crimson markers, instanced for every dead end.
    const deadSites = this.sites.filter((site) => site.status === "non-claimable");
    if (deadSites.length) {
      const barGeometry = new THREE.BoxGeometry(1.34, 0.18, 0.16);
      const barsA = new THREE.InstancedMesh(barGeometry, this.matDeadX, deadSites.length);
      const barsB = new THREE.InstancedMesh(barGeometry, this.matDeadX, deadSites.length);
      const dummy = new THREE.Object3D();
      deadSites.forEach((site, index) => {
        const hidx = this.hunterIndex.get(site.hunterKey) ?? -1;
        const p = sitePoint(site, hidx);
        const gy = terrainHeight(p.x, p.z);
        const rng = mulberry32(hashString(`x:${site.id}`));
        const yaw = rng() * Math.PI * 2;
        const archive = !mappedIds.has(site.id);
        const scale = archive ? 0.62 : 1.08;
        const y = gy + (archive ? 0.82 : 1.2);
        dummy.position.set(p.x, y, p.z);
        dummy.rotation.set(0, yaw, Math.PI / 4);
        dummy.scale.setScalar(scale);
        dummy.updateMatrix();
        barsA.setMatrixAt(index, dummy.matrix);
        dummy.rotation.set(0, yaw, -Math.PI / 4);
        dummy.updateMatrix();
        barsB.setMatrixAt(index, dummy.matrix);
      });
      barsA.instanceMatrix.needsUpdate = true;
      barsB.instanceMatrix.needsUpdate = true;
      barsA.frustumCulled = false;
      barsB.frustumCulled = false;
      root.add(barsA, barsB);
      this.ownedDisposables.push(barGeometry);
    }

    // Archive markers (claimable / submitted / to_review), instanced by status.
    const archiveGroups: Record<string, Site[]> = { claimable: [], submitted: [], to_review: [] };
    for (const site of otherSites) {
      if (site.status === "non-claimable") continue;
      (archiveGroups[site.status] || archiveGroups.to_review).push(site);
    }
    const addArchiveInstances = (
      list: Site[],
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      yOffset: number,
      scaleBase: number,
    ) => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geometry, material, list.length);
      const dummy = new THREE.Object3D();
      list.forEach((site, index) => {
        const p = archivePoint(site.id, site.program);
        const gy = terrainHeight(p.x, p.z);
        const rng = mulberry32(hashString(`archive-shape:${site.id}`));
        const scale = scaleBase * (0.75 + rng() * 0.45);
        dummy.position.set(p.x, gy + yOffset * scale, p.z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.setScalar(scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      root.add(mesh);
    };
    addArchiveInstances(archiveGroups.claimable, this.geoArchiveGold, this.matArchiveGold, 0.85, 1);
    addArchiveInstances(archiveGroups.submitted, this.geoArchiveWhite, this.matArchiveWhite, 1.0, 1);
    addArchiveInstances(archiveGroups.to_review, this.geoArchiveActive, this.matArchiveActive, 0.7, 1);

    // Detailed Google findings: pedestal, ring, entity, label sprite.
    for (const site of mappedGoogle) {
      const hidx = this.hunterIndex.get(site.hunterKey)!;
      const p = sitePoint(site, hidx);
      const gy = terrainHeight(p.x, p.z);
      const group = new THREE.Group();
      group.position.set(p.x, gy, p.z);
      root.add(group);

      const base = new THREE.Mesh(this.geoBase, this.matBase);
      base.position.y = 0.05;
      group.add(base);

      const ringMaterial = new THREE.MeshBasicMaterial({
        color: new THREE.Color(STATUS_COLOR[site.status]),
        transparent: true,
        opacity: site.status === "non-claimable" ? 0.42 : 0.68,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(this.siteRingGeometry, ringMaterial);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.09;
      const pivot = new THREE.Group();
      pivot.add(ring);
      group.add(pivot);
      this.ownedDisposables.push(ringMaterial);

      let content: THREE.Group | null = null;
      let contentBaseY = 1.25;
      let labelY = 2.35;
      const rng = mulberry32(hashString(`site-view:${site.id}`));

      if (site.status === "to_review") {
        content = createBug(this.bugAssets.active);
        content.position.y = contentBaseY;
        content.scale.setScalar(0.86);
        group.add(content);
        labelY = 2.72;
      } else if (site.status === "claimable") {
        content = createBug(this.bugAssets.claimable);
        content.position.y = contentBaseY;
        content.scale.setScalar(0.92);
        group.add(content);
        labelY = 2.78;
      } else if (site.status === "submitted") {
        content = new THREE.Group();
        const spire = new THREE.Mesh(this.spireGeometry, this.spireMaterial);
        spire.position.y = 1.2;
        const haloPivot = new THREE.Group();
        haloPivot.position.y = 1.65;
        const halo = new THREE.Mesh(this.haloGeometry, this.haloMaterial);
        halo.rotation.x = Math.PI / 2;
        haloPivot.add(halo);
        content.add(spire, haloPivot);
        content.position.y = 0;
        contentBaseY = 0;
        content.userData.spin = haloPivot;
        group.add(content);
        labelY = 3.05;
      }

      let label: THREE.Sprite | null = null;
      if (site.status !== "non-claimable") {
        const labelTexture = makeSiteLabelTexture(site.id, site.status, false);
        const labelMaterial = new THREE.SpriteMaterial({
          map: labelTexture,
          transparent: true,
          depthWrite: false,
          depthTest: true,
          fog: false,
        });
        label = new THREE.Sprite(labelMaterial);
        label.scale.set(1.82, 0.68, 1);
        label.position.set(0, labelY, 0);
        group.add(label);
        this.ownedDisposables.push(labelTexture, labelMaterial);
      }

      const hit = new THREE.Mesh(this.hitGeometry, this.hitMaterial);
      hit.position.set(p.x, gy + 1.15, p.z);
      hit.scale.setScalar(1.55);
      hit.updateMatrixWorld(true);
      hit.userData.siteId = site.id;
      this.siteHits.push(hit);

      this.siteViews.set(site.id, {
        site,
        x: p.x,
        z: p.z,
        y: gy,
        group,
        ring,
        ringMaterial,
        pivot,
        content,
        contentBaseY,
        label,
        labelY,
        phase: rng() * Math.PI * 2,
      });
    }

    // Hit targets for archive / unmapped sites.
    for (const site of otherSites) {
      const p = archivePoint(site.id, site.program);
      const gy = terrainHeight(p.x, p.z);
      const hit = new THREE.Mesh(this.hitGeometry, this.hitMaterial);
      hit.position.set(p.x, gy + 0.9, p.z);
      hit.scale.setScalar(0.95);
      hit.updateMatrixWorld(true);
      hit.userData.siteId = site.id;
      this.siteHits.push(hit);
    }

    // Smoke rising from the most recent Google dead ends.
    const recentDead = mappedGoogle
      .filter((site) => site.status === "non-claimable")
      .sort((a, b) => (Date.parse(b.updatedAt || "") || b.id) - (Date.parse(a.updatedAt || "") || a.id))
      .slice(0, 9);
    if (recentDead.length) {
      const perSite = 12;
      const count = recentDead.length * perSite;
      const positions = new Float32Array(count * 3);
      const phases = new Float32Array(count);
      const speeds = new Float32Array(count);
      const sizes = new Float32Array(count);
      const rng = mulberry32(24680);
      for (let s = 0; s < recentDead.length; s += 1) {
        const site = recentDead[s];
        const hidx = this.hunterIndex.get(site.hunterKey)!;
        const p = sitePoint(site, hidx);
        const gy = terrainHeight(p.x, p.z);
        for (let j = 0; j < perSite; j += 1) {
          const i = s * perSite + j;
          positions[i * 3] = p.x + (rng() - 0.5) * 0.75;
          positions[i * 3 + 1] = gy + 0.8 + rng() * 0.5;
          positions[i * 3 + 2] = p.z + (rng() - 0.5) * 0.75;
          phases[i] = rng();
          speeds[i] = 0.055 + rng() * 0.065;
          sizes[i] = 2.6 + rng() * 2.8;
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
      geometry.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
      geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
      this.smokeMaterial = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          uniform float uTime;
          attribute float aPhase;
          attribute float aSpeed;
          attribute float aSize;
          varying float vAlpha;
          void main() {
            float t = fract(uTime * aSpeed + aPhase);
            vec3 p = position;
            p.x += sin((uTime * 0.6 + aPhase * 6.283) * 1.7) * (0.2 + t * 0.75);
            p.z += cos((uTime * 0.5 + aPhase * 6.283) * 1.3) * (0.2 + t * 0.75);
            p.y += t * 4.0;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = aSize * (1.0 + t * 1.6) * (52.0 / max(1.0, -mv.z));
            vAlpha = (1.0 - t) * smoothstep(0.0, 0.12, t) * 0.62;
          }
        `,
        fragmentShader: `
          varying float vAlpha;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float d = length(c);
            float a = smoothstep(0.5, 0.0, d);
            gl_FragColor = vec4(1.0, 0.22, 0.29, a * a * vAlpha);
          }
        `,
      });
      const smoke = new THREE.Points(geometry, this.smokeMaterial);
      smoke.frustumCulled = false;
      root.add(smoke);
      this.ownedDisposables.push(geometry);
    }
  }

  private makeZoneGroundTexture(label: string, color: string): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 320;
    const ctx = canvas.getContext("2d");
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    if (!ctx) return texture;
    const accent = new THREE.Color(color).lerp(new THREE.Color("#ffffff"), 0.55);
    const accentCss = `#${accent.getHexString()}`;
    const base = new THREE.Color(color);
    const baseCss = `#${base.getHexString()}`;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const text = label.toUpperCase();
    let fontSize = 110;
    ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    while (ctx.measureText(text).width > 930 && fontSize > 48) {
      fontSize -= 4;
      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    }
    // Soft dark backing for readability over glowing terrain, then glowing text.
    ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
    ctx.shadowBlur = 24;
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(3, 6, 14, 0.72)";
    ctx.strokeText(text, 512, 140);
    ctx.shadowBlur = 0;
    ctx.fillStyle = accentCss;
    ctx.fillText(text, 512, 140);
    ctx.shadowColor = baseCss;
    ctx.shadowBlur = 22;
    ctx.globalAlpha = 0.7;
    ctx.fillText(text, 512, 140);
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    const lineWidth = Math.min(520, Math.max(220, ctx.measureText(text).width * 0.62));
    const gradient = ctx.createLinearGradient(512 - lineWidth / 2, 0, 512 + lineWidth / 2, 0);
    gradient.addColorStop(0, "rgba(255,255,255,0)");
    gradient.addColorStop(0.5, accentCss);
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.globalAlpha = 0.75;
    ctx.fillRect(512 - lineWidth / 2, 218, lineWidth, 7);
    ctx.globalAlpha = 1;
    texture.needsUpdate = true;
    return texture;
  }

  private ensureZones(zones: Zone[]): void {
    const signature = zones
      .map((zone) => `${zone.key}:${zone.centerDeg}:${zone.color}:${zone.label}`)
      .join("|");
    if (signature !== this.zoneSignature) {
      this.zoneSignature = signature;
      this.clearZones();
      const root = new THREE.Group();
      this.zoneRoot = root;
      this.scene.add(root);
      const half = Math.PI / Math.max(2, zones.length);
      const innerR = 10.0;
      const outerR = 34.5;
      const rows = 14;
      const cols = 30;
      for (const zone of zones) {
        const center = (zone.centerDeg * Math.PI) / 180;
        const color = new THREE.Color(zone.color);

        // Soft coloured ground region that hugs the terrain (no hard outline).
        const positions: number[] = [];
        const alphas: number[] = [];
        const indices: number[] = [];
        for (let row = 0; row <= rows; row += 1) {
          const v = row / rows;
          const radius = innerR + (outerR - innerR) * v;
          const radialFade =
            clamp(v / 0.14, 0, 1) * clamp((1 - v) / 0.2, 0, 1);
          const smoothRadial = radialFade * radialFade * (3 - 2 * radialFade);
          for (let col = 0; col <= cols; col += 1) {
            const u = col / cols;
            const angle = center - half + u * half * 2;
            const x = Math.sin(angle) * radius;
            const z = Math.cos(angle) * radius;
            positions.push(x, terrainHeight(x, z) + 0.075, z);
            const edge = Math.min(u, 1 - u);
            const edgeFade = clamp(edge / 0.13, 0, 1);
            const smoothEdge = edgeFade * edgeFade * (3 - 2 * edgeFade);
            alphas.push(smoothRadial * smoothEdge);
          }
        }
        const stride = cols + 1;
        for (let row = 0; row < rows; row += 1) {
          for (let col = 0; col < cols; col += 1) {
            const a = row * stride + col;
            const b = a + 1;
            const c = a + stride;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
          }
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(alphas, 1));
        geometry.setIndex(indices);
        geometry.computeBoundingSphere();
        const material = new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: color.clone() },
            uOpacity: { value: zone.active ? 0.3 : 0.18 },
            uTime: { value: 0 },
          },
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          vertexShader: `
            attribute float aAlpha;
            varying float vAlpha;
            varying vec3 vWorld;
            void main() {
              vAlpha = aAlpha;
              vec4 world = modelMatrix * vec4(position, 1.0);
              vWorld = world.xyz;
              gl_Position = projectionMatrix * viewMatrix * world;
            }
          `,
          fragmentShader: `
            uniform vec3 uColor;
            uniform float uOpacity;
            uniform float uTime;
            varying float vAlpha;
            varying vec3 vWorld;
            void main() {
              float shimmer = 0.9 + 0.1 * sin(uTime * 0.45 + vWorld.x * 0.1 + vWorld.z * 0.13);
              float alpha = vAlpha * uOpacity * shimmer;
              if (alpha < 0.003) discard;
              gl_FragColor = vec4(uColor, alpha);
            }
          `,
        });
        const region = new THREE.Mesh(geometry, material);
        region.frustumCulled = false;
        region.renderOrder = 1;
        root.add(region);

        // Ground-painted zone label lying flat inside the coloured region.
        const labelTexture = this.makeZoneGroundTexture(zone.label, zone.color);
        const labelMaterial = new THREE.MeshBasicMaterial({
          map: labelTexture,
          transparent: true,
          opacity: 0.94,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
        });
        const labelGroup = new THREE.Group();
        const anchorXZ = zonePoint(zone.centerDeg, 20.6);
        let maxY = terrainHeight(anchorXZ.x, anchorXZ.z);
        for (const dx of [-5.5, 0, 5.5]) {
          for (const dz of [-1.4, 0, 1.4]) {
            maxY = Math.max(maxY, terrainHeight(anchorXZ.x + dx, anchorXZ.z + dz));
          }
        }
        labelGroup.position.set(anchorXZ.x, maxY + 0.34, anchorXZ.z);
        labelGroup.rotation.y = center;
        const labelMesh = new THREE.Mesh(new THREE.PlaneGeometry(12.4, 3.88), labelMaterial);
        labelMesh.rotation.x = -Math.PI / 2;
        labelMesh.renderOrder = 2;
        labelGroup.add(labelMesh);
        root.add(labelGroup);

        this.zoneViews.push({
          zone,
          material,
          labelMaterial,
          labelTexture,
          labelGroup,
        });
      }
    }
    for (const view of this.zoneViews) {
      const zone = zones.find((candidate) => candidate.key === view.zone.key) || view.zone;
      view.zone = zone;
      view.material.uniforms.uColor.value.set(zone.color);
      view.material.uniforms.uOpacity.value = zone.active ? 0.3 : 0.18;
    }
  }

  private clearZones(): void {
    if (this.zoneRoot) {
      this.scene.remove(this.zoneRoot);
      this.zoneRoot.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
        }
      });
      this.zoneRoot = null;
    }
    for (const view of this.zoneViews) {
      view.material.dispose();
      view.labelMaterial.dispose();
      view.labelTexture.dispose();
    }
    this.zoneViews = [];
  }

  private normalizeZones(snapshot: HuntSnapshot): Zone[] {
    if (snapshot.zones && snapshot.zones.length) return snapshot.zones;
    const centers = [-135, -45, 45, 135];
    const emptyRecord = {
      total: 0,
      toReview: 0,
      deadEnds: 0,
      claimable: 0,
      submitted: 0,
      claimableUsd: 0,
      submittedUsd: 0,
      successRate: 0,
    };
    return snapshot.hunters.map((hunter, index) => ({
      key: `zone:${hunter.key}`,
      hunterKey: hunter.key,
      label: hunter.lane || hunter.short,
      short: hunter.short,
      domains: [],
      color: hunter.color,
      centerDeg: centers[index % 4],
      focus: hunter.focus?.label || null,
      active: hunter.status === "running",
      record: hunter.record || emptyRecord,
    }));
  }

  private updateCoordinatorLabel(): void {
    const coordinator = this.coordinatorData;
    const color = coordinator?.color || COORDINATOR_FALLBACK_COLOR;
    this.councilLabel.style.setProperty("--coord-color", color);
    this.councilCoreMaterial.emissive.set(color);
    this.councilCoreMaterial.color.set("#16142e");
    this.coordinatorNameEl.textContent = coordinator?.short || "COORDINATOR";
    const phase = normalizePhase(coordinator?.phase || "idle");
    const phaseText = coordinator
      ? coordinator.status === "running"
        ? PHASE_LABEL[phase]
        : "Standing by"
      : "No live feed";
    this.coordinatorPhaseEl.textContent = phaseText;
    this.coordinatorPhaseEl.style.color = PHASE_COLOR[phase];
    const action = coordinator?.lastAction;
    this.coordinatorActionEl.textContent = action
      ? `${action.label}${action.detail ? ` — ${action.detail}` : ""}`
      : coordinator?.focus
        ? `Watching ${coordinator.focus.label}`
        : "Passive · awaiting hunter handoffs";
    this.coordinatorActionEl.title = this.coordinatorActionEl.textContent;
    const councilFinding = this.councilState?.active ? this.councilState.findings[0] : null;
    const councilLabel = councilFinding?.id != null ? `Council #${councilFinding.id}` : "Council convened";
    this.councilBadge.hidden = !this.councilActive;
    this.councilBadge.textContent = councilLabel;
  }

  syncSnapshot(snapshot: HuntSnapshot): void {
    const first = this.snapshot === null;
    const instanceChanged = this.instanceId !== snapshot.instanceId;
    if (first || instanceChanged) {
      this.instanceId = snapshot.instanceId;
      this.lastSeq = snapshot.seq;
    }

    this.snapshot = snapshot;
    this.sites = snapshot.sites;
    this.siteById = new Map(snapshot.sites.map((site) => [site.id, site]));
    this.hunterIndex = new Map(snapshot.hunters.map((hunter, index) => [hunter.key, index]));
    const previousCouncilActive = this.councilActive;
    this.coordinatorData = snapshot.coordinator || null;
    this.councilState = snapshot.council || null;
    this.councilActive = Boolean(snapshot.council?.active);
    this.updateCoordinatorLabel();
    if (this.councilActive && !previousCouncilActive && !first && !instanceChanged) {
      const plaza = new THREE.Vector3(0, terrainHeight(0, 0) + 0.14, 0);
      this.addEffect(new RippleEffect(this.ringGeometry, "#c9b3ff", plaza, { maxScale: 11, duration: 1.8, count: 3, opacity: 0.9 }));
      this.addEffect(new SparkEffect(this.glowTexture, COUNCIL_GEMINI_COLOR, plaza, { count: 22, speed: 3.4, duration: 1.7, size: 0.55 }));
      this.addEffect(new SparkEffect(this.glowTexture, COUNCIL_ASTRA_COLOR, plaza, { count: 22, speed: 3.4, duration: 1.7, size: 0.55 }));
    }
    const hunterSig = snapshot.hunters.map((hunter) => `${hunter.key}:${hunter.color}`).join("|");
    if (hunterSig !== this.hunterSignature) {
      this.hunterSignature = hunterSig;
      this.ensureHunters(snapshot.hunters);
    }

    const siteSig = snapshot.sites.map((site) => `${site.id}:${site.status}`).join(",");
    if (siteSig !== this.siteSignature) {
      this.siteSignature = siteSig;
      this.rebuildSites();
    }
    this.ensureZones(this.normalizeZones(snapshot));

    for (const hunter of snapshot.hunters) {
      const entity = this.hunters.get(hunter.key);
      if (!entity) continue;
      const index = this.hunterIndex.get(hunter.key) ?? 0;
      const focus = hunter.focus;
      let point: { x: number; z: number } | null = null;
      let hub = false;
      let focusKey = `home:${index}`;
      if (focus) {
        focusKey = focus.key;
        hub = focus.kind === "hub";
        point = targetPoint(focus, index, this.siteById);
      } else if (normalizePhase(hunter.phase) === "review") {
        focusKey = "council";
        hub = true;
        point = { x: 0, z: 0 };
      } else {
        point = sectorHome(index);
      }
      entity.setSnapshot(hunter, point, hub, focusKey, { initial: first || instanceChanged, time: this.time });
    }

    if (!first && !instanceChanged) {
      const fresh = snapshot.events
        .filter((event) => event.seq > this.lastSeq && !event.seeded)
        .sort((a, b) => a.seq - b.seq);
      for (const event of fresh) this.handleEvent(event);
    }
    this.lastSeq = snapshot.seq;
  }

  private ensureHunters(hunters: Hunter[]): void {
    const wanted = new Set(hunters.map((hunter) => hunter.key));
    for (const [key, entity] of this.hunters) {
      if (!wanted.has(key)) {
        entity.dispose(this.overlay);
        this.hunters.delete(key);
      }
    }
    hunters.forEach((hunter, index) => {
      if (this.hunters.has(hunter.key)) return;
      const entity = new HunterEntity({
        scene: this.scene,
        overlay: this.overlay,
        data: hunter,
        index,
        glowTexture: this.glowTexture,
        ringGeometry: this.ringGeometry,
      });
      this.hunters.set(hunter.key, entity);
    });
    this.staticHunters = hunters;
  }

  private eventGroundPoint(event: HuntEvent, hunterKey: string | null): THREE.Vector3 | null {
    const hidx = hunterKey && this.hunterIndex.has(hunterKey) ? this.hunterIndex.get(hunterKey)! : -1;
    const target = event.target;
    if (target) {
      const p = targetPoint(target, hidx, this.siteById);
      if (p) return new THREE.Vector3(p.x, terrainHeight(p.x, p.z) + 0.12, p.z);
    }
    if (hunterKey) {
      const entity = this.hunters.get(hunterKey);
      if (entity) return entity.group.position.clone().setY(terrainHeight(entity.group.position.x, entity.group.position.z) + 0.12);
    }
    return null;
  }

  private addEffect(effect: Effect): void {
    this.effects.push(effect);
    this.effectsRoot.add(effect.object);
  }

  private addCallout(
    event: HuntEvent,
    anchor: THREE.Vector3,
    accent: string,
    offsetY = 3.1,
  ): void {
    if (event.hunterKey) {
      for (let i = this.callouts.length - 1; i >= 0; i -= 1) {
        if (this.callouts[i].hunterKey === event.hunterKey) {
          this.callouts[i].element.remove();
          this.callouts.splice(i, 1);
        }
      }
    }
    while (this.callouts.length >= 1) {
      const old = this.callouts.shift();
      old?.element.remove();
    }
    const element = document.createElement("div");
    element.className = "callout";
    element.style.setProperty("--accent", accent);
    const head = document.createElement("div");
    head.className = "callout-head";
    const dot = document.createElement("span");
    dot.className = "callout-dot";
    head.append(dot, document.createTextNode(EVENT_LABEL[event.kind] || event.kind));
    const title = document.createElement("div");
    title.className = "callout-title";
    title.textContent = event.label;
    element.append(head, title);
    if (event.detail) {
      const detail = document.createElement("div");
      detail.className = "callout-detail";
      detail.textContent = event.detail;
      element.append(detail);
    }
    this.overlay.append(element);
    const width = element.offsetWidth || 240;
    const duration = event.kind === "deadend" ? 4.9 : 4.0;
    const callout: Callout = {
      element,
      anchor: anchor.clone(),
      expires: this.time + duration,
      offsetY,
      halfWidth: width / 2,
      hunterKey: event.hunterKey,
    };
    this.callouts.push(callout);
    requestAnimationFrame(() => element.classList.add("show"));
  }

  private councilOrbPosition(index: number): THREE.Vector3 {
    const orb = this.councilOrbs[index];
    if (!orb) return this.councilCrystalPosition.clone();
    return orb.group.getWorldPosition(new THREE.Vector3());
  }

  private emitCouncilEnergyTo(target: THREE.Vector3): void {
    const ground = new THREE.Vector3(target.x, terrainHeight(target.x, target.z) + 0.12, target.z);
    const arrive = () => {
      this.addEffect(
        new RippleEffect(this.ringGeometry, "#c9d8ff", ground, { maxScale: 4.4, duration: 0.95, count: 1, opacity: 0.55 }),
      );
    };
    // Each rotating council orb dispenses its own energy to the hunter.
    const geminiOrigin = this.councilOrbPosition(0);
    const astraOrigin = this.councilOrbPosition(1);
    this.orbEmitFlash = 1;
    this.addEffect(
      new EnergyOrbEffect(this.glowTexture, COUNCIL_GEMINI_COLOR, geminiOrigin, target, {
        duration: 1.1 + Math.random() * 0.25,
        size: 0.82,
        arc: 2.2 + Math.random() * 1.4,
        onArrive: arrive,
      }),
    );
    this.addEffect(
      new EnergyOrbEffect(this.glowTexture, COUNCIL_ASTRA_COLOR, astraOrigin, target, {
        duration: 1.3 + Math.random() * 0.25,
        size: 0.76,
        arc: 1.1 + Math.random() * 1.2,
      }),
    );
  }

  private addTelepathicLink(
    color: THREE.ColorRepresentation,
    target: THREE.Vector3 | (() => THREE.Vector3),
    duration = 3.4,
  ): void {
    const getTo = typeof target === "function" ? target : () => target;
    this.addEffect(
      new TelepathicLinkEffect(
        color,
        () => this.councilCrystalPosition.clone().add(new THREE.Vector3(0, 0.2, 0)),
        getTo,
        { duration },
      ),
    );
  }

  private addChatBubble(
    event: HuntEvent,
    fromCoordinator: boolean,
    anchor: THREE.Vector3,
    followKey: string | null,
    followOffset = 4.2,
  ): void {
    while (this.chatBubbles.length >= 1) {
      const old = this.chatBubbles.shift();
      old?.element.remove();
    }
    const hunterName =
      (event.hunterKey ? this.hunters.get(event.hunterKey)?.data.short : null) ||
      "Hunter";
    const site = event.target?.findingId != null ? this.siteById.get(event.target.findingId) : null;
    const ownerName = site ? this.hunters.get(site.hunterKey)?.data.short || site.owningAgent : null;
    const coordinatorName = this.coordinatorData?.short || "Coordinator";
    const fromLabel = fromCoordinator ? coordinatorName : hunterName;
    const toLabel = fromCoordinator ? ownerName || "Hunters" : coordinatorName;
    const element = document.createElement("div");
    element.className = `chat-bubble ${fromCoordinator ? "from-coordinator" : "from-hunter"}`;
    element.style.setProperty("--bubble-accent", fromCoordinator ? COUNCIL_ASTRA_COLOR : EVENT_COLOR.handoff);
    const meta = document.createElement("div");
    meta.className = "chat-bubble-meta";
    const fromEl = document.createElement("span");
    fromEl.className = "chat-bubble-from";
    fromEl.textContent = fromLabel;
    const arrow = document.createElement("span");
    arrow.className = "chat-bubble-arrow";
    arrow.textContent = "→";
    const toEl = document.createElement("span");
    toEl.className = "chat-bubble-to";
    toEl.textContent = toLabel;
    meta.append(fromEl, arrow, toEl);
    const title = document.createElement("div");
    title.className = "chat-bubble-title";
    title.textContent = event.label;
    element.append(meta, title);
    if (event.detail) {
      const body = document.createElement("div");
      body.className = "chat-bubble-body";
      body.textContent = event.detail;
      element.append(body);
    }
    this.overlay.append(element);
    const width = element.offsetWidth || 230;
    const duration = 6.8;
    let stackedOffset = followOffset;
    if (followKey) {
      const above = this.chatBubbles.filter((bubble) => bubble.followKey === followKey).length;
      stackedOffset += above * 3.1;
    }
    this.chatBubbles.push({
      element,
      anchor: anchor.clone(),
      expires: this.time + duration,
      halfWidth: width / 2,
      followKey,
      followOffset: stackedOffset,
    });
    requestAnimationFrame(() => element.classList.add("show"));
  }

  private handleEvent(event: HuntEvent): void {
    const accent = EVENT_COLOR[event.kind] || EVENT_COLOR.scout;
    const color = new THREE.Color(accent);
    const isCoordinatorEvent = event.hunterKey === "coordinator";
    const hunterEntity = event.hunterKey ? this.hunters.get(event.hunterKey) : undefined;
    const targetGround =
      event.target && !isCoordinatorEvent ? this.eventGroundPoint(event, event.hunterKey) : null;
    let ground = targetGround;
    if (!ground && hunterEntity) {
      ground = hunterEntity.group.position
        .clone()
        .setY(terrainHeight(hunterEntity.group.position.x, hunterEntity.group.position.z) + 0.12);
    }
    if (isCoordinatorEvent || event.kind === "council") {
      ground = new THREE.Vector3(0, terrainHeight(0, 0) + 0.14, 0);
    }

    let anchor: THREE.Vector3 | null = targetGround ? targetGround.clone() : null;
    let calloutOffsetY = 3.1;
    if (anchor && event.target?.kind === "hub") anchor.y = terrainHeight(0, 0) + 1.2;

    if (ground) {
      if (event.kind === "deadend") {
        this.addEffect(
          new RippleEffect(this.ringGeometry, "#ff4766", ground, { maxScale: 9.5, duration: 1.65, count: 3, opacity: 1 }),
        );
        this.addEffect(new SparkEffect(this.glowTexture, "#ff5c73", ground, { count: 34, speed: 5.2, duration: 1.7, size: 0.62 }));
        this.addEffect(
          new PillarEffect(this.pillarGeometry, "#ff4766", ground, { height: 8.5, width: 0.85, duration: 1.6, opacity: 0.38 }),
        );
      } else if (event.kind === "council") {
        this.addEffect(new RippleEffect(this.ringGeometry, "#c9b3ff", ground, { maxScale: 12.5, duration: 2.0, count: 3, opacity: 0.95 }));
        this.addEffect(new PillarEffect(this.pillarGeometry, "#d9ccff", ground, { height: 15, width: 1.3, duration: 2.4, opacity: 0.42 }));
        this.addEffect(new SparkEffect(this.glowTexture, COUNCIL_GEMINI_COLOR, ground, { count: 26, speed: 4.2, duration: 1.8, size: 0.6 }));
        this.addEffect(new SparkEffect(this.glowTexture, COUNCIL_ASTRA_COLOR, ground, { count: 26, speed: 4.2, duration: 1.9, size: 0.56 }));
      } else if (event.kind === "handoff") {
        this.addEffect(new RippleEffect(this.ringGeometry, color, ground, { maxScale: 6.8, duration: 1.3, count: 2, opacity: 0.82 }));
        this.addEffect(new SparkEffect(this.glowTexture, color, ground, { count: 16, speed: 2.6, duration: 1.5, size: 0.48 }));
      } else if (event.kind === "review") {
        this.addEffect(new RippleEffect(this.ringGeometry, color, ground, { maxScale: 6.5, duration: 1.3, count: 2, opacity: 0.8 }));
        this.addEffect(new PillarEffect(this.pillarGeometry, color, ground, { height: 7.5, width: 0.65, duration: 2.0, opacity: 0.3 }));
        this.addEffect(new SparkEffect(this.glowTexture, color, ground, { count: 14, speed: 2.4, duration: 1.5, size: 0.46 }));
      } else if (event.kind === "claimable" || event.kind === "submitted" || event.kind === "finding") {
        this.addEffect(new RippleEffect(this.ringGeometry, color, ground, { maxScale: 8.5, duration: 1.6, count: 2, opacity: 0.95 }));
        this.addEffect(
          new PillarEffect(this.pillarGeometry, color, ground, { height: 12, width: 0.95, duration: 2.3, opacity: 0.48 }),
        );
        this.addEffect(new SparkEffect(this.glowTexture, color, ground, { count: 30, speed: 4.4, duration: 1.8, size: 0.58 }));
      } else {
        this.addEffect(new RippleEffect(this.ringGeometry, color, ground, { maxScale: 5.4, duration: 1.15, count: 1, opacity: 0.6 }));
        this.addEffect(new SparkEffect(this.glowTexture, color, ground, { count: 10, speed: 2.2, duration: 1.15, size: 0.4 }));
      }
      if (event.target?.findingId != null) {
        this.sitePulse.set(event.target.findingId, { until: this.time + 2.8, strength: event.kind === "deadend" ? 1.0 : 0.8 });
      }
    }

    if (event.kind === "handoff") {
      // Ordinary coordinator <-> hunter talk: a thin telepathic link connects
      // them while their chat bubbles do the talking (no council energy orbs).
      if (isCoordinatorEvent) {
        const site = event.target?.findingId != null ? this.siteById.get(event.target.findingId) : null;
        const targetEntity = site ? this.hunters.get(site.hunterKey) : undefined;
        const origin = this.councilCrystalPosition.clone();
        if (targetEntity) {
          this.addChatBubble(event, true, targetEntity.group.position.clone(), targetEntity.key, 4.4);
          this.addTelepathicLink(
            "#c6dcff",
            () => targetEntity.group.position.clone().add(new THREE.Vector3(0, 0.35, 0)),
          );
        } else {
          const anchor = origin.clone().add(new THREE.Vector3(0, 2.6, 0));
          this.addChatBubble(event, true, anchor, null);
          const recipients = [...this.hunters.values()].filter((entity) => entity.group.visible);
          if (recipients.length) {
            this.addTelepathicLink(
              "#c6dcff",
              () => recipients[0].group.position.clone().add(new THREE.Vector3(0, 0.35, 0)),
            );
          }
        }
      } else if (hunterEntity) {
        this.addChatBubble(event, false, hunterEntity.group.position.clone(), event.hunterKey, 4.4);
        this.addTelepathicLink(
          "#ffe0a6",
          () => hunterEntity.group.position.clone().add(new THREE.Vector3(0, 0.35, 0)),
        );
      }
      return;
    }
    if (hunterEntity && event.kind === "review") {
      // Coordinator sends the two council energies (Gemini blue + Astra white) to the working hunter.
      this.emitCouncilEnergyTo(hunterEntity.group.position.clone());
    }

    if (isCoordinatorEvent) {
      anchor = this.councilCrystalPosition.clone();
      calloutOffsetY = 4.2;
    } else if (!anchor && hunterEntity) {
      anchor = hunterEntity.group.position.clone().add(new THREE.Vector3(0, 2.7, 0));
      calloutOffsetY = 0;
    }
    if (!anchor) return;
    const offsetY = isCoordinatorEvent ? calloutOffsetY : event.target?.kind === "hub" ? 6.8 : calloutOffsetY;
    // Routine scouting/hunting activity is already shown by the hunter tag,
    // thought bubble and 3D effects; keep callout cards for major outcomes only.
    const showCallout =
      event.kind === "deadend" ||
      event.kind === "claimable" ||
      event.kind === "submitted" ||
      event.kind === "finding";
    if (showCallout) this.addCallout(event, anchor, accent, offsetY);

    // Camera reacts to live events while the auto tour is running.
    if (this.mode === "auto") {
      const important =
        event.kind === "deadend" ||
        event.kind === "claimable" ||
        event.kind === "submitted" ||
        event.kind === "review" ||
        event.kind === "hunt" ||
        event.kind === "finding" ||
        event.kind === "council";
      const priority =
        event.kind === "deadend" ||
        event.kind === "claimable" ||
        event.kind === "submitted" ||
        event.kind === "council";
      const overrideAlive = this.directorOverride && this.time < this.directorOverride.start + this.directorOverride.duration;
      const sameHunter = this.directorOverride?.hunterKey && this.directorOverride.hunterKey === event.hunterKey;
      const canTake =
        !overrideAlive ||
        priority ||
        sameHunter ||
        this.time - (this.directorOverride?.start ?? 0) > 3.2;
      if (important && canTake && this.time - this.lastDirectorEventAt > (priority ? 0.7 : 2.6)) {
        const duration = priority ? 8.8 : 7.5;
        const basePoint = ground ? ground.clone() : anchor.clone();
        const radius = event.kind === "deadend" ? 13.6 : 14.6;
        const height = event.kind === "deadend" ? 7.7 : 8.2;
        const focusForYaw = new THREE.Vector3();
        const hunter = event.hunterKey ? this.hunters.get(event.hunterKey) : undefined;
        if (hunter) focusForYaw.copy(hunter.group.position);
        else focusForYaw.copy(basePoint);
        const preferred = event.kind === "council" ? 0.42 : this.currentFocusAngle(event.hunterKey, basePoint);
        this.directorOverride = {
          type: "event",
          hunterKey: event.hunterKey || undefined,
          point: event.target?.kind === "hub" ? undefined : basePoint,
          start: this.time,
          duration: event.kind === "council" ? 9.5 : duration,
          yaw0: this.safeYaw(preferred, radius, focusForYaw, event.hunterKey || undefined),
          radius: event.kind === "council" ? 18 : radius,
          height: event.kind === "council" ? 9.4 : height,
          speed: 0.1,
          direction: this.autoCycle % 2 === 0 ? 1 : -1,
          tight: true,
          kind: event.kind,
        };
        this.lastDirectorEventAt = this.time;
      }
    }
  }

  private currentFocusAngle(hunterKey: string | null | undefined, point: THREE.Vector3): number {
    const p = hunterKey ? this.hunters.get(hunterKey)?.group.position : undefined;
    const x = p?.x ?? point.x;
    const z = p?.z ?? point.z;
    return Math.atan2(x, z) + 0.58;
  }

  private safeYaw(
    preferred: number,
    radius: number,
    focus: THREE.Vector3,
    excludeKey?: string,
  ): number {
    const deltas = [0, 0.42, -0.42, 0.84, -0.84, 1.25, -1.25, 1.75, -1.75, 2.4, -2.4, Math.PI];
    let best = preferred;
    let bestScore = -Infinity;
    for (const delta of deltas) {
      const angle = preferred + delta;
      const cx = focus.x + Math.sin(angle) * radius;
      const cz = focus.z + Math.cos(angle) * radius;
      let minDist = 100;
      for (const [key, entity] of this.hunters) {
        if (key === excludeKey || !entity.group.visible) continue;
        const d = Math.hypot(cx - entity.group.position.x, cz - entity.group.position.z);
        if (d < minDist) minDist = d;
      }
      const score = Math.min(minDist, 18) - Math.abs(delta) * 2.4;
      if (score > bestScore) {
        bestScore = score;
        best = angle;
      }
    }
    return best;
  }

  private setModeState(mode: WorldMode, label: string): void {
    (this as { mode: WorldMode }).mode = mode;
    this.callbacks.onModeChange(mode, label);
  }

  private resetFlyGestures(): void {
    this.flyPointers.clear();
    this.flyPinchDist = 0;
    this.flyPinchAngle = 0;
    this.flyLooking = false;
    this.flyPanning = false;
  }

  private enterAuto(initial = false): void {
    this.controls.enabled = true;
    this.keys.clear();
    this.resetFlyGestures();
    this.directorOverride = null;
    this.focusHunterKey = null;
    this.autoCycle = initial ? -1 : this.autoCycle;
    const startShot: DirectorShot = {
      type: "wide",
      start: this.time,
      duration: initial ? 4.6 : 1,
      yaw0: 0.45,
      radius: 51,
      height: 37,
      speed: 0.025,
      direction: 1,
      tight: false,
    };
    this.currentShot = startShot;
    this.nextSwitchAt = this.time + startShot.duration;
    this.lastWideAt = this.time;
    this.setModeState("auto", "Auto tour");
  }

  setAuto(): void {
    this.enterAuto(false);
  }

  focusHunter(key: string): void {
    if (!this.hunters.has(key)) return;
    this.controls.enabled = true;
    this.keys.clear();
    this.resetFlyGestures();
    this.focusHunterKey = key;
    this.directorOverride = null;
    this.setModeState("focus", `Following ${this.hunters.get(key)?.data.short || "hunter"}`);
  }

  overview(): void {
    this.controls.enabled = true;
    this.keys.clear();
    this.resetFlyGestures();
    this.focusHunterKey = null;
    this.directorOverride = null;
    this.overviewStart = this.time;
    this.setModeState("overview", "Overview");
  }

  setPanelOpen(open: boolean): void {
    if (this.panelOpen === open) return;
    this.panelOpen = open;
    this.updateSize();
  }

  enterFly(): void {
    if (this.mode === "fly") return;
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.flyYaw = Math.atan2(-dir.x, -dir.z);
    this.flyPitch = Math.asin(clamp(dir.y, -1, 1));
    this.controls.enabled = false;
    this.directorOverride = null;
    this.focusHunterKey = null;
    this.resetFlyGestures();
    this.camera.rotation.order = "YXZ";
    this.setModeState("fly", "Free cam");
  }

  exitFly(): void {
    if (this.mode !== "fly") return;
    this.controls.enabled = true;
    this.keys.clear();
    this.resetFlyGestures();
    this.enterAuto(false);
  }

  private clampFlyPosition(): void {
    const floor = terrainHeight(this.camera.position.x, this.camera.position.z) + 1.1;
    if (this.camera.position.y < floor) this.camera.position.y = floor;
    const dist = Math.hypot(this.camera.position.x, this.camera.position.z);
    if (dist > 128) {
      const scale = 128 / dist;
      this.camera.position.x *= scale;
      this.camera.position.z *= scale;
    }
    this.camera.position.y = Math.min(95, this.camera.position.y);
  }

  private panFlyCamera(dx: number, dy: number): void {
    this.camera.rotation.set(this.flyPitch, this.flyYaw, 0, "YXZ");
    this.camera.updateMatrixWorld();
    this._flyRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    this._flyCamUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const scale = clamp(this.flySpeed * 0.0035, 0.02, 0.11);
    this.camera.position.addScaledVector(this._flyRight, -dx * scale);
    this.camera.position.addScaledVector(this._flyCamUp, dy * scale);
    this.clampFlyPosition();
  }

  private dollyFlyCamera(amount: number): void {
    this.camera.rotation.set(this.flyPitch, this.flyYaw, 0, "YXZ");
    this.camera.getWorldDirection(this._flyForward);
    this.camera.position.addScaledVector(this._flyForward, amount);
    this.clampFlyPosition();
  }

  private updateFlyCamera(dt: number): void {
    this.camera.rotation.set(this.flyPitch, this.flyYaw, 0, "YXZ");
    const forward = this.camera.getWorldDirection(this._flyForward);
    const right = this._flyRight.crossVectors(forward, this._flyUp).normalize();
    const move = this._flyMove.set(0, 0, 0);
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) move.add(forward);
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) move.sub(forward);
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) move.add(right);
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) move.sub(right);
    if (this.keys.has("KeyE") || this.keys.has("Space")) move.y += 1;
    if (this.keys.has("KeyQ")) move.y -= 1;
    if (move.lengthSq() > 0) {
      move.normalize();
      const boost = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
      const speed = this.flySpeed * (boost ? 2.6 : 1);
      this.camera.position.addScaledVector(move, speed * dt);
    }
    this.clampFlyPosition();
    this.camera.rotation.set(this.flyPitch, this.flyYaw, 0, "YXZ");
  }

  private pickAutoShot(): void {
    this.autoCycle += 1;
    const active = this.staticHunters.filter(
      (hunter) => this.snapshot?.hunters.find((h) => h.key === hunter.key)?.status === "running",
    );
    const pool = active.length ? active : this.staticHunters;
    const shouldWide = pool.length === 0 || (this.autoCycle > 0 && this.autoCycle % 4 === 3) || this.time - this.lastWideAt > 38;
    if (shouldWide) {
      const rng = mulberry32(hashString(`wide:${this.autoCycle}`));
      this.currentShot = {
        type: "wide",
        start: this.time,
        duration: 8.5,
        yaw0: this.time * 0.05 + rng() * 0.8,
        radius: 52 + rng() * 4,
        height: 36 + rng() * 4,
        speed: 0.026 + rng() * 0.011,
        direction: 1,
        tight: false,
      };
      this.lastWideAt = this.time;
      this.nextSwitchAt = this.time + this.currentShot.duration;
      return;
    }
    const hunter = pool[((this.autoCycle % pool.length) + pool.length) % pool.length];
    const rng = mulberry32(hashString(`shot:${hunter.key}:${this.autoCycle}:${Math.floor(this.time / 40)}`));
    const entity = this.hunters.get(hunter.key);
    const pos = entity?.group.position ?? new THREE.Vector3();
    const radius = 15.6 + rng() * 2.6;
    const height = 8.8 + rng() * 1.7;
    const preferred = Math.atan2(pos.x, pos.z) + 0.55 + (rng() - 0.5) * 0.45;
    const angle = this.safeYaw(preferred, radius, pos, hunter.key);
    this.currentShot = {
      type: "hunter",
      hunterKey: hunter.key,
      start: this.time,
      duration: 10.0 + rng() * 1.6,
      yaw0: angle,
      radius,
      height,
      speed: 0.065 + rng() * 0.04,
      direction: this.autoCycle % 2 === 0 ? 1 : -1,
      tight: false,
    };
    this.nextSwitchAt = this.time + this.currentShot.duration;
  }

  private shotFocus(
    out: THREE.Vector3,
    hunterKey?: string,
    point?: THREE.Vector3,
    type?: string,
  ): THREE.Vector3 {
    if (hunterKey) {
      const entity = this.hunters.get(hunterKey);
      if (entity) {
        out.copy(entity.group.position);
        out.y -= type === "event" ? 0.35 : 0.95;
        return out;
      }
    }
    if (point) {
      out.copy(point);
      out.y += 0.9;
      return out;
    }
    out.set(0, 1.6, 0);
    return out;
  }

  private updateAutoCamera(dt: number): void {
    const override = this.directorOverride;
    const overrideAlive = override && this.time < override.start + override.duration;
    if (override && !overrideAlive) this.directorOverride = null;
    if (!overrideAlive) {
      if (!this.currentShot || this.time >= this.nextSwitchAt) {
        this.pickAutoShot();
      }
    }
    const shot = overrideAlive && override ? override : this.currentShot;
    if (!shot) return;
    const focus = this._v2;
    if (shot.type === "wide") focus.set(0, 1.8, 0);
    else this.shotFocus(focus, shot.hunterKey, shot.point, shot.type);
    const elapsed = this.time - shot.start;
    const angle =
      shot.type === "wide"
        ? shot.yaw0 + elapsed * shot.speed
        : shot.yaw0 + elapsed * shot.speed * shot.direction;
    const desiredPos = this._v1;
    desiredPos.set(
      focus.x + Math.sin(angle) * shot.radius,
      focus.y + shot.height,
      focus.z + Math.cos(angle) * shot.radius,
    );
    const k = 1 - Math.exp(-dt * (shot.type === "wide" ? 1.55 : 1.85));
    this.camera.position.lerp(desiredPos, k);
    this.controls.target.lerp(focus, 1 - Math.exp(-dt * 2.5));
    this.controls.update();
  }

  private updateOverviewCamera(dt: number): void {
    const elapsed = this.time - this.overviewStart;
    const angle = 0.45 + elapsed * 0.035;
    const target = this._v2.set(0, 1.2, 0);
    const desired = this._v1.set(Math.sin(angle) * 58, 42, Math.cos(angle) * 58);
    const k = 1 - Math.exp(-dt * 1.7);
    this.camera.position.lerp(desired, k);
    this.controls.target.lerp(target, 1 - Math.exp(-dt * 2.3));
    this.controls.update();
  }

  private updateFocusCamera(dt: number): void {
    const entity = this.focusHunterKey ? this.hunters.get(this.focusHunterKey) : null;
    if (!entity) {
      this.setModeState("free", "Free camera");
      return;
    }
    const desiredTarget = this._v2.copy(entity.group.position);
    desiredTarget.y -= 0.9;
    const offset = this._v1.copy(this.camera.position).sub(this.controls.target);
    const horiz = Math.hypot(offset.x, offset.z) || 1;
    const targetHoriz = 15.0;
    const targetHeight = 8.6;
    const k = 1 - Math.exp(-dt * 2.2);
    const scaleXZ = 1 + (targetHoriz / horiz - 1) * k;
    offset.x *= scaleXZ;
    offset.z *= scaleXZ;
    offset.y += (targetHeight - offset.y) * k;
    this.controls.target.lerp(desiredTarget, 1 - Math.exp(-dt * 5.5));
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }

  private updateCamera(dt: number): void {
    if (this.mode === "auto") this.updateAutoCamera(dt);
    else if (this.mode === "overview") this.updateOverviewCamera(dt);
    else if (this.mode === "focus") this.updateFocusCamera(dt);
    else if (this.mode === "fly") this.updateFlyCamera(dt);
    else this.controls.update();
  }

  private processEffects(dt: number): void {
    for (let i = this.effects.length - 1; i >= 0; i -= 1) {
      const effect = this.effects[i];
      const alive = effect.update(dt, this.time);
      if (!alive) {
        this.effectsRoot.remove(effect.object);
        effect.dispose();
        this.effects.splice(i, 1);
      }
    }
  }

  private animateCouncil(dt: number): void {
    const targetPulse = this.councilActive ? 1 : 0;
    this.councilPulse += (targetPulse - this.councilPulse) * (1 - Math.exp(-dt * 2.6));
    const targetActivity =
      this.coordinatorData?.status === "running" ? 1 : this.coordinatorData ? 0.35 : 0.15;
    this.coordinatorActivity += (targetActivity - this.coordinatorActivity) * (1 - Math.exp(-dt * 2));
    const pulse = this.councilPulse;
    const activity = this.coordinatorActivity;

    this.councilCrystal.rotation.y += dt * (0.28 + activity * 0.45 + pulse * 0.85);
    this.councilCrystal.position.y = 6.4 + Math.sin(this.time * 1.2) * 0.16;
    this.councilCrystalPosition.set(0, this.councilGroup.position.y + this.councilCrystal.position.y, 0);
    this.councilRings[0].rotation.x += dt * (0.4 + activity * 0.35 + pulse * 0.9);
    this.councilRings[0].rotation.y += dt * (0.35 + pulse * 0.6);
    this.councilRings[1].rotation.y -= dt * (0.3 + activity * 0.2 + pulse * 0.7);
    this.councilRings[1].rotation.z += dt * 0.25;
    this.councilRings[2].rotation.x += dt * 0.22;
    this.councilRings[2].rotation.z -= dt * (0.25 + pulse * 0.5);
    this.councilCoreMaterial.emissiveIntensity =
      0.82 + activity * 0.34 + pulse * 0.7 + Math.sin(this.time * 2.4) * 0.07;
    this.councilBeamMaterial.uniforms.uOpacity.value = 0.15 + activity * 0.08 + pulse * 0.18;
    this.councilLight.intensity = 18 + activity * 8 + pulse * 24;

    // Two council energy orbs — Gemini blue and Astra white — orbit the coordinator.
    this.orbEmitFlash = Math.max(0, this.orbEmitFlash - dt * 1.8);
    this.councilOrbsGroup.visible = pulse > 0.015;
    for (const orb of this.councilOrbs) {
      const angle = this.time * orb.speed * (1 + pulse * 0.55) + orb.phase;
      const x = Math.cos(angle) * orb.radius;
      const z = Math.sin(angle) * orb.radius * Math.cos(orb.tilt);
      const y = Math.sin(angle) * orb.radius * Math.sin(orb.tilt) + Math.sin(this.time * 1.6 + orb.phase) * 0.26;
      orb.group.position.set(x, y, z);
      orb.group.scale.setScalar((0.35 + 0.65 * pulse) * (1 + this.orbEmitFlash * 0.14));
      orb.meshMaterial.opacity = clamp(0.92 * pulse + this.orbEmitFlash * 0.08, 0, 1);
      orb.glowMaterial.opacity = clamp(0.74 * pulse + this.orbEmitFlash * 0.22, 0, 1);
      orb.ringMaterial.opacity = clamp(0.55 * pulse + this.orbEmitFlash * 0.22, 0, 1);
      orb.group.rotation.y += dt * 1.2;
    }

    // While hunters are executing the council process, the coordinator sends
    // small Gemini-blue + Astra-white energy orbs out to them.
    this.orbEmitTimer -= dt;
    if (pulse > 0.3) {
      const recipients = [...this.hunters.values()].filter(
        (entity) =>
          entity.phase === "review" ||
          (entity.data.activeSubagents || []).some((subagent) => subagent.kind === "review"),
      );
      if (recipients.length && this.orbEmitTimer <= 0) {
        for (const entity of recipients.slice(0, 4)) {
          this.emitCouncilEnergyTo(entity.group.position.clone());
        }
        this.orbEmitTimer = 1.2 + Math.random() * 0.35;
      }
    } else {
      this.orbEmitTimer = 0;
    }
  }

  private animateSites(dt: number): void {
    for (const view of this.siteViews.values()) {
      const t = this.time + view.phase;
      view.pivot.rotation.y += dt * (view.site.status === "to_review" ? 0.7 : 0.35);
      if (view.content) {
        if (view.site.status === "submitted") {
          view.content.rotation.y += dt * 0.15;
          const haloPivot = view.content.userData.spin as THREE.Group | undefined;
          if (haloPivot) haloPivot.rotation.y += dt * 0.85;
        } else {
          view.content.position.y = view.contentBaseY + Math.sin(t * 1.85) * 0.1;
          view.content.rotation.y += dt * 0.42;
          const baseScale = view.site.status === "claimable" ? 0.92 : 0.86;
          const pulse = baseScale + Math.sin(t * (view.site.status === "to_review" ? 2.6 : 1.8)) * 0.04;
          view.content.scale.setScalar(pulse);
        }
      }
      const pulse = this.sitePulse.get(view.site.id);
      let boost = 0;
      if (pulse) {
        if (this.time > pulse.until) {
          this.sitePulse.delete(view.site.id);
        } else {
          boost = Math.max(0, (pulse.until - this.time) / 2.8) * pulse.strength;
        }
      }
      const baseOpacity = view.site.status === "non-claimable" ? 0.42 : 0.68;
      view.ringMaterial.opacity = clamp(baseOpacity + Math.sin(t * 2.3) * 0.13 + boost * 0.55, 0.15, 1);
      const baseScale = 1 + Math.sin(t * 1.9) * 0.045 + boost * 0.35;
      view.ring.scale.setScalar(baseScale);
      if (view.label) view.label.position.y = view.labelY + Math.sin(t * 1.4) * 0.07;
    }
    if (this.smokeMaterial) this.smokeMaterial.uniforms.uTime.value = this.time;
  }

  private projectToScreen(world: THREE.Vector3, out: { x: number; y: number; visible: boolean }): void {
    this._v1.copy(world).project(this.camera);
    out.x = (this._v1.x * 0.5 + 0.5) * this.width;
    out.y = (-this._v1.y * 0.5 + 0.5) * this.height;
    out.visible = this._v1.z > -1 && this._v1.z < 1;
  }

  private labelPos = { x: 0, y: 0, visible: false };
  private width = window.innerWidth;
  private height = window.innerHeight;

  private updateOverlay(): void {
    const desktop = this.width >= 900;
    const safeRight = desktop ? this.width - (this.panelOpen ? 370 : 24) : this.width - 8;
    const headerRight = desktop ? 350 : 240;
    const headerBottom = desktop ? 150 : 125;
    const drawLabel = (
      element: HTMLElement,
      rawX: number,
      rawY: number,
      visible: boolean,
      marginX: number,
      marginY: number,
    ) => {
      const inHeader = rawX < headerRight && rawY < headerBottom;
      const inPanel = desktop && this.panelOpen && rawX > safeRight - marginX * 0.4;
      const inEdge = rawY < marginY || rawY > this.height - marginY * 0.6;
      const show = visible && !inHeader && !inPanel && !inEdge && rawX > marginX * 0.5;
      element.style.opacity = show ? "1" : "0";
      if (show) {
        element.style.transform = `translate(${rawX.toFixed(1)}px, ${rawY.toFixed(1)}px) translate(-50%, -100%)`;
      }
    };
    // Keep thoughts to one relevant hunter at a time so the view stays readable.
    const overrideAlive =
      this.directorOverride && this.time < this.directorOverride.start + this.directorOverride.duration;
    const activeShot = overrideAlive ? this.directorOverride : this.currentShot;
    let thoughtKey = this.focusHunterKey || activeShot?.hunterKey || null;
    if (!thoughtKey && (this.mode === "free" || this.mode === "fly")) {
      let bestDist = 25;
      for (const [key, entity] of this.hunters) {
        if (!entity.group.visible) continue;
        const dist = this.camera.position.distanceTo(entity.group.position);
        if (dist < bestDist) {
          bestDist = dist;
          thoughtKey = key;
        }
      }
    }
    for (const [key, entity] of this.hunters) {
      const focused = key === thoughtKey;
      entity.labelElement.classList.toggle("focused", focused);
      const pos = this._v2.copy(entity.group.position);
      pos.y += 1.75;
      this.projectToScreen(pos, this.labelPos);
      drawLabel(entity.labelElement, this.labelPos.x, this.labelPos.y, entity.group.visible && this.labelPos.visible, 70, 22);
      const thoughtPos = this._v2.copy(entity.group.position);
      thoughtPos.y += 2.75;
      this.projectToScreen(thoughtPos, this.labelPos);
      const hasThought = Boolean(entity.thoughtElement.textContent);
      drawLabel(
        entity.thoughtElement,
        this.labelPos.x,
        this.labelPos.y,
        entity.group.visible && this.labelPos.visible && hasThought && focused,
        105,
        54,
      );
    }

    // Coordinator live label above the central construct.
    const hubPos = this._v2.copy(this.councilCrystalPosition);
    hubPos.y += 3.5;
    this.projectToScreen(hubPos, this.labelPos);
    drawLabel(this.councilLabel, this.labelPos.x, this.labelPos.y, this.labelPos.visible, 120, 86);

    // Council orb tags (Gemini blue / Astra white), visible only while convened.
    for (const orb of this.councilOrbs) {
      orb.group.getWorldPosition(this._orbVec);
      this._orbVec.y += 0.85;
      this.projectToScreen(this._orbVec, this.labelPos);
      const showOrb =
        this.councilPulse > 0.25 &&
        this.councilOrbsGroup.visible &&
        this.labelPos.visible &&
        !(this.labelPos.x < headerRight && this.labelPos.y < headerBottom) &&
        !(desktop && this.panelOpen && this.labelPos.x > safeRight - 40) &&
        this.labelPos.y > 18;
      orb.label.style.opacity = showOrb ? (clamp(this.councilPulse, 0, 1) * 0.95).toFixed(2) : "0";
      if (showOrb) {
        orb.label.style.transform = `translate(${this.labelPos.x.toFixed(1)}px, ${this.labelPos.y.toFixed(1)}px) translate(-50%, -100%)`;
      }
    }

    for (let i = this.callouts.length - 1; i >= 0; i -= 1) {
      const callout = this.callouts[i];
      if (this.time > callout.expires) {
        callout.element.classList.remove("show");
        const element = callout.element;
        setTimeout(() => element.remove(), 320);
        this.callouts.splice(i, 1);
        continue;
      }
      this._v2.copy(callout.anchor);
      this._v2.y += callout.offsetY;
      this.projectToScreen(this._v2, this.labelPos);
      if (!this.labelPos.visible) {
        callout.element.style.opacity = "0";
      } else {
        const minX = callout.halfWidth + 12;
        const maxX = Math.max(minX, safeRight - callout.halfWidth);
        const x = clamp(this.labelPos.x, minX, maxX);
        const y = clamp(
          this.labelPos.y,
          x < headerRight + callout.halfWidth * 0.4 ? headerBottom + 72 : 108,
          this.height - 26,
        );
        callout.element.style.visibility = "visible";
        callout.element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      }
    }

    for (let i = this.chatBubbles.length - 1; i >= 0; i -= 1) {
      const bubble = this.chatBubbles[i];
      if (this.time > bubble.expires) {
        bubble.element.classList.remove("show");
        const element = bubble.element;
        setTimeout(() => element.remove(), 340);
        this.chatBubbles.splice(i, 1);
        continue;
      }
      let visible = false;
      if (bubble.followKey) {
        const entity = this.hunters.get(bubble.followKey);
        if (entity && entity.group.visible) {
          this._zoneVec.copy(entity.group.position);
          this._zoneVec.y += bubble.followOffset;
          this.projectToScreen(this._zoneVec, this.labelPos);
          visible = this.labelPos.visible;
        }
      } else {
        this.projectToScreen(bubble.anchor, this.labelPos);
        visible = this.labelPos.visible;
      }
      if (!visible) {
        bubble.element.style.opacity = "0";
      } else {
        bubble.element.style.opacity = "1";
        const minX = bubble.halfWidth + 12;
        const maxX = Math.max(minX, safeRight - bubble.halfWidth);
        const x = clamp(this.labelPos.x, minX, maxX);
        const y = clamp(
          this.labelPos.y,
          x < headerRight + bubble.halfWidth * 0.4 ? headerBottom + 104 : 124,
          this.height - 26,
        );
        bubble.element.style.visibility = "visible";
        bubble.element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      }
    }
  }

  private updateTerrainUniforms(): void {
    this.terrainMaterial.uniforms.uTime.value = this.time;
    this.waterMaterial.uniforms.uTime.value = this.time;
    this.dustMaterial.uniforms.uTime.value = this.time;
    for (const view of this.zoneViews) {
      if (view.material.uniforms.uTime) view.material.uniforms.uTime.value = this.time;
      // Keep ground-painted labels upright for the current camera without floating them.
      view.labelGroup.rotation.y = Math.atan2(
        this.camera.position.x - view.labelGroup.position.x,
        this.camera.position.z - view.labelGroup.position.z,
      );
    }
    const arr = this.terrainMaterial.uniforms.uHunters.value as THREE.Vector4[];
    for (let i = 0; i < 4; i += 1) {
      const hunter = this.staticHunters[i];
      const entity = hunter ? this.hunters.get(hunter.key) : undefined;
      if (!entity) {
        arr[i].set(0, 0, 0, 0);
        continue;
      }
      const phase = entity.phase;
      const intensity = phase === "idle" ? 0.35 : phase === "deadend" ? 0.4 : phase === "review" ? 0.9 : 1.25;
      const wave = phase === "idle" ? 0.2 : phase === "hunting" ? 1.35 : 1;
      arr[i].set(entity.group.position.x, entity.group.position.z, intensity, wave);
    }
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = clamp((now - this.last) / 1000, 0, 0.2);
    this.last = now;
    this.time += dt;

    this.processEffects(dt);
    this.animateCouncil(dt);
    this.animateSites(dt);
    for (const entity of this.hunters.values()) {
      entity.update(dt, this.time, this.councilCrystalPosition);
    }
    this.updateTerrainUniforms();
    this.updateCamera(dt);
    this.updateOverlay();
    if (this.lite) this.renderer.render(this.scene, this.camera);
    else this.composer.render();
  };

  private bindEvents(): void {
    window.addEventListener("resize", this.onResize);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerUp);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("contextmenu", this.onContextMenu);
  }

  private onResize = (): void => {
    this.updateSize();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (this.mode !== "fly") return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    const handled = new Set([
      "KeyW",
      "KeyA",
      "KeyS",
      "KeyD",
      "KeyQ",
      "KeyE",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Space",
      "ShiftLeft",
      "ShiftRight",
    ]);
    if (!handled.has(event.code)) return;
    this.keys.add(event.code);
    if (event.code === "Space" || event.code.startsWith("Arrow")) event.preventDefault();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private onWheel = (event: WheelEvent): void => {
    if (this.mode !== "fly") return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? this.height : 1;
    const amount = clamp(-event.deltaY * unit * 0.02, -14, 14);
    if (amount !== 0) this.dollyFlyCamera(amount);
  };

  private onContextMenu = (event: MouseEvent): void => {
    if (this.mode === "fly") event.preventDefault();
  };

  private updateSize(): void {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    const aspect = this.width / Math.max(1, this.height);
    this.camera.aspect = aspect;
    if (this.width >= 900 && this.panelOpen) {
      // Leave breathing room for the side panel by nudging the optical centre left.
      const shift = 176;
      this.camera.setViewOffset(this.width + shift * 2, this.height, shift * 2, 0, this.width, this.height);
    } else {
      this.camera.clearViewOffset();
    }
    this.camera.updateProjectionMatrix();
    if (this.planet) {
      this.planet.position.x = aspect < 0.9 ? -28 : -54;
      this.planet.position.y = aspect < 0.9 ? 26 : 25;
    }
    const ratio = this.lite ? 1 : Math.min(window.devicePixelRatio || 1, this.width < 800 ? 1.4 : 1.75);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(this.width, this.height);
    this.bloomPass.setSize(this.width, this.height);
  }

  private updatePointer(event: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickSiteAt(event: PointerEvent): Site | null {
    if (!this.siteHits.length) return null;
    this.updatePointer(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.siteHits, false);
    if (!hits.length) return null;
    const siteId = hits[0].object.userData.siteId as number | undefined;
    if (siteId == null) return null;
    return this.siteById.get(siteId) || null;
  }

  private syncFlyPinch(): void {
    const points = [...this.flyPointers.values()];
    if (points.length < 2) {
      this.flyPinchDist = 0;
      this.flyPinchAngle = 0;
      return;
    }
    const [a, b] = points;
    this.flyPinchDist = Math.hypot(b.x - a.x, b.y - a.y);
    this.flyPinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.flyPinchAngle = Math.atan2(b.y - a.y, b.x - a.x);
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (this.mode === "fly") {
      event.preventDefault();
      const pointerType = event.pointerType || "mouse";
      this.flyPointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        type: pointerType,
      });
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best-effort.
      }
      this.canvas.style.cursor = "grabbing";
      if (this.flyPointers.size === 1) {
        const touch = pointerType === "touch" || pointerType === "pen";
        // Touch: one finger pans. Mouse: left-drag rotates, right/shift-drag pans.
        this.flyPanning = touch || event.button === 2 || event.shiftKey;
        this.flyLooking = !this.flyPanning;
        this.flyLast = { x: event.clientX, y: event.clientY };
      } else {
        this.flyLooking = false;
        this.flyPanning = false;
        this.syncFlyPinch();
      }
      return;
    }
    this.pointerDown = { x: event.clientX, y: event.clientY };
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (this.mode === "fly") {
      this.flyPointers.delete(event.pointerId);
      try {
        this.canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Pointer capture may already be released.
      }
      if (this.flyPointers.size === 1) {
        const remaining = [...this.flyPointers.values()][0];
        this.flyLast = { x: remaining.x, y: remaining.y };
        const touch = remaining.type === "touch" || remaining.type === "pen";
        this.flyPanning = touch;
        this.flyLooking = !touch;
        this.flyPinchDist = 0;
        this.flyPinchAngle = 0;
      } else if (this.flyPointers.size === 0) {
        this.flyLooking = false;
        this.flyPanning = false;
        this.flyPinchDist = 0;
        this.flyPinchAngle = 0;
      }
      this.canvas.style.cursor = this.flyPointers.size ? "grabbing" : "crosshair";
      return;
    }
    const moved = Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y);
    if (moved > 6 || event.button !== 0) return;
    const site = this.pickSiteAt(event);
    if (site) this.callbacks.onSelectSite(site);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.mode === "fly") {
      const pointer = this.flyPointers.get(event.pointerId);
      if (!pointer) {
        this.canvas.style.cursor = "crosshair";
        return;
      }
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (this.flyPointers.size >= 2) {
        const points = [...this.flyPointers.values()];
        const [a, b] = points;
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (this.flyPinchDist > 0) {
          // Two-finger gesture: pinch to zoom, twist/move to rotate.
          const zoom = (dist - this.flyPinchDist) * clamp(this.flySpeed * 0.0045, 0.02, 0.09);
          if (Math.abs(zoom) > 0.005) this.dollyFlyCamera(zoom);
          const twist = shortestAngle(this.flyPinchAngle, angle);
          if (Math.abs(twist) > 0.0005) this.flyYaw -= twist * 1.05;
          const dx = mid.x - this.flyPinchMid.x;
          const dy = mid.y - this.flyPinchMid.y;
          if (dx !== 0) this.flyYaw -= dx * 0.003;
          if (dy !== 0) this.flyPitch = clamp(this.flyPitch - dy * 0.003, -1.45, 1.45);
        }
        this.flyPinchDist = dist;
        this.flyPinchAngle = angle;
        this.flyPinchMid = mid;
        this.canvas.style.cursor = "grabbing";
        return;
      }
      const dx = event.clientX - this.flyLast.x;
      const dy = event.clientY - this.flyLast.y;
      this.flyLast = { x: event.clientX, y: event.clientY };
      if (this.flyPanning) {
        this.panFlyCamera(dx, dy);
      } else if (this.flyLooking) {
        this.flyYaw -= dx * 0.0032;
        this.flyPitch = clamp(this.flyPitch - dy * 0.0032, -1.45, 1.45);
      }
      this.canvas.style.cursor = "grabbing";
      return;
    }
    const site = this.pickSiteAt(event);
    this.canvas.style.cursor = site ? "pointer" : "grab";
  };

  private onPointerLeave = (): void => {
    if (this.mode === "fly") {
      if (!this.flyPointers.size) this.canvas.style.cursor = "crosshair";
      return;
    }
    this.canvas.style.cursor = "grab";
  };

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("contextmenu", this.onContextMenu);
    for (const callout of this.callouts) callout.element.remove();
    for (const bubble of this.chatBubbles) bubble.element.remove();
    this.clearZones();
    for (const orb of this.councilOrbs) orb.label.remove();
    this.councilLabel?.remove();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
