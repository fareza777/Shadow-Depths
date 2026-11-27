// ═══════════════════════════════════════════════════════════════════════
//  Shadow Depths · Hero Art Engine v3 — Gritty Faceless Dark-Fantasy Art
//  8 sculpted, high-contrast heroes with metallic gradients, deep cloak
//  shading, specular rim-lighting, and closed dark visors / shadowed hoods
//  (strictly faceless silhouettes — cohesive with the dark-fantasy cover
//  art and Prinsip Salaf). viewBox 0 0 32 32 with 4-unit overscan margin.
//
//  kind ∈ vigil hollow inquisitor reaver pilgrim warden bladedancer echobinder
// ═══════════════════════════════════════════════════════════════════════
import { h, Fragment } from './svgHyperscript.js';
import { rasterDraw, rasterPreload } from './spriteRaster.js';

const HINK = '#07060b';
const ol = (c = HINK, w = 0.65) => ({
  stroke: c, strokeWidth: w, strokeLinejoin: 'round', strokeLinecap: 'round'
});

// ── per-hero gritty dark-fantasy palettes ──────────────────────────────
const HPAL = {
  vigil:      { dark:'#1d2430', mid:'#3b495c', light:'#7e93ad', metal:'#55677e', steel:'#b6c2d2', steelL:'#eef3fa', gold:'#c79a4e', goldL:'#f5dea0', accent:'#8f2326', accentD:'#471012', glow:'#d4ac6c' },
  hollow:     { dark:'#1a1418', mid:'#342a30', light:'#665860', metal:'#4a4048', steel:'#948892', steelL:'#cbc2ca', gold:'#846234', goldL:'#d0ae6a', accent:'#2c2228', accentD:'#120d11', glow:'#8cb8f0' },
  inquisitor: { dark:'#1c1422', mid:'#34263e', light:'#624d70', metal:'#473754', steel:'#8a7498', steelL:'#cfc0da', gold:'#c89c50', goldL:'#ffe59e', accent:'#261b30', accentD:'#120b18', glow:'#ffb654' },
  reaver:     { dark:'#291e17', mid:'#4a392c', light:'#cfc29c', metal:'#e6dcba', steel:'#b4ab8a', steelL:'#f4eed8', gold:'#8f6e38', goldL:'#d4b06a', accent:'#6e1b1b', accentD:'#340a0a', glow:'#d85a3a' },
  pilgrim:    { dark:'#221b15', mid:'#3f3326', light:'#74634c', metal:'#584836', steel:'#96866c', steelL:'#ded2bc', gold:'#c89c50', goldL:'#ffe6a0', accent:'#33291e', accentD:'#18120c', glow:'#f2c65e' },
  warden:     { dark:'#1d2632', mid:'#364860', light:'#758ca8', metal:'#51647e', steel:'#b8c4d4', steelL:'#ebf2fa', gold:'#bc9452', goldL:'#f2da92', accent:'#2c3d5c', accentD:'#151f34', glow:'#9ec8ff' },
  bladedancer:{ dark:'#20171b', mid:'#3f2f2c', light:'#7a645a', metal:'#665148', steel:'#d4dce6', steelL:'#f6f9fc', gold:'#c48e4c', goldL:'#f5d692', accent:'#9e262e', accentD:'#500f14', glow:'#ff8e4a' },
  echobinder: { dark:'#140c24', mid:'#281a46', light:'#5f438e', metal:'#3a2860', steel:'#9476cc', steelL:'#d9c8fa', gold:'#b684e8', goldL:'#e2c6ff', accent:'#8c38dc', accentD:'#320d5c', glow:'#c684ff' },
};

// ── shared sculpted sub-parts ──────────────────────────────────────────
const heroDefs = (id, p) => (
  <defs>
    <linearGradient id={`${id}-body`} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stopColor={p.light} />
      <stop offset="45%" stopColor={p.mid} />
      <stop offset="100%" stopColor={p.dark} />
    </linearGradient>
    <linearGradient id={`${id}-metal`} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stopColor={p.steelL || p.light} />
      <stop offset="42%" stopColor={p.metal} />
      <stop offset="100%" stopColor={p.dark} />
    </linearGradient>
    <linearGradient id={`${id}-cloak`} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={p.accent} />
      <stop offset="100%" stopColor={p.accentD} />
    </linearGradient>
    <linearGradient id={`${id}-gold`} x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stopColor={p.gold} />
      <stop offset="50%" stopColor={p.goldL} />
      <stop offset="100%" stopColor={p.gold} />
    </linearGradient>
  </defs>
);

const greaves = (id, p) => (<>
  <rect x="11.8" y="22.8" width="3.5" height="7.4" rx="0.6" fill={`url(#${id}-body)`} {...ol()} />
  <rect x="16.7" y="22.8" width="3.5" height="7.4" rx="0.6" fill={`url(#${id}-body)`} {...ol()} />
  <path d="M11.1 28.6 L15.8 28.6 L15.8 30.8 L10.8 30.8 Z" fill={`url(#${id}-metal)`} {...ol()} />
  <path d="M16.2 28.6 L20.9 28.6 L21.2 30.8 L16.2 30.8 Z" fill={`url(#${id}-metal)`} {...ol()} />
  <line x1="12.6" y1="23.8" x2="12.6" y2="28.2" stroke={p.steelL || p.light} strokeWidth="0.6" opacity="0.45" />
  <line x1="17.5" y1="23.8" x2="17.5" y2="28.2" stroke={p.steelL || p.light} strokeWidth="0.6" opacity="0.45" />
</>);

const lantern = (x, y, glow) => (<>
  <circle cx={x + 1} cy={y + 1.6} r="4.6" fill={glow} opacity="0.16" />
  <rect x={x - 0.5} y={y - 0.8} width="3" height="1.1" fill="#2c2014" {...ol(HINK, 0.4)} />
  <rect x={x} y={y} width="2" height="3.3" rx="0.3" fill={glow} opacity="0.96" style={{ filter: `drop-shadow(0 0 2.6px ${glow})` }} />
  <rect x={x + 0.6} y={y + 0.4} width="0.8" height="2.4" fill="#fff9e2" opacity="0.85" />
  <rect x={x - 0.3} y={y + 3.3} width="2.6" height="0.9" fill="#2c2014" {...ol(HINK, 0.4)} />
</>);

// ── 8 sculpted faceless hero silhouettes ───────────────────────────────
const HERO_ART = {
  // 1 · VIGIL KNIGHT — sculpted greathelm (dark cross-visor), crimson mantle, greatsword
  vigil: (p) => (<>
    {heroDefs('vigil', p)}
    {/* Flowing crimson cloak */}
    <path d="M9.6 13 Q3.4 23 6.2 31 L25.8 31 Q28.6 23 22.4 13 Z" fill="url(#vigil-cloak)" {...ol()} />
    <path d="M11.6 14 L20.4 14 L19.6 30.4 L12.4 30.4 Z" fill={HINK} opacity="0.45" />
    <path d="M6.8 20 Q5.8 25 7.4 30" stroke="#c84a48" strokeWidth="0.55" opacity="0.4" fill="none" />
    {greaves('vigil', p)}
    {/* Layered steel cuirass */}
    <path d="M9.2 12.8 L22.8 12.8 L21.2 24 L10.8 24 Z" fill="url(#vigil-metal)" {...ol()} />
    <path d="M9.2 12.8 L15.8 12.8 L15.2 24 L10.8 24 Z" fill={HINK} opacity="0.28" />
    <path d="M16 13.2 L16 23.6" stroke={p.steelL} strokeWidth="0.7" opacity="0.55" />
    <path d="M11.4 16.5 Q16 18.2 20.6 16.5" stroke={HINK} strokeWidth="0.55" fill="none" opacity="0.65" />
    <path d="M11.8 18.8 Q16 20.2 20.2 18.8" stroke={HINK} strokeWidth="0.45" fill="none" opacity="0.5" />
    {/* Gold belt & buckle */}
    <rect x="10.4" y="20" width="11.2" height="2.1" fill="url(#vigil-gold)" {...ol(HINK, 0.5)} />
    <rect x="15" y="19.6" width="2" height="2.9" rx="0.3" fill={p.goldL} {...ol(HINK, 0.4)} />
    {/* Arms & layered pauldrons */}
    <rect x="6.6" y="14" width="3.2" height="9" rx="0.6" fill="url(#vigil-body)" {...ol()} />
    <rect x="22.2" y="14" width="3.2" height="9" rx="0.6" fill="url(#vigil-body)" {...ol()} />
    <path d="M4.8 15.2 Q6.6 11.2 11.4 12.8 L10.6 16.8 Q6.6 17.2 4.8 15.2 Z" fill="url(#vigil-metal)" {...ol()} />
    <path d="M27.2 15.2 Q25.4 11.2 20.6 12.8 L21.4 16.8 Q25.4 17.2 27.2 15.2 Z" fill="url(#vigil-metal)" {...ol()} />
    <path d="M6.2 13.4 Q8.4 12.2 10.2 13.2" stroke="#fff" strokeWidth="0.55" opacity="0.45" fill="none" />
    <path d="M25.8 13.4 Q23.6 12.2 21.8 13.2" stroke="#fff" strokeWidth="0.55" opacity="0.35" fill="none" />
    {/* Upright fuller-grooved longsword */}
    <path d="M24.2 5.2 L25.2 2.4 L26.2 5.2 L26.2 20.4 L24.2 20.4 Z" fill={p.steel} {...ol(HINK, 0.5)} />
    <line x1="25.2" y1="4.4" x2="25.2" y2="19.4" stroke={p.steelL} strokeWidth="0.65" opacity="0.8" />
    <rect x="22.2" y="20.2" width="6" height="1.7" rx="0.4" fill="url(#vigil-gold)" {...ol(HINK, 0.45)} />
    <rect x="24.6" y="21.9" width="1.2" height="2.4" fill="#3a2418" {...ol(HINK, 0.35)} />
    <circle cx="25.2" cy="24.7" r="0.9" fill={p.gold} {...ol(HINK, 0.35)} />
    {/* Greathelm — closed dark cross-visor slit (ZERO eyes) */}
    <path d="M10.8 5.2 Q16 1.8 21.2 5.2 L20.8 12.6 Q16 13.8 11.2 12.6 Z" fill="url(#vigil-metal)" {...ol()} />
    <path d="M11.3 5.4 Q16 2.8 20.7 5.4" stroke="#fff" strokeWidth="0.6" opacity="0.45" fill="none" />
    <rect x="11" y="6.8" width="10" height="1" fill="url(#vigil-gold)" />
    {/* Deep dark T-cross visor */}
    <path d="M11.6 8 L20.4 8 L20.2 9.7 L16.7 9.7 L16.7 12.5 L15.3 12.5 L15.3 9.7 L11.8 9.7 Z" fill={HINK} />
    <line x1="12.6" y1="10.8" x2="14.2" y2="10.8" stroke={HINK} strokeWidth="0.55" opacity="0.7" />
    <line x1="17.8" y1="10.8" x2="19.4" y2="10.8" stroke={HINK} strokeWidth="0.55" opacity="0.7" />
    {/* Short swept crimson crest tucked inside viewBox */}
    <path d="M16 2.2 Q16.6 0.1 19 0.9 Q17.6 2.2 16 2.5 Z" fill={p.accent} {...ol(HINK, 0.4)} />
  </>),

  // 2 · HOLLOW CRUSADER — cracked dark greathelm (empty fractured visor), tattered mantle
  hollow: (p) => (<>
    {heroDefs('hollow', p)}
    <path d="M8.8 12.4 Q2.6 23 5.6 31 L10.2 29.4 L12.4 31.2 L16 28.8 L19.6 31.2 L21.8 29.4 L26.4 31 Q29.4 23 23.2 12.4 Z" fill="url(#hollow-cloak)" {...ol()} />
    {greaves('hollow', p)}
    <path d="M9.4 12.6 L22.6 12.6 L20.8 24 L11.2 24 Z" fill="url(#hollow-body)" {...ol()} />
    {/* Battle scars across chestplate */}
    <path d="M11.5 14.5 L18.5 21.2" stroke={HINK} strokeWidth="0.7" opacity="0.8" />
    <path d="M11.8 14.2 L18.7 20.9" stroke={p.steelL} strokeWidth="0.35" opacity="0.35" />
    <path d="M19.2 15.2 L16.4 19.6" stroke={HINK} strokeWidth="0.55" opacity="0.65" />
    <rect x="10.6" y="19.8" width="10.8" height="1.8" fill="url(#hollow-gold)" {...ol(HINK, 0.45)} />
    <rect x="6.5" y="13.6" width="3.2" height="9" rx="0.5" fill="url(#hollow-body)" {...ol()} />
    <rect x="22.3" y="13.6" width="3.2" height="9" rx="0.5" fill="url(#hollow-body)" {...ol()} />
    {/* Notched & asymmetrical pauldrons */}
    <path d="M4.8 14.6 Q6.4 10.8 11 12.8 L10.4 16.4 Q6.4 16.4 4.8 14.6 Z" fill="url(#hollow-metal)" {...ol()} />
    <path d="M27.2 14.8 Q25.6 11.2 21 12.8 L21.6 16.4 Q25.6 16.6 27.2 14.8 Z" fill="url(#hollow-metal)" {...ol()} />
    <path d="M6.4 11.8 L7.6 14 L8.8 12.2" fill={HINK} />
    {/* Heavy notched broadsword */}
    <path d="M24.4 6.2 L25.5 3.6 L26.5 6.2 L26.4 11.4 L25.5 12 L26.4 12.6 L26.4 20.4 L24.4 20.4 Z" fill={p.steel} {...ol(HINK, 0.5)} />
    <rect x="22.4" y="20.2" width="5.8" height="1.6" fill={p.gold} {...ol(HINK, 0.4)} />
    {/* Shattered dark helm — completely empty hollow shadow inside visor */}
    <path d="M10.6 5.4 Q16 2 21.4 5.4 L21 12.4 Q16 13.4 11 12.4 Z" fill="url(#hollow-metal)" {...ol()} />
    <path d="M14.2 2.8 L13.2 6.2 L15.6 5.4 Z" fill={HINK} opacity="0.85" />
    <path d="M18.6 4.4 L19.6 7.4 L20.8 5.4 Z" fill={HINK} opacity="0.85" />
    <path d="M11.2 7.6 L20.8 7.6 L20.6 10.2 L16.8 10.2 L16.8 12.2 L15.2 12.2 L15.2 10.2 L11.4 10.2 Z" fill={HINK} />
    <path d="M11.8 7.8 L15.2 7.8" stroke={p.glow} strokeWidth="0.45" opacity="0.35" />
  </>),

  // 3 · WANDERING INQUISITOR — deep faceless cowl, glowing raised brass lantern, gold stole
  inquisitor: (p) => (<>
    {heroDefs('inquisitor', p)}
    {/* Heavy layered inquisitor coat */}
    <path d="M8.4 12.4 Q6.6 23.5 8.4 31 L23.6 31 Q25.4 23.5 23.6 12.4 Z" fill="url(#inquisitor-body)" {...ol()} />
    <path d="M8.4 12.4 Q6.6 23.5 8.4 31 L16 31 L16 12.4 Z" fill={HINK} opacity="0.32" />
    {/* Gilded vertical stole & high collar */}
    <path d="M14.4 12.8 L17.6 12.8 L18.2 30.8 L13.8 30.8 Z" fill={p.accentD} {...ol(HINK, 0.4)} />
    <line x1="16" y1="13.4" x2="16" y2="30.2" stroke="url(#inquisitor-gold)" strokeWidth="1.1" />
    <rect x="10.4" y="18.2" width="11.2" height="2" fill="url(#inquisitor-gold)" {...ol(HINK, 0.45)} />
    <path d="M14.4 19.2 L16 22.4 L17.6 19.2 Z" fill={p.goldL} {...ol(HINK, 0.4)} />
    {/* Shoulder mantle */}
    <path d="M8 13 Q16 10.5 24 13 L22.4 17 Q16 15.2 9.6 17 Z" fill="url(#inquisitor-metal)" {...ol()} />
    {/* Arms & raised brass lantern */}
    <rect x="21.4" y="13.5" width="2.8" height="9.5" rx="0.5" fill="url(#inquisitor-body)" {...ol()} />
    <path d="M9.4 13.4 L6.8 9.2" stroke={p.mid} strokeWidth="2.5" {...ol()} />
    <line x1="6.4" y1="5.8" x2="6.4" y2="11.2" stroke="#3a2816" strokeWidth="0.9" />
    {lantern(5.4, 5.8, p.glow)}
    {/* Deep pointed cowl — pitch-black faceless void catching warm lantern rim light */}
    <path d="M10.2 5.4 Q16 0.4 21.8 5.4 Q23.2 9.6 20.8 13 L11.2 13 Q8.8 9.6 10.2 5.4 Z" fill="url(#inquisitor-metal)" {...ol()} />
    <path d="M10.8 5.6 Q13.5 2.4 16 2.1" stroke={p.glow} strokeWidth="0.7" opacity="0.55" fill="none" />
    <path d="M12.4 8.2 Q16 5.6 19.6 8.2 L18.6 12.6 L13.4 12.6 Z" fill={HINK} />
    <path d="M13 11.4 Q16 12.4 19 11.4" stroke={p.gold} strokeWidth="0.45" opacity="0.45" fill="none" />
  </>),

  // 4 · BONE REAVER — iron-bound blank ivory war-mask (NO eyes/skull face), spiked bone pauldrons
  reaver: (p) => (<>
    {heroDefs('reaver', p)}
    <path d="M10 14 Q7 24 8.8 30.8 L23.2 30.8 Q25 24 22 14 Z" fill="url(#reaver-cloak)" {...ol()} />
    {greaves('reaver', p)}
    {/* Ribbed lamellar warplate */}
    <path d="M9.4 12.8 L22.6 12.8 L21 24 L11 24 Z" fill="url(#reaver-body)" {...ol()} />
    {[14.5, 17.2, 19.8].map((y, i) => (
      <path key={i} d={`M11.4 ${y} Q16 ${y + 1.2} 20.6 ${y}`} stroke={p.light} strokeWidth="0.85" fill="none" opacity="0.78" />
    ))}
    <rect x="10.8" y="21.4" width="10.4" height="2" fill={p.accent} {...ol(HINK, 0.45)} />
    <path d="M14.2 23.4 L16 27.6 L17.8 23.4 Z" fill={p.accent} {...ol(HINK, 0.4)} />
    {/* Arms & jagged ivory pauldrons */}
    <rect x="6.5" y="14" width="3.2" height="9" rx="0.5" fill="url(#reaver-body)" {...ol()} />
    <rect x="22.3" y="14" width="3.2" height="9" rx="0.5" fill="url(#reaver-body)" {...ol()} />
    <path d="M4.6 14.8 Q8 10.2 11.2 14.6 Q7.8 16.8 4.6 14.8 Z" fill="url(#reaver-metal)" {...ol()} />
    <path d="M20.8 14.6 Q24 10.2 27.4 14.8 Q24.2 16.8 20.8 14.6 Z" fill="url(#reaver-metal)" {...ol()} />
    <path d="M5.8 13 L6.8 9.6 L8 12.8 Z" fill={p.steelL} {...ol(HINK, 0.45)} />
    <path d="M24 12.8 L25.2 9.6 L26.2 13 Z" fill={p.steelL} {...ol(HINK, 0.45)} />
    {/* Heavy cleaver blade */}
    <path d="M24.4 7 L27.6 8.4 L26.8 19.6 L24.4 19.6 Z" fill={p.steel} {...ol(HINK, 0.5)} />
    <line x1="26.4" y1="8.6" x2="26" y2="18.6" stroke={p.steelL} strokeWidth="0.6" opacity="0.7" />
    <rect x="23.2" y="19.6" width="4.4" height="1.6" fill={p.gold} {...ol(HINK, 0.4)} />
    {/* Smooth blank ivory war-helm with dark vertical iron nasal bar & dark slit (ZERO eyes/nose) */}
    <path d="M10.8 6.4 Q16 1.8 21.2 6.4 L20.4 13.6 Q16 15.2 11.6 13.6 Z" fill="url(#reaver-metal)" {...ol()} />
    <path d="M12.2 5.4 Q16 3.2 19.8 5.4" stroke="#fff" strokeWidth="0.55" opacity="0.45" fill="none" />
    {/* Iron forehead band + dark visor slit + vertical steel nasal ridge */}
    <rect x="11.2" y="7.4" width="9.6" height="1.5" fill={p.dark} />
    <rect x="12" y="8.6" width="8" height="1.6" fill={HINK} />
    <rect x="15.3" y="4.2" width="1.4" height="9.8" fill={p.dark} {...ol(HINK, 0.35)} />
    {/* Horned iron crest */}
    <path d="M11.6 5.4 Q9.2 2.2 11.8 3.6 Z" fill={p.steelL} {...ol(HINK, 0.45)} />
    <path d="M20.4 5.4 Q22.8 2.2 20.2 3.6 Z" fill={p.steelL} {...ol(HINK, 0.45)} />
  </>),

  // 5 · ASHEN PILGRIM — wide-brim hat casting deep shadow over blank wrapped cloak, lantern staff
  pilgrim: (p) => (<>
    {heroDefs('pilgrim', p)}
    <path d="M8.8 13.8 Q7.2 24 9.2 31 L22.8 31 Q24.8 24 23.2 13.8 Z" fill="url(#pilgrim-body)" {...ol()} />
    <path d="M8.8 13.8 Q7.2 24 9.2 31 L16 31 L16 13.8 Z" fill={HINK} opacity="0.3" />
    <line x1="16" y1="14.5" x2="16" y2="30.8" stroke={p.light} strokeWidth="0.55" opacity="0.35" />
    <rect x="10.4" y="19.8" width="11.2" height="1.9" fill="url(#pilgrim-gold)" {...ol(HINK, 0.45)} />
    {/* Shoulder capelet & high muffled scarf */}
    <path d="M9.2 13 Q16 11.2 22.8 13 L21.4 17.6 Q16 16.4 10.6 17.6 Z" fill={p.dark} {...ol()} />
    {/* Tall lantern staff */}
    <rect x="24.4" y="3.2" width="1.6" height="24.2" rx="0.4" fill="#443220" {...ol(HINK, 0.45)} />
    <path d="M25.2 27.4 L24.2 30.4 L26.2 30.4 Z" fill="#2c2014" />
    {lantern(23.5, 2.8, p.glow)}
    <path d="M21.8 14.2 L24.6 5.4" stroke={p.mid} strokeWidth="2.4" {...ol()} />
    {/* Shadowed faceless head beneath wide pilgrim brim (ZERO eyes) */}
    <ellipse cx="16" cy="9.8" rx="4.1" ry="3.8" fill={HINK} {...ol()} />
    <path d="M12.2 11.6 Q16 13.4 19.8 11.6 L19.4 13.4 Q16 14.6 12.6 13.4 Z" fill={p.mid} {...ol(HINK, 0.45)} />
    {/* Sculpted wide-brim hat */}
    <path d="M4.8 8 Q16 3.4 27.2 8 Q16 10.8 4.8 8 Z" fill={p.dark} {...ol()} />
    <path d="M10.8 6.8 Q16 2.2 21.2 6.8 L20.2 8.4 L11.8 8.4 Z" fill="url(#pilgrim-body)" {...ol()} />
    <rect x="11.6" y="7.5" width="8.8" height="1.3" fill="url(#pilgrim-gold)" {...ol(HINK, 0.35)} />
    <path d="M6.4 7.9 Q16 5.6 25.6 7.9" stroke={p.light} strokeWidth="0.55" opacity="0.4" fill="none" />
  </>),

  // 6 · TOWER WARDEN — fortress barbute helm (closed T-slit), massive gilded tower shield
  warden: (p) => (<>
    {heroDefs('warden', p)}
    {greaves('warden', p)}
    <path d="M8.8 12 L23.2 12 L21.6 24.2 L10.4 24.2 Z" fill="url(#warden-metal)" {...ol()} />
    <path d="M8.8 12 L16 12 L15.4 24.2 L10.4 24.2 Z" fill={HINK} opacity="0.28" />
    <rect x="5.4" y="13" width="3.4" height="9.5" rx="0.6" fill="url(#warden-body)" {...ol()} />
    <rect x="23.2" y="13" width="3.4" height="9.5" rx="0.6" fill="url(#warden-body)" {...ol()} />
    <ellipse cx="7.4" cy="13.2" rx="3.9" ry="3" fill="url(#warden-metal)" {...ol()} />
    <ellipse cx="24.6" cy="13.2" rx="3.9" ry="3" fill="url(#warden-metal)" {...ol()} />
    <path d="M5.4 12.2 Q7.4 11 9.4 12.2" stroke="#fff" strokeWidth="0.6" opacity="0.4" fill="none" />
    {/* Heavy closed-visor sallet helm (ZERO eyes) */}
    <path d="M9.6 5 Q16 1.6 22.4 5 L22 12.8 Q16 13.8 10 12.8 Z" fill="url(#warden-metal)" {...ol()} />
    <rect x="15.4" y="3" width="1.2" height="9.6" fill={p.steelL} opacity="0.55" />
    <path d="M10.8 7.5 L21.2 7.5 L21 9.4 L16.7 9.4 L16.7 12.2 L15.3 12.2 L15.3 9.4 L11 9.4 Z" fill={HINK} />
    <path d="M10.4 5.2 Q16 2.2 21.6 5.2" stroke="#fff" strokeWidth="0.6" opacity="0.45" fill="none" />
    {/* Towering fortress shield front-left */}
    <path d="M2.8 10.6 L13.8 10.6 Q14.4 22.2 8.2 27.6 Q2 22.2 2.8 10.6 Z" fill="url(#warden-cloak)" {...ol(HINK, 0.85)} />
    <path d="M2.8 10.6 L8.2 10.6 L8.2 27.6 Q3.4 22.2 2.8 10.6 Z" fill={HINK} opacity="0.28" />
    <line x1="8.2" y1="11.4" x2="8.2" y2="26.2" stroke={p.steelL} strokeWidth="1.1" opacity="0.55" />
    <line x1="3.4" y1="12.2" x2="13.2" y2="12.2" stroke="url(#warden-gold)" strokeWidth="1.2" />
    <circle cx="8.2" cy="17.8" r="2.2" fill="url(#warden-gold)" {...ol(HINK, 0.45)} />
    <circle cx="8.2" cy="17.8" r="0.9" fill={p.goldL} />
  </>),

  // 7 · BLADE DANCER — veiled shadow hood & scarf (ZERO eyes/mouth), crimson sash, twin curved daggers
  bladedancer: (p) => (<>
    {heroDefs('bladedancer', p)}
    <path d="M10.8 14 Q8.8 24 10.8 30.2 L21.2 30.2 Q23.2 24 21.2 14 Z" fill="url(#bladedancer-body)" {...ol()} />
    {greaves('bladedancer', p)}
    <path d="M10.2 13 L21.8 13 L20.4 23.2 L11.6 23.2 Z" fill="url(#bladedancer-body)" {...ol()} />
    {/* Flowing crimson sash */}
    <path d="M10.6 14.4 L21.2 19.6 L20.8 21.8 L10.4 16.6 Z" fill="url(#bladedancer-cloak)" {...ol(HINK, 0.45)} />
    <path d="M19.4 19.4 L23 23.6 L20.6 18.6 Z" fill={p.accent} {...ol(HINK, 0.4)} />
    <rect x="7" y="13.6" width="2.8" height="8" rx="0.5" fill="url(#bladedancer-body)" {...ol()} transform="rotate(14 8.4 17)" />
    <rect x="22.2" y="13.6" width="2.8" height="8" rx="0.5" fill="url(#bladedancer-body)" {...ol()} transform="rotate(-14 23.6 17)" />
    {/* Left curved dagger */}
    <g transform="rotate(20 6 20)">
      <path d="M5.2 17.8 L6.8 17.8 L6.4 26.8 L5.2 24.4 Z" fill={p.steelL} {...ol(HINK, 0.45)} />
      <rect x="4.2" y="16.4" width="3.6" height="1.4" fill="url(#bladedancer-gold)" {...ol(HINK, 0.4)} />
    </g>
    {/* Right curved dagger */}
    <g transform="rotate(-18 26 14)">
      <path d="M25.2 14.6 L26.8 14.6 L26.2 4.2 L24.8 7.6 Z" fill={p.steelL} {...ol(HINK, 0.45)} />
      <rect x="24.2" y="14.6" width="3.6" height="1.4" fill="url(#bladedancer-gold)" {...ol(HINK, 0.4)} />
    </g>
    {/* Shadowed assassin hood & trailing crimson headscarf — completely faceless */}
    <path d="M10.8 6 Q16 1.8 21.2 6 Q22 10.6 20.2 13.2 L11.8 13.2 Q10 10.6 10.8 6 Z" fill={p.dark} {...ol()} />
    <path d="M12.4 7.6 Q16 5.6 19.6 7.6 L19 12.2 L13 12.2 Z" fill={HINK} />
    <path d="M12.2 9.8 Q16 11.4 19.8 9.8 L19.4 12.6 Q16 13.6 12.6 12.6 Z" fill={p.accent} {...ol(HINK, 0.4)} />
    <path d="M20.4 6.6 Q24.6 7.4 23.8 12" stroke={p.accent} strokeWidth="1.6" fill="none" strokeLinecap="round" {...ol(HINK, 0.35)} />
  </>),

  // 8 · ECHOBINDER — floating choir cowl (empty dark hood), orbiting brass/violet harmonic rings
  echobinder: (p) => (<>
    {heroDefs('echobinder', p)}
    <ellipse cx="16" cy="15.5" rx="13.5" ry="13.5" fill={p.accent} opacity="0.12" />
    {/* Geometric resonance astrolabe rings */}
    <circle cx="16" cy="11" r="10.5" fill="none" stroke={p.goldL} strokeWidth="0.55" opacity="0.42" strokeDasharray="3 2" />
    <circle cx="16" cy="11" r="7.6" fill="none" stroke={p.accent} strokeWidth="0.65" opacity="0.55" />
    {/* Pleated dark choir robes */}
    <path d="M8.4 13 Q5.8 25.5 8.8 31 L23.2 31 Q26.2 25.5 23.6 13 Q20 9.4 16 9.4 Q12 9.4 8.4 13 Z" fill="url(#echobinder-body)" {...ol()} />
    <path d="M8.4 13 Q5.8 25.5 8.8 31 L16 31 L16 9.4 Q12 9.4 8.4 13 Z" fill={HINK} opacity="0.36" />
    {[11.4, 16, 20.6].map((x, i) => <path key={i} d={`M${x} 13.4 L${x} 30.8`} stroke={HINK} strokeWidth="0.55" opacity="0.5" />)}
    <path d="M10 24.4 Q16 26.6 22 24.4" stroke={p.goldL} strokeWidth="0.75" fill="none" opacity="0.75" />
    <rect x="10.6" y="17.2" width="10.8" height="2" fill="url(#echobinder-gold)" {...ol(HINK, 0.4)} />
    <path d="M13.6 18.2 L16 16 L18.4 18.2 L16 20.4 Z" fill={p.goldL} {...ol(HINK, 0.4)} />
    <path d="M8.8 13.4 L5.4 22" stroke={p.mid} strokeWidth="2.6" {...ol()} />
    <path d="M23.2 13.4 L26.6 22" stroke={p.mid} strokeWidth="2.6" {...ol()} />
    <circle cx="5.2" cy="22.4" r="1.6" fill={p.glow} style={{ filter: `drop-shadow(0 0 2.6px ${p.glow})` }} {...ol(HINK, 0.4)} />
    {/* Tall empty shadowed hood (ZERO eyes) */}
    <path d="M10.8 6 Q16 1.2 21.2 6 Q22.4 10.2 20 13 L12 13 Q9.6 10.2 10.8 6 Z" fill="url(#echobinder-metal)" {...ol()} />
    <path d="M12.5 8.8 Q16 5.8 19.5 8.8 L18.6 12.6 L13.4 12.6 Z" fill={HINK} />
    <path d="M14.4 6.2 L16 4.6 L17.6 6.2 L16 7.4 Z" fill={p.goldL} opacity="0.8" />
  </>),
};

const HERO_INFO = {
  vigil:      { name:'The Vigil Knight',         sub:'Last of an order that no longer exists.',         tags:['Plate','Crimson cape','Gold visor'],             stats:{ATK:4,DEF:5,DEX:2,TORCH:5}, spell:{name:'Bulwark',         cd:6,            color:'#80b0ff', desc:'Heal and raise DEF for a few turns.'} },
  hollow:     { name:'The Hollow Crusader',      sub:'His name dropped off somewhere on floor IV.',     tags:['Broken helm','Tattered cloak','Shattered visor'],stats:{ATK:6,DEF:3,DEX:1,TORCH:5}, spell:{name:'Siphon',          cd:6, rng:6,      color:'#9a60ff', desc:'Drain the nearest visible enemy.'} },
  inquisitor: { name:'The Wandering Inquisitor', sub:'She brought her own light. Of course she did.',   tags:['Hood','Lantern','Faith-locked'],                 stats:{ATK:3,DEF:2,DEX:4,TORCH:7}, spell:{name:'Lantern',         cd:5, rng:6, ar:1, color:'#f0b860', desc:'Burn a small cluster around a target.'} },
  reaver:     { name:'The Bone Reaver',          sub:'Wears what is left of better men.',               tags:['Bone helm','Spiked pauldrons','Iron oath'],      stats:{ATK:5,DEF:4,DEX:3,TORCH:5}, spell:{name:'Bone Storm',      cd:4, ar:2,      color:'#e8e0d0', desc:'Damage all nearby enemies.'} },
  pilgrim:    { name:'The Ashen Pilgrim',        sub:'A long walk. One wrong turn.',                    tags:['Wide-brim hat','Travel coat','Lantern staff'],   stats:{ATK:3,DEF:5,DEX:5,TORCH:8,HP:36}, spell:{name:'Sanctuary',       cd:7, ar:3,      color:'#d4be7a', desc:'Heal and reveal nearby ground.'} },
  warden:     { name:'The Tower Warden',         sub:'They built the gate. He stayed when it failed.',  tags:['Tower shield','Heavy plate','Unbroken'],         stats:{ATK:3,DEF:7,DEX:1,TORCH:5,HP:40}, spell:{name:'Iron Stand',      cd:6,            color:'#bcd6ff', desc:'Iron Skin, purge poison, slow nearby foes.'} },
  bladedancer:{ name:'The Blade Dancer',         sub:'She named both knives. She won’t say which.',     tags:['Twin daggers','Crimson sash','Crit strikes'],    stats:{ATK:5,DEF:2,DEX:6,TORCH:5}, spell:{name:'Echo Strike',     cd:4, rng:2,      color:'#ff8844', desc:'Strike the nearest enemy swiftly.'} },
  echobinder: { name:'The Echobinder',           sub:'She heard the depths first. Then she answered.',  tags:['Choir robe','Sonic wave','Glass cannon'],        stats:{ATK:4,DEF:1,DEX:3,TORCH:6}, spell:{name:'Sundering Chord', cd:5, rng:7, ar:1, color:'#c060ff', desc:'Sonic burst — damage + freeze.'} },
};
const HERO_ART_ORDER = ['vigil','hollow','inquisitor','reaver','pilgrim','warden','bladedancer','echobinder'];

// ═══════════════════════════════════════════════════════════════════════
// SVG builder + canvas rasteriser
// ═══════════════════════════════════════════════════════════════════════
const HERO_MARGIN = 4;
const HERO_VB = 32 + HERO_MARGIN * 2; // 40
export const HERO_OVERSCAN = HERO_MARGIN / 32; // 0.125

export function heroArtSVG(kind, px = 256) {
  const render = HERO_ART[kind] || HERO_ART.vigil;
  const p = HPAL[kind] || HPAL.vigil;
  return `<svg xmlns="http://www.w3.org/2000/svg" `
    + `viewBox="${-HERO_MARGIN} ${-HERO_MARGIN} ${HERO_VB} ${HERO_VB}" `
    + `width="${px}" height="${px}" style="overflow:visible">`
    + `<ellipse cx="16" cy="30.6" rx="8.8" ry="2.1" fill="#000" opacity="0.34"/>`
    + `${render(p)}</svg>`;
}

export function hasHeroArt(kind) { return !!HERO_ART[kind]; }

export function preloadHeroArt() {
  for (const kind of HERO_ART_ORDER) rasterPreload('hero:' + kind, () => heroArtSVG(kind, 256));
}

/** Draw hero `kind` into (x,y) at size×size. Returns false until decoded. */
export function drawVectorHero(ctx, x, y, size, kind) {
  if (!HERO_ART[kind]) return false;
  return rasterDraw(ctx, x, y, size, 'hero:' + kind, () => heroArtSVG(kind, 256), HERO_OVERSCAN);
}

export { HPAL, HERO_ART, HERO_INFO, HERO_ART_ORDER };
