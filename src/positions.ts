import type { Site, Target } from "./types";

export const WORLD_RADIUS = 60;
export const ARCHIVE_RADIUS_MIN = 35;
export const ARCHIVE_RADIUS_MAX = 45;
export const SECTOR_CENTERS_DEG = [-135, -45, 45, 135];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function hashString(value: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}

export function fbm(x: number, z: number, octaves = 4): number {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += amp * valueNoise(x * freq, z * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/** Height of the hunt landscape at a world x/z coordinate. Shared by rendering and placement. */
export function terrainHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const broad = fbm(x * 0.042 + 13.7, z * 0.042 - 4.2, 4);
  const detail = fbm(x * 0.135 - 2.1, z * 0.135 + 8.6, 3);
  const island = smoothstep(54, 30, r);
  let h = -4.8 + island * (7.1 + broad * 2.45 + detail * 0.85);
  // Carve a level council plaza at the centre.
  const plaza = smoothstep(9.8, 3.4, r);
  h = lerp(h, 1.15, plaza);
  return h;
}

export interface XZ {
  x: number;
  z: number;
}

export function sectorCenterAngle(index: number): number {
  const deg = SECTOR_CENTERS_DEG[((index % 4) + 4) % 4];
  return (deg * Math.PI) / 180;
}

export function sectorPoint(
  hunterIndex: number,
  key: string,
  { minR = 10.5, maxR = 30.5, spreadDeg = 35 } = {},
): XZ {
  const rng = mulberry32(hashString(`${hunterIndex}:${key}`));
  const center = sectorCenterAngle(hunterIndex);
  const spread = (spreadDeg * Math.PI) / 180;
  const angle = center + (rng() * 2 - 1) * spread;
  const radius = minR + Math.sqrt(rng()) * (maxR - minR);
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius };
}

export function sectorHome(hunterIndex: number): XZ {
  const center = sectorCenterAngle(hunterIndex);
  const radius = 22;
  return { x: Math.sin(center) * radius, z: Math.cos(center) * radius };
}

export function zonePoint(centerDeg: number, radius: number): XZ {
  const angle = (centerDeg * Math.PI) / 180;
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius };
}

export function archivePoint(id: number, program: string): XZ {
  const cluster = mulberry32(hashString(`program:${program.toLowerCase()}`));
  const baseAngle = cluster() * Math.PI * 2;
  const rng = mulberry32(hashString(`archive:${id}`));
  const angle = baseAngle + (rng() * 2 - 1) * 0.42;
  const radius = ARCHIVE_RADIUS_MIN + rng() * (ARCHIVE_RADIUS_MAX - ARCHIVE_RADIUS_MIN);
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius };
}

export function sitePoint(site: Site, hunterIndex: number): XZ {
  if (site.archive || hunterIndex < 0) return archivePoint(site.id, site.program);
  return sectorPoint(hunterIndex, `site:${site.id}`, { minR: 14.5, maxR: 31.2, spreadDeg: 36 });
}

export function targetPoint(
  target: Target,
  hunterIndex: number,
  siteById: Map<number, Site>,
): XZ | null {
  if (!target) return null;
  if (target.kind === "hub") return { x: 0, z: 0 };
  if (target.kind === "finding" && target.findingId != null) {
    const site = siteById.get(target.findingId);
    if (site) return sitePoint(site, hunterIndex);
  }
  if (hunterIndex < 0) return null;
  return sectorPoint(hunterIndex, `target:${target.key}`, { minR: 14.5, maxR: 30.4, spreadDeg: 38 });
}

export function formatTimeShort(ts: string | null | undefined): string {
  if (!ts) return "";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function relativeAge(ts: string | null | undefined, now = Date.now()): string {
  if (!ts) return "";
  const ms = now - Date.parse(ts);
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}
