import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ---------- Paintable regions ----------
// Meshes are classified by walking ancestor node names (nearest first).
// GLTFLoader sanitizes names (spaces -> underscores), so matching runs on a
// normalized form.
type RegionId = 'body' | 'lower' | 'upper' | 'hips' | 'ears';

interface Region {
  id: RegionId;
  label: string;
  material: THREE.MeshPhysicalMaterial;
}

const REGION_DEFS: { id: RegionId; label: string }[] = [
  { id: 'body', label: 'Body shell' },
  { id: 'upper', label: 'Upper legs' },
  { id: 'lower', label: 'Lower legs' },
  { id: 'hips', label: 'Hips' },
  { id: 'ears', label: 'Ears' },
];
const REGION_ORDER: RegionId[] = ['body', 'upper', 'lower', 'hips', 'ears'];

function normalizeName(name: string): string {
  return name.replace(/[_\s]+/g, ' ').toLowerCase().trim();
}

// Returns the region for a mesh given its ancestor names (nearest first),
// or null for hardware/electronics that keep their factory look.
function classify(chain: string[]): RegionId | null {
  for (const raw of chain) {
    const n = normalizeName(raw);
    // Fastener catalog numbers (McMaster) — NOT a generic /screw/ match, which
    // would wrongly catch assemblies named "... - 10mm Screws - ..."
    if (/92095a|91292a/.test(n)) return null;
    if (n.startsWith('ear') || n.startsWith('occurrence of ear')) return 'ears';
    if (/lower leg/.test(n)) return 'lower';
    if (/upper leg/.test(n)) return 'upper';
    if (/abduction bracket/.test(n)) return 'hips';
    if (n.startsWith('occurrence of body v7')) return 'body';
    if (n.includes('strap')) return null;
    // The tray SOLID is printed (paint with body); the tray ASSEMBLY holds the
    // Pi/PCBs/display, which must keep their factory look. Assembly instance
    // nodes carry a "<n>" suffix; the solid's own nodes don't.
    if (n.includes('electronics tray')) return n.includes('<') ? null : 'body';
    if (/top tray|cable clamp|back clamp|battery dock/.test(n)) return 'body';
  }
  return null;
}

// ---------- Filament palette (Bambu Lab PETG) ----------
// Basic hexes are Bambu's official Filament Hex Code Table values; Translucent
// hexes are the store swatches. Swatches display the official hex; the 3D
// material applies photo-compensation (see materialColorFor).
interface Filament {
  name: string;
  hex: string;
  translucent?: boolean;
}
// Series names appear only in the build sheet (bill-of-materials context),
// not in the tool's UI chrome — sourcing info, not branding.
const SERIES_BASIC = 'Bambu PETG Basic';
const SERIES_TRANSLUCENT = 'Bambu PETG Translucent';
const seriesOf = (f: Filament) => (f.translucent ? SERIES_TRANSLUCENT : SERIES_BASIC);
const FILAMENTS: Filament[] = [
  // PETG Basic
  { name: 'White', hex: '#ffffff' },
  { name: 'Dark Beige', hex: '#dbc8b6' },
  { name: 'Gray', hex: '#7f7e83' },
  { name: 'Black', hex: '#000000' },
  { name: 'Red', hex: '#d6001c' },
  { name: 'Orange', hex: '#ff671f' },
  { name: 'Yellow', hex: '#fce300' },
  { name: 'Green', hex: '#009639' },
  { name: 'Pine Green', hex: '#034638' },
  { name: 'Navy Blue', hex: '#0086d6' },
  { name: 'Reflex Blue', hex: '#001489' },
  { name: 'Misty Blue', hex: '#688197' },
  { name: 'Dark Brown', hex: '#4f2c1d' },
  // PETG Translucent
  { name: 'Translucent Clear', hex: '#f4f4f2', translucent: true },
  { name: 'Translucent Gray', hex: '#8e8e8e', translucent: true },
  { name: 'Translucent Light Blue', hex: '#61b0ff', translucent: true },
  { name: 'Translucent Teal', hex: '#77edd7', translucent: true },
  { name: 'Translucent Olive', hex: '#748c45', translucent: true },
  { name: 'Translucent Orange', hex: '#ff911a', translucent: true },
  { name: 'Translucent Pink', hex: '#f9c1bd', translucent: true },
  { name: 'Translucent Purple', hex: '#d6abff', translucent: true },
];
const filamentByHex = new Map(FILAMENTS.map((f) => [f.hex, f]));

// Closest real filament to an arbitrary hex (legacy shared URLs may carry
// non-filament hexes), by weighted RGB distance. Clear excluded (stand-in hex).
function nearestFilament(hex: string): Filament {
  const c = new THREE.Color(hex);
  let best = FILAMENTS[0];
  let bestD = Infinity;
  for (const f of FILAMENTS) {
    if (f.name === 'Translucent Clear') continue;
    const fc = new THREE.Color(f.hex);
    const dr = c.r - fc.r, dg = c.g - fc.g, db = c.b - fc.b;
    const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    if (d < bestD) { bestD = d; best = f; }
  }
  return best;
}

// Honest per-part description: exact filament if the hex is one, otherwise
// flagged as custom with the closest purchasable match.
function filamentLineFor(hex: string): { name: string; series: string; hex: string; custom: boolean } {
  const f = filamentByHex.get(hex.toLowerCase());
  if (f) {
    return {
      name: f.translucent ? f.name.replace(/^Translucent /, '') : f.name,
      series: f.translucent ? 'PETG Translucent' : 'PETG Basic',
      hex: f.hex,
      custom: false,
    };
  }
  const near = nearestFilament(hex);
  return {
    name: near.translucent ? near.name.replace(/^Translucent /, '') : near.name,
    series: near.translucent ? 'PETG Translucent' : 'PETG Basic',
    hex,
    custom: true,
  };
}

// Preset kits — every color is a real filament hex from the palette above.
// Roster mixes space/robotics names with self-explanatory ones; the chip
// swatches carry the color meaning, so names get to be evocative.
const PRESETS: { name: string; colors: Record<RegionId, string> }[] = [
  { name: 'Classic', colors: { body: '#ffffff', upper: '#ffffff', lower: '#ffffff', hips: '#ffffff', ears: '#000000' } },
  { name: 'Santa', colors: { body: '#d6001c', upper: '#009639', lower: '#009639', hips: '#009639', ears: '#ffffff' } },
  { name: 'Rover', colors: { body: '#ffffff', upper: '#688197', lower: '#688197', hips: '#688197', ears: '#000000' } },
  { name: 'Lunar', colors: { body: '#7f7e83', upper: '#ffffff', lower: '#ffffff', hips: '#7f7e83', ears: '#000000' } },
  { name: 'Mars', colors: { body: '#ff671f', upper: '#dbc8b6', lower: '#dbc8b6', hips: '#dbc8b6', ears: '#4f2c1d' } },
  { name: 'Deep Space', colors: { body: '#001489', upper: '#000000', lower: '#000000', hips: '#000000', ears: '#ffffff' } },
  { name: 'Comet', colors: { body: '#f4f4f2', upper: '#61b0ff', lower: '#61b0ff', hips: '#61b0ff', ears: '#ffffff' } },
  { name: 'Aurora', colors: { body: '#77edd7', upper: '#d6abff', lower: '#d6abff', hips: '#d6abff', ears: '#ffffff' } },
  { name: 'Nebula', colors: { body: '#d6abff', upper: '#f9c1bd', lower: '#f9c1bd', hips: '#f9c1bd', ears: '#001489' } },
  { name: 'Ocean', colors: { body: '#77edd7', upper: '#0086d6', lower: '#0086d6', hips: '#0086d6', ears: '#77edd7' } },
  { name: 'Bubblegum', colors: { body: '#f9c1bd', upper: '#ffffff', lower: '#ffffff', hips: '#ffffff', ears: '#f9c1bd' } },
  { name: 'Creamsicle', colors: { body: '#ff671f', upper: '#ffffff', lower: '#ffffff', hips: '#ffffff', ears: '#ff671f' } },
  { name: 'Forest', colors: { body: '#034638', upper: '#ffffff', lower: '#ffffff', hips: '#ffffff', ears: '#009639' } },
  { name: 'Mocha', colors: { body: '#4f2c1d', upper: '#dbc8b6', lower: '#dbc8b6', hips: '#dbc8b6', ears: '#4f2c1d' } },
  { name: 'Stealth', colors: { body: '#000000', upper: '#000000', lower: '#000000', hips: '#000000', ears: '#000000' } },
];
const DEFAULT_PRESET = PRESETS[0];

// The 3D material color: official hex adjusted so renders match photos of real
// prints (studio light + ACES lifts everything ~10-15%). Translucent filament
// deepens further in thick walls, so it gets a stronger shift.
function materialColorFor(hex: string, translucent: boolean): THREE.Color {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  // Translucent shifts are strong: real prints (see Stuart's translucent-pink
  // Pupper photo) read far deeper and rosier than the pale spool swatch
  return c.setHSL(
    hsl.h,
    Math.min(1, hsl.s * (translucent ? 1.25 : 1.06)),
    hsl.l * (translucent ? 0.75 : 0.86)
  );
}

// ---------- Scene ----------
const app = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// Filmic tone mapping keeps saturated filament colors from going neon-flat
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
app.appendChild(renderer.domElement);

// Bright, soft photo-studio backdrop like real filament product shots
const BG = 0xe8e6e2;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
scene.fog = new THREE.Fog(BG, 3, 8);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.01, 50);
camera.position.set(0.55, 0.35, 0.55);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 0.15;
controls.maxDistance = 2.5;
controls.target.set(0, 0.13, 0);
// ?still disables the turntable (useful for screenshots/embeds)
const STILL = new URLSearchParams(location.search).has('still');
controls.autoRotate = !STILL;
controls.autoRotateSpeed = 1.0;

let rotateResumeTimer: number | undefined;
controls.addEventListener('start', () => {
  controls.autoRotate = false;
  window.clearTimeout(rotateResumeTimer);
});
controls.addEventListener('end', () => {
  window.clearTimeout(rotateResumeTimer);
  if (!STILL) rotateResumeTimer = window.setTimeout(() => (controls.autoRotate = true), 5000);
});

scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b2aa, 0.35));
// Mostly-overhead key (like a softbox) so the shadow pools directly under the
// robot — a steep side angle throws it behind the feet and reads as floating
const key = new THREE.DirectionalLight(0xfff7ec, 1.8);
key.position.set(0.55, 2.6, 0.45);
key.castShadow = true;
key.shadow.mapSize.set(4096, 4096);
key.shadow.camera.left = -0.9;
key.shadow.camera.right = 0.9;
key.shadow.camera.top = 0.9;
key.shadow.camera.bottom = -0.9;
key.shadow.bias = -0.0001;
key.shadow.normalBias = 0.01;
scene.add(key);
const rim = new THREE.DirectionalLight(0xffffff, 0.35);
rim.position.set(-1.5, 0.8, -1.2);
scene.add(rim);

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(4, 64),
  new THREE.MeshStandardMaterial({ color: 0xe2dfda, roughness: 1 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ---------- Regions & state ----------
const regions = new Map<RegionId, Region>();
for (const def of REGION_DEFS) {
  regions.set(def.id, {
    ...def,
    // Physical material so translucent PETG picks can switch on gloss and
    // transparency; basics render satin-matte
    material: new THREE.MeshPhysicalMaterial({
      color: materialColorFor(DEFAULT_PRESET.colors[def.id], false),
      roughness: 0.7,
      metalness: 0.0,
    }),
  });
}
const meshToRegion = new Map<THREE.Object3D, RegionId>();

// Non-paintable cosmetic fixups: the CAD gives the screen/camera garish
// appearance colors (bright pink); real hardware is dark glass.
const screenMaterial = new THREE.MeshStandardMaterial({
  color: 0x14151a,
  roughness: 0.25,
  metalness: 0.0,
});
function isScreenPart(chain: string[]): boolean {
  return chain.some((raw) => /waveshare|4in display|arducam|imx296|cam-disp/.test(normalizeName(raw)));
}

// Motors are black anodized aluminum on the real robot — never printed, so
// they're fixed hardware rather than a paintable region
const motorMaterial = new THREE.MeshStandardMaterial({
  color: 0x17181a,
  roughness: 0.4,
  metalness: 0.5,
});
function isMotorPart(chain: string[]): boolean {
  return chain.some((raw) => /steadywin|gim4305|servo motor|gear sub/.test(normalizeName(raw)));
}

// Foot balls are rubber on the real robot. They aren't separate CAD parts —
// they're the bottom of the lower-leg solids — so lower-leg triangles near the
// ground plane get split off onto this material at load.
const rubberMaterial = new THREE.MeshStandardMaterial({
  color: 0x1c1c1e,
  roughness: 0.85,
  metalness: 0.0,
});
const FOOT_HEIGHT = 0.033; // slab above ground counted as foot (m)
let activeRegion: RegionId = 'body';
let flashRegion: RegionId | null = null;
let flashStrength = 0;

// Chosen colors are tracked as the OFFICIAL filament hexes; the material gets
// a photo-compensated color plus the right finish for the filament type
const chosenColors = { ...DEFAULT_PRESET.colors };

function getColors(): Record<RegionId, string> {
  return { ...chosenColors };
}

function paintRegion(id: RegionId, hex: string) {
  chosenColors[id] = hex;
  const mat = regions.get(id)!.material;
  const f = filamentByHex.get(hex.toLowerCase());
  const translucent = !!f?.translucent;
  mat.color.copy(materialColorFor(hex, translucent));
  // Real translucent shells are glossy and reflect a lot of light, but you
  // can barely see through the wall — just a hint of depth
  mat.roughness = translucent ? 0.15 : 0.7;
  mat.clearcoat = translucent ? 0.6 : 0;
  mat.transparent = translucent;
  mat.opacity = translucent ? (f?.name === 'Translucent Clear' ? 0.8 : 0.96) : 1;
  mat.needsUpdate = true;
}

function setColor(id: RegionId, hex: string) {
  paintRegion(id, hex);
  syncUI();
  persist();
}

function applyColors(colors: Record<RegionId, string>) {
  for (const id of REGION_ORDER) paintRegion(id, colors[id]);
  syncUI();
  persist();
}

// ---------- Persistence (URL hash wins, then localStorage) ----------
const STORAGE_KEY = 'pupper_colors_v1';

function persist() {
  const colors = getColors();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(colors));
  const hash = REGION_ORDER.map((id) => colors[id].slice(1)).join('.');
  history.replaceState(null, '', '#' + hash);
}

function restore(): Record<RegionId, string> {
  const hash = location.hash.slice(1);
  if (hash) {
    const parts = hash.split('.');
    if (parts.length === REGION_ORDER.length && parts.every((p) => /^[0-9a-f]{6}$/i.test(p))) {
      const out = {} as Record<RegionId, string>;
      REGION_ORDER.forEach((id, i) => (out[id] = '#' + parts[i].toLowerCase()));
      return out;
    }
  }
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '');
    if (stored && REGION_ORDER.every((id) => /^#[0-9a-f]{6}$/i.test(stored[id]))) return stored;
  } catch {}
  return { ...DEFAULT_PRESET.colors };
}

// ---------- UI ----------
const regionsEl = document.getElementById('regions')!;
const paletteEl = document.getElementById('palette')!;
const presetsEl = document.getElementById('presets')!;

const regionBtns = new Map<RegionId, { btn: HTMLButtonElement; swatch: HTMLElement }>();
for (const def of REGION_DEFS) {
  const btn = document.createElement('button');
  btn.className = 'region-btn';
  const swatch = document.createElement('span');
  swatch.className = 'region-swatch';
  const name = document.createElement('span');
  name.className = 'region-name';
  name.textContent = def.label;
  btn.append(swatch, name);
  btn.addEventListener('click', () => selectRegion(def.id));
  regionsEl.appendChild(btn);
  regionBtns.set(def.id, { btn, swatch });
}

const swatchBtns: { hex: string; el: HTMLButtonElement }[] = [];
const translucentEl = document.getElementById('palette-translucent')!;
for (const f of FILAMENTS) {
  const el = document.createElement('button');
  el.className = 'swatch';
  // Translucent swatches get a glassy highlight sweep
  el.style.background = f.translucent
    ? `linear-gradient(135deg, rgba(255,255,255,0.55), rgba(255,255,255,0) 55%), ${f.hex}`
    : f.hex;
  el.title = f.name;
  el.addEventListener('click', () => setColor(activeRegion, f.hex));
  (f.translucent ? translucentEl : paletteEl).appendChild(el);
  swatchBtns.push({ hex: f.hex, el });
}

for (const preset of PRESETS) {
  const btn = document.createElement('button');
  btn.className = 'preset-btn';
  const chip = document.createElement('span');
  chip.className = 'preset-chip';
  for (const id of ['body', 'upper', 'ears'] as RegionId[]) {
    const s = document.createElement('span');
    s.style.background = preset.colors[id];
    chip.appendChild(s);
  }
  const label = document.createElement('span');
  label.textContent = preset.name;
  btn.append(chip, label);
  btn.addEventListener('click', () => applyColors(preset.colors));
  presetsEl.appendChild(btn);
}

document.getElementById('shuffle')!.addEventListener('click', () => {
  const pick = () => FILAMENTS[Math.floor(Math.random() * FILAMENTS.length)].hex;
  const colors = {} as Record<RegionId, string>;
  for (const id of REGION_ORDER) colors[id] = pick();
  applyColors(colors);
});

document.getElementById('reset')!.addEventListener('click', () => applyColors(DEFAULT_PRESET.colors));

document.getElementById('snap')!.addEventListener('click', () => {
  renderer.render(scene, camera);
  renderer.domElement.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'my-pupper.png';
    a.click();
    URL.revokeObjectURL(a.href);
  });
});

// ---------- Build sheet ("Share my Pupper") ----------
// A self-contained card image: current render + per-part filament list. The
// filament series/hex lines are bill-of-materials info — that's where vendor
// attribution lives, not in the app chrome.
const SHARE_CAPTION = 'My Pupper 🐶 — design yours at beepboopbeep.org';

function shareUrl(): string {
  return location.origin + location.pathname + location.hash;
}

// Render the robot to a square offscreen-sized frame using the main renderer,
// then restore the live view.
function snapshotSquare(size: number): HTMLCanvasElement {
  const prevW = renderer.domElement.width / renderer.getPixelRatio();
  const prevH = renderer.domElement.height / renderer.getPixelRatio();
  const prevAspect = camera.aspect;
  camera.clearViewOffset();
  renderer.setSize(size, size, false);
  camera.aspect = 1;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  const out = document.createElement('canvas');
  out.width = out.height = size;
  out.getContext('2d')!.drawImage(renderer.domElement, 0, 0, size, size);
  renderer.setSize(prevW, prevH, false);
  camera.aspect = prevAspect;
  camera.updateProjectionMatrix();
  applyViewOffset();
  renderer.render(scene, camera);
  return out;
}

function makeCard(): HTMLCanvasElement {
  // 1080 = Instagram/iMessage-friendly square. ?card=N overrides — debug knob
  // and an escape hatch for very low-memory devices.
  const W = Number(new URLSearchParams(location.search).get('card')) || 1080;
  const shot = snapshotSquare(W);
  const colors = getColors();
  const rows = REGION_DEFS.map((def) => ({ label: def.label, ...filamentLineFor(colors[def.id]) }));

  const rowH = 64;
  const headerH = 120;
  const footerH = 88;
  const H = W + headerH + rows.length * rowH + footerH;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;

  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);
  g.drawImage(shot, 0, 0);

  const fam = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  g.fillStyle = '#14161a';
  g.font = `700 44px ${fam}`;
  g.fillText('My Pupper', 48, W + 72);
  g.font = `400 26px ${fam}`;
  g.fillStyle = '#6b7280';
  g.fillText('Build sheet — filament per part', 48, W + 106);

  let y = W + headerH;
  for (const r of rows) {
    // swatch
    g.fillStyle = r.hex;
    g.strokeStyle = 'rgba(0,0,0,0.18)';
    g.beginPath();
    (g as any).roundRect ? (g as any).roundRect(48, y + 14, 36, 36, 9) : g.rect(48, y + 14, 36, 36);
    g.fill();
    g.stroke();
    // part label
    g.fillStyle = '#14161a';
    g.font = `600 28px ${fam}`;
    g.fillText(r.label, 108, y + 40);
    // filament line, right-aligned
    g.font = `400 26px ${fam}`;
    g.fillStyle = '#374151';
    const line = r.custom
      ? `Custom ${r.hex} — closest filament: ${r.name}`
      : `${r.name} · ${r.series} · ${r.hex}`;
    g.textAlign = 'right';
    g.fillText(line, W - 48, y + 40);
    g.textAlign = 'left';
    y += rowH;
  }

  g.fillStyle = '#9ca3af';
  g.font = `400 24px ${fam}`;
  g.fillText('Filament colors: Bambu Lab PETG Basic & Translucent', 48, y + 44);
  g.fillStyle = '#14161a';
  g.font = `700 26px ${fam}`;
  g.textAlign = 'right';
  g.fillText('beepboopbeep.org', W - 48, y + 44);
  g.textAlign = 'left';
  return c;
}

const shareModal = document.getElementById('share-modal')!;
const sharePreview = document.getElementById('share-preview') as HTMLImageElement;
let cardBlob: Blob | null = null;

document.getElementById('share-open')!.addEventListener('click', () => {
  const card = makeCard();
  card.toBlob((blob) => {
    cardBlob = blob;
    sharePreview.src = card.toDataURL('image/png');
    shareModal.classList.add('open');
    // Native share only where files are supported (mostly mobile)
    const canNative =
      blob && 'canShare' in navigator &&
      (navigator as any).canShare({ files: [new File([blob], 'p.png', { type: 'image/png' })] });
    document.getElementById('share-native')!.style.display = canNative ? '' : 'none';
  }, 'image/png');
});

document.getElementById('share-close')!.addEventListener('click', () => shareModal.classList.remove('open'));
shareModal.addEventListener('click', (e) => {
  if (e.target === shareModal) shareModal.classList.remove('open');
});

// Native share sheet: on phones this reaches iMessage, Instagram, WhatsApp…
document.getElementById('share-native')!.addEventListener('click', async () => {
  if (!cardBlob) return;
  const file = new File([cardBlob], 'my-pupper.png', { type: 'image/png' });
  try {
    await (navigator as any).share({
      title: 'My Pupper',
      text: `${SHARE_CAPTION}\n${shareUrl()}`,
      files: [file],
    });
  } catch {} // user closed the sheet
});

document.getElementById('share-download')!.addEventListener('click', () => {
  if (!cardBlob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(cardBlob);
  a.download = 'my-pupper-build-sheet.png';
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById('share-link')!.addEventListener('click', async (e) => {
  await navigator.clipboard.writeText(shareUrl());
  const btn = e.currentTarget as HTMLButtonElement;
  const orig = btn.textContent;
  btn.textContent = '✓ Copied';
  setTimeout(() => (btn.textContent = orig), 1400);
});

document.getElementById('share-x')!.addEventListener('click', () => {
  const u = new URL('https://twitter.com/intent/tweet');
  u.searchParams.set('text', SHARE_CAPTION);
  u.searchParams.set('url', shareUrl());
  window.open(u.toString(), '_blank');
});

document.getElementById('share-email')!.addEventListener('click', () => {
  const subject = encodeURIComponent('My Pupper design');
  const body = encodeURIComponent(`${SHARE_CAPTION}\n\nSee it in 3D: ${shareUrl()}\n\n(Build sheet image attached separately — download it from the share screen.)`);
  location.href = `mailto:?subject=${subject}&body=${body}`;
});

function selectRegion(id: RegionId) {
  activeRegion = id;
  flashRegion = id;
  flashStrength = 1;
  syncUI();
}

function syncUI() {
  const colors = getColors();
  for (const [id, { btn, swatch }] of regionBtns) {
    btn.classList.toggle('active', id === activeRegion);
    swatch.style.background = colors[id];
  }
  for (const { hex, el } of swatchBtns) {
    el.classList.toggle('selected', hex.toLowerCase() === colors[activeRegion]);
  }
}

// ---------- Click-to-pick ----------
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos: { x: number; y: number } | null = null;
let robotRoot: THREE.Object3D | null = null;

renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downPos || !robotRoot) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > 6) return; // it was a drag, not a click
  pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  for (const hit of raycaster.intersectObject(robotRoot, true)) {
    const region = meshToRegion.get(hit.object);
    if (region) {
      selectRegion(region);
      return;
    }
  }
});

// ---------- Load ----------
// Copy a mesh's geometry with float32 position/normal (the GLB uses quantized
// int attributes), transforms baked in, and winding fixed for mirrored parts.
function bakeGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  const src = mesh.geometry;
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) {
    const a = src.getAttribute(name);
    if (!a) continue;
    const arr = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      arr[3 * i] = a.getX(i);
      arr[3 * i + 1] = a.getY(i);
      arr[3 * i + 2] = a.getZ(i);
    }
    g.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  }
  if (src.index) g.setIndex(new THREE.BufferAttribute(src.index.array.slice(0), 1));
  g.applyMatrix4(mesh.matrixWorld);
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  // Mirrored occurrences have negative-determinant transforms; baking them
  // flips triangle winding, so flip it back
  if (mesh.matrixWorld.determinant() < 0 && g.index) {
    const ia = g.index.array as Uint16Array | Uint32Array;
    for (let i = 0; i < ia.length; i += 3) {
      const t = ia[i + 1];
      ia[i + 1] = ia[i + 2];
      ia[i + 2] = t;
    }
  }
  return g;
}

// Partition an indexed geometry's triangles at a raw-frame z plane (the GLB is
// Z-up with +z pointing at the ground). Triangles crossing the plane are CLIPPED
// at it — a centroid bucket leaves jagged leg-colored fringes on the rubber
// balls (reads as paint drips). Output is de-indexed; both halves get fresh
// buffers.
function splitByZ(
  g: THREE.BufferGeometry,
  zt: number
): { leg: THREE.BufferGeometry | null; foot: THREE.BufferGeometry | null } {
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const idx = g.index!.array;

  type V = [number, number, number];
  const legP: number[] = [], legN: number[] = [];
  const footP: number[] = [], footN: number[] = [];
  const P = (i: number): V => [pos.getX(i), pos.getY(i), pos.getZ(i)];
  const N = (i: number): V => [nor.getX(i), nor.getY(i), nor.getZ(i)];
  const lerp = (a: V, b: V, t: number): V => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  const nlerp = (a: V, b: V, t: number): V => {
    const v = lerp(a, b, t);
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const emit = (arrP: number[], arrN: number[], p: V[], n: V[]) => {
    for (let k = 0; k < p.length; k++) {
      arrP.push(p[k][0], p[k][1], p[k][2]);
      arrN.push(n[k][0], n[k][1], n[k][2]);
    }
  };

  for (let i = 0; i < idx.length; i += 3) {
    let p = [P(idx[i]), P(idx[i + 1]), P(idx[i + 2])];
    let n = [N(idx[i]), N(idx[i + 1]), N(idx[i + 2])];
    const foot = (v: V) => v[2] > zt;
    const count = p.filter(foot).length;
    if (count === 3) { emit(footP, footN, p, n); continue; }
    if (count === 0) { emit(legP, legN, p, n); continue; }

    // Rotate so p[0] is the lone vertex on its side (preserves winding)
    const loneOnFoot = count === 1;
    while (foot(p[0]) !== loneOnFoot) {
      p = [p[1], p[2], p[0]];
      n = [n[1], n[2], n[0]];
    }
    const t01 = (zt - p[0][2]) / (p[1][2] - p[0][2]);
    const t02 = (zt - p[0][2]) / (p[2][2] - p[0][2]);
    const i01 = lerp(p[0], p[1], t01), n01 = nlerp(n[0], n[1], t01);
    const i02 = lerp(p[0], p[2], t02), n02 = nlerp(n[0], n[2], t02);
    // Lone side: (v0, i01, i02) — same orientation as (v0, v1, v2)
    const loneP = [p[0], i01, i02], loneN = [n[0], n01, n02];
    // Pair side: quad (i01, v1, v2, i02) as two triangles
    const pairP1 = [i01, p[1], p[2]], pairN1 = [n01, n[1], n[2]];
    const pairP2 = [i01, p[2], i02], pairN2 = [n01, n[2], n02];
    if (loneOnFoot) {
      emit(footP, footN, loneP, loneN);
      emit(legP, legN, pairP1, pairN1);
      emit(legP, legN, pairP2, pairN2);
    } else {
      emit(legP, legN, loneP, loneN);
      emit(footP, footN, pairP1, pairN1);
      emit(footP, footN, pairP2, pairN2);
    }
  }

  const mk = (ps: number[], ns: number[]) => {
    if (!ps.length) return null;
    const ng = new THREE.BufferGeometry();
    ng.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ps), 3));
    ng.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(ns), 3));
    return ng;
  };
  return { leg: mk(legP, legN), foot: mk(footP, footN) };
}

async function load() {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync('assets/pupper.glb');
  const src = gltf.scene;
  src.updateMatrixWorld(true);

  // The robot never articulates here, so bake transforms and merge everything
  // down to one mesh per material: ~15k draw calls become ~60. This is why
  // this page can render the full CAD at 60fps.
  const buckets = new Map<
    string,
    { material: THREE.Material; geoms: THREE.BufferGeometry[]; region: RegionId | null }
  >();
  const chain: string[] = [];
  function visit(obj: THREE.Object3D) {
    chain.unshift(obj.name || '');
    const mesh = obj as THREE.Mesh;
    // The wireless mic dongle lives inside the body but its antenna pierces
    // the shell — hide the whole part (it's invisible inside anyway)
    const hidden = chain.some((raw) => /wireless mic rx/.test(normalizeName(raw)));
    if (mesh.isMesh && !hidden) {
      let key: string;
      let material: THREE.Material;
      let region: RegionId | null = null;
      if (isScreenPart(chain)) {
        key = 'screen';
        material = screenMaterial;
      } else if (isMotorPart(chain)) {
        key = 'motor';
        material = motorMaterial;
      } else {
        region = classify(chain);
        if (region) {
          key = region;
          material = regions.get(region)!.material;
        } else {
          material = mesh.material as THREE.Material;
          key = 'factory:' + material.uuid;
        }
      }
      const baked = bakeGeometry(mesh);
      // Some accessory CAD models include loose rod-shaped extras that poke
      // out of the robot: the Waveshare display's STYLUS PEN and the speaker's
      // dangling WIRE. The legitimate geometry of both parts is plates/boxes,
      // so drop rod-shaped pieces from them.
      let dropped = false;
      if (key === 'screen' || chain.some((raw) => /speaker/.test(normalizeName(raw)))) {
        baked.computeBoundingBox();
        const sz = baked.boundingBox!.getSize(new THREE.Vector3());
        const dims = [sz.x, sz.y, sz.z].sort((a, b) => b - a);
        dropped = dims[0] > 0.03 && dims[1] < 0.01;
      }
      if (!dropped) {
        let bucket = buckets.get(key);
        if (!bucket) buckets.set(key, (bucket = { material, geoms: [], region }));
        bucket.geoms.push(baked);
      }
    }
    for (const child of obj.children) visit(child);
    chain.shift();
  }
  visit(src);

  // Split rubber foot balls off the lower-leg solids: in the raw Z-up frame
  // +z points at the ground, so feet are the triangles near global max z
  const lowerBucket = buckets.get('lower');
  if (lowerBucket) {
    let maxZ = -Infinity;
    for (const g of lowerBucket.geoms) {
      g.computeBoundingBox();
      maxZ = Math.max(maxZ, g.boundingBox!.max.z);
    }
    const legGeoms: THREE.BufferGeometry[] = [];
    const footGeoms: THREE.BufferGeometry[] = [];
    for (const g of lowerBucket.geoms) {
      const { leg, foot } = splitByZ(g, maxZ - FOOT_HEIGHT);
      if (leg) legGeoms.push(leg);
      if (foot) footGeoms.push(foot);
    }
    lowerBucket.geoms = legGeoms;
    if (footGeoms.length) {
      buckets.set('feet', { material: rubberMaterial, geoms: footGeoms, region: null });
    }
  }

  const robot = new THREE.Group();
  let feetMesh: THREE.Mesh | null = null;
  for (const [key, { material, geoms, region }] of buckets) {
    const merged = mergeGeometries(geoms, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (region) meshToRegion.set(mesh, region);
    if (key === 'feet') feetMesh = mesh;
    robot.add(mesh);
  }

  robot.rotation.x = Math.PI / 2; // export is Z-up
  scene.add(robot);
  robot.updateMatrixWorld(true);

  // Stand the robot on the ground, centered at the origin. Ground height comes
  // from the FEET (not the whole-robot bbox, which cables can drag below the
  // foot plane) so the rubber balls sit exactly on the surface.
  const bbox = new THREE.Box3().setFromObject(robot);
  const center = bbox.getCenter(new THREE.Vector3());
  const groundY = feetMesh ? new THREE.Box3().setFromObject(feetMesh).min.y : bbox.min.y;
  robot.position.sub(new THREE.Vector3(center.x, groundY, center.z));
  robot.updateMatrixWorld(true);

  // The CAD rest pose doesn't have all four feet perfectly coplanar, so
  // grounding on the single lowest point leaves the others hovering. Ground on
  // the MEAN of the four foot bottoms instead — the lowest sinks a hair into
  // the surface, and all four read as planted.
  if (feetMesh) {
    const pos = feetMesh.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    const mins = new Map<string, { y: number; x: number; z: number }>();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(feetMesh.matrixWorld);
      const k = (v.x > 0 ? 'F' : 'B') + (v.z > 0 ? 'L' : 'R');
      const m = mins.get(k);
      if (!m || v.y < m.y) mins.set(k, { y: v.y, x: v.x, z: v.z });
    }
    const feet = [...mins.values()];
    const mean = feet.reduce((a, f) => a + f.y, 0) / feet.length;
    robot.position.y -= mean;
    robot.updateMatrixWorld(true);

    // Soft AO blob under each foot — the geometry touches exactly, but from
    // above, without contact darkening, planted feet read as hovering
    const blobTexCanvas = document.createElement('canvas');
    blobTexCanvas.width = blobTexCanvas.height = 128;
    const bctx = blobTexCanvas.getContext('2d')!;
    const grad = bctx.createRadialGradient(64, 64, 6, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.5)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.22)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    bctx.fillStyle = grad;
    bctx.fillRect(0, 0, 128, 128);
    const blobTex = new THREE.CanvasTexture(blobTexCanvas);
    for (const f of feet) {
      const blob = new THREE.Mesh(
        new THREE.PlaneGeometry(0.055, 0.055),
        new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false })
      );
      blob.rotation.x = -Math.PI / 2;
      blob.position.set(f.x, 0.0015, f.z);
      blob.renderOrder = 1;
      scene.add(blob);
    }

    // ...and a soft body-sized pool: with the key light overhead, the cast
    // shadow hides beneath the robot, so this supplies the product-shot
    // grounding shadow at every viewing angle
    const cx = feet.reduce((a, f) => a + f.x, 0) / feet.length;
    const cz = feet.reduce((a, f) => a + f.z, 0) / feet.length;
    const pool = new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.38),
      new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.55 })
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(cx, 0.001, cz);
    scene.add(pool);
  }
  robotRoot = robot;

  sceneSize = bbox.getSize(new THREE.Vector3()).length();
  frameCamera();

  document.getElementById('loading')!.classList.add('done');
}

// ---------- Camera framing ----------
// Compact mode = the bottom-sheet layout (must match the CSS breakpoint).
// There the UI covers the lower half, so aim lower (robot rides higher on
// screen) and pull back for the narrower horizontal FOV.
const COMPACT_QUERY = window.matchMedia('(max-width: 860px)');
const panelEl = document.getElementById('panel')!;
let sceneSize = 0;

// In compact mode the bottom sheet covers the lower part of the window: shift
// the projection down by half the sheet's real height so the robot centers in
// the visible strip above it.
function applyViewOffset() {
  if (COMPACT_QUERY.matches) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.setViewOffset(w, h, 0, panelEl.clientHeight / 2, w, h);
  } else {
    camera.clearViewOffset();
  }
}

// Initial orbit angle: head-on is ~3.55 rad; start offset a bit against the
// turntable direction so the robot naturally rotates INTO facing the viewer
const FRAME_AZIMUTH = 3.6;

function frameCamera() {
  if (!sceneSize) return;
  const compact = COMPACT_QUERY.matches;
  controls.target.set(0, sceneSize * (compact ? 0.3 : 0.35), 0);
  const d = (compact ? 1.9 : 1.35) * sceneSize;
  camera.position.set(
    d * Math.sin(FRAME_AZIMUTH),
    sceneSize * (compact ? 1.0 : 0.85),
    d * Math.cos(FRAME_AZIMUTH)
  );
  applyViewOffset();
}

// Reframe when the layout flips between side-panel and bottom-sheet (but not
// on every resize — that would stomp the user's orbiting)
COMPACT_QUERY.addEventListener('change', frameCamera);

// ---------- Render loop ----------
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 1);
  // Selection flash: brief emissive pulse on the picked region
  if (flashRegion) {
    flashStrength = Math.max(0, flashStrength - dt * 2.5);
    const mat = regions.get(flashRegion)!.material;
    mat.emissive.setScalar(0.35 * flashStrength * (0.6 + 0.4 * Math.sin(flashStrength * 12)));
    if (flashStrength === 0) {
      mat.emissive.setScalar(0);
      flashRegion = null;
    }
  }
  controls.update();
  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  applyViewOffset();
});

applyColors(restore());
selectRegion('body');
load().then(animate);
