'use strict';

// Interruttore del tema. Tutto il disegno dipende da un solo numero: p = 0 luna (scuro), p = 1 sole (chiaro).
// Per questo si può invertire a metà corsa senza scatti. Si disegna solo durante il passaggio, poi è fermo.

const MOON = [
  '....###....',
  '..###......',
  '.###.......',
  '.##........',
  '###........',
  '###........',
  '###.......#',
  '.###.....##',
  '.#########.',
  '..#######..',
  '....###....',
];
const SUN = [
  '.....#.....',
  '.#...#...#.',
  '..#.....#..',
  '....###....',
  '...#####...',
  '##.#####.##',
  '...#####...',
  '....###....',
  '..#.....#..',
  '.#...#...#.',
  '.....#.....',
];
const PIXEL = 2; // lato di un pixel dell'icona
const TRAVEL_MS = 850;
const MOON_RGB = [214, 226, 220];
const SUN_RGB = [214, 120, 0];

const toggle = document.getElementById('btn-theme');
const thumb = toggle.querySelector('.thumb');
const canvas = toggle.querySelector('canvas');
const ink = canvas.getContext('2d');
const SIZE = { w: 84, h: 40, from: 20, to: 64 }; // come in style.css: centro del pomello ai due estremi

const cells = (icon) => icon.flatMap((row, y) => [...row].flatMap((c, x) => (c === '#' ? [[x - 5, y - 5]] : [])));

// Generatore fisso: le particelle fanno sempre lo stesso percorso, anche al ritorno.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const particles = (() => {
  const moon = cells(MOON);
  const sun = cells(SUN).sort(() => random() - 0.5);
  return Array.from({ length: Math.max(moon.length, sun.length) }, (_, i) => ({
    a: moon[i % moon.length],
    b: sun[i % sun.length],
    delay: random() * 0.35,              // partono in momenti diversi e lasciano una scia
    dx: (random() - 0.5) * 34,
    dy: (random() - 0.5) * 30,
    fade: 0.35 + random() * 0.65,        // quanto si dissolve a metà strada
  }));
})();

const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const mix = (a, b, t) => a + (b - a) * t;

function drawToggle(p) {
  const x = mix(SIZE.from, SIZE.to, ease(p));
  const tilt = Math.sin(p * Math.PI);
  thumb.style.transform = `translateX(${(x - SIZE.from).toFixed(2)}px) rotateY(${(tilt * 38).toFixed(1)}deg) scale(${(1 - tilt * 0.08).toFixed(3)})`;
  toggle.style.setProperty('--p', p.toFixed(3));

  const scale = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(SIZE.w * scale)) {
    canvas.width = Math.round(SIZE.w * scale);
    canvas.height = Math.round(SIZE.h * scale);
  }
  ink.setTransform(scale, 0, 0, scale, 0, 0);
  ink.clearRect(0, 0, SIZE.w, SIZE.h);
  for (const q of particles) {
    const t = Math.min(1, Math.max(0, (p - q.delay) / 0.65));
    const away = Math.sin(t * Math.PI); // 0 ai due estremi: l'icona è ricomposta
    const e = ease(t);
    const px = mix(SIZE.from, SIZE.to, e) + mix(q.a[0], q.b[0], e) * PIXEL + q.dx * away;
    const py = SIZE.h / 2 + mix(q.a[1], q.b[1], e) * PIXEL + q.dy * away;
    const side = PIXEL * (1 - away * 0.35);
    ink.globalAlpha = 1 - away * q.fade;
    ink.fillStyle = `rgb(${MOON_RGB.map((c, i) => Math.round(mix(c, SUN_RGB[i], e))).join(' ')})`;
    ink.fillRect(px - side / 2, py - side / 2, side, side);
  }
  ink.globalAlpha = 1;
}

let position = 0;
let frame = 0;

function moveToggle(target) {
  cancelAnimationFrame(frame);
  let last = performance.now();
  const step = (now) => {
    const move = Math.max(0, now - last) / TRAVEL_MS;
    last = now;
    position = target > position ? Math.min(target, position + move) : Math.max(target, position - move);
    drawToggle(position);
    if (position !== target) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}

function setTheme(theme, animate = false) {
  const light = theme === 'light';
  document.documentElement.dataset.theme = theme;
  toggle.setAttribute('aria-checked', String(!light));
  toggle.title = light ? 'Passa al tema scuro' : 'Passa al tema chiaro';
  if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) return moveToggle(light ? 1 : 0);
  cancelAnimationFrame(frame);
  position = light ? 1 : 0;
  drawToggle(position);
}

// Il tema iniziale lo decide index.html: chiaro, o quello scelto l'ultima volta.
setTheme(document.documentElement.dataset.theme);
toggle.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setTheme(theme, true);
  // Si salva solo una scelta vera. La chiave è nuova: "theme" conteneva "dark" anche senza aver mai scelto.
  try { localStorage.setItem('tema', theme); } catch { /* solo per questa visita */ }
});
