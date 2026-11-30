/**
 * ParticleSystem — sparks, rings, hit flashes, floating combat text.
 */
import { COLOR, TIMING, TILE_SIZE } from '../config/constants.js';
import { prefersLeanCombatFx } from '../config/layoutMetrics.js';
import { getStatusMeta } from '../combat/StatusEffects.js';

const DEFAULT_MAX_PARTICLES = 256;

export class ParticleSystem {
  /**
   * @param {{ bus:object }} deps
   */
  constructor({ bus }) {
    this.bus = bus;
    /** @type {Array<object>} */
    this._particles = [];
    this._leanCombatFx = prefersLeanCombatFx();
    this._maxParticles = this._leanCombatFx ? 48 : DEFAULT_MAX_PARTICLES;
    this._wireEvents();
  }

  _wireEvents() {
    this.bus.on('entity:damaged', ({ entity, amount, isCrit }) => {
      if (amount <= 0) return;
      this.spawnDamageText(entity, amount, isCrit);
    });
    this.bus.on('entity:healed', ({ entity, amount }) => {
      if (amount <= 0) return;
      this.spawnHealText(entity, amount);
      this.spawnSparks(entity.renderX, entity.renderY, '#60d080', this._leanCombatFx ? 3 : 6, {
        spread: 0.55,
        life: 0.4,
        glow: !this._leanCombatFx
      });
    });
    this.bus.on('entity:status', ({ entity, status }) => {
      if (!entity) return;
      const meta = getStatusMeta(status);
      const col = meta?.color || '#ffffff';
      this.spawnSparks(entity.renderX, entity.renderY, col, this._leanCombatFx ? 4 : 7, {
        spread: 0.5,
        life: 0.45,
        glow: !this._leanCombatFx
      });
      // Floating label names the status (teaches what each colour means).
      if (meta?.name) {
        this._pushText({
          x: (entity.renderX + 0.5) * TILE_SIZE,
          y: entity.renderY * TILE_SIZE - 6,
          text: meta.name.toUpperCase(),
          color: col,
          stroke: '#10101a',
          scale: 0.8,
          life: 0.8
        });
      }
    });
    this.bus.on('entity:died', ({ entity }) => {
      const isBoss = entity.defId?.startsWith('boss_');
      const color = isBoss ? '#d4be7a' : entity.kind === 'enemy' ? '#6a5080' : '#1a1a1e';
      const count = this._leanCombatFx ? (isBoss ? 10 : 6) : (isBoss ? 18 : 12);
      this.spawnSparks(entity.renderX, entity.renderY, color, count, {
        spread: isBoss ? 1.6 : 1.2,
        life: isBoss ? 0.75 : 0.55,
        glow: !this._leanCombatFx
      });
      if (isBoss) this.spawnRingBurst(entity.renderX, entity.renderY, '#d4be7a', 0.55, 1.4);
    });
    this.bus.on('entity:xpGained', ({ entity, amount }) => {
      if (amount <= 0 || entity.kind !== 'player') return;
      this.spawnXPText(entity, amount);
      this.spawnSparks(entity.renderX, entity.renderY, '#80b0ff', 4, { spread: 0.5, life: 0.35 });
    });
    this.bus.on('entity:attacked', ({ target, damage, isCrit, isMiss, isBackstab, isFlank }) => {
      if (!target || isMiss) {
        if (target) this.spawnMissText(target);
        return;
      }
      if (damage > 0) {
        const color = isCrit ? '#ff6060' : '#c84848';
        this.spawnHitFlash(target.renderX, target.renderY, isCrit);
        const count = this._leanCombatFx ? (isCrit ? 5 : 3) : (isCrit ? 10 : 6);
        this.spawnSparks(target.renderX, target.renderY, color, count, {
          spread: isCrit ? 1.2 : 0.8,
          life: isCrit ? 0.45 : 0.32,
          glow: !this._leanCombatFx
        });
        if (isCrit) {
          this.spawnRingBurst(target.renderX, target.renderY, '#ff4040', 0.35);
          if (!this._leanCombatFx) this.spawnRingBurst(target.renderX, target.renderY, '#ffffff', 0.22, 0.85);
        }
        if (isBackstab || isFlank) {
          this._pushText({
            x: (target.renderX + 0.5) * TILE_SIZE,
            y: target.renderY * TILE_SIZE - 14,
            text: isBackstab ? 'BACKSTAB!' : 'FLANK!',
            color: '#ffd670',
            stroke: '#160c08',
            scale: 0.85,
            life: 0.72
          });
        }
      }
    });
    this.bus.on('combat:guard', ({ entity }) => {
      if (!entity) return;
      this.spawnRingBurst(entity.renderX, entity.renderY, '#f1d49a', 0.28, 0.75);
      this._pushText({
        x: (entity.renderX + 0.5) * TILE_SIZE,
        y: entity.renderY * TILE_SIZE - 8,
        text: 'GUARD',
        color: '#f1d49a',
        stroke: '#100c08',
        scale: 0.82,
        life: 0.62
      });
    });
    this.bus.on('combat:parry', ({ defender }) => {
      if (!defender) return;
      this.spawnRingBurst(defender.renderX, defender.renderY, '#fff5d0', 0.36, 1.05);
      this.spawnSparks(defender.renderX, defender.renderY, '#ffe082', this._leanCombatFx ? 5 : 12, {
        spread: 1.2, life: 0.42, glow: !this._leanCombatFx
      });
      this._pushText({
        x: (defender.renderX + 0.5) * TILE_SIZE,
        y: defender.renderY * TILE_SIZE - 12,
        text: 'PARRY!',
        color: '#fff5d0',
        stroke: '#241808',
        scale: 1.15,
        life: 0.82,
        pop: true
      });
    });
    this.bus.on('combat:wallSlam', ({ target }) => {
      if (!target) return;
      this.spawnRingBurst(target.renderX, target.renderY, '#d4be7a', 0.38, 1.0);
      this.spawnSparks(target.renderX, target.renderY, '#b8a898', this._leanCombatFx ? 5 : 10, {
        spread: 1.3, life: 0.45, glow: false
      });
      this._pushText({
        x: (target.renderX + 0.5) * TILE_SIZE,
        y: target.renderY * TILE_SIZE - 14,
        text: 'WALL SLAM!',
        color: '#ffb45c',
        stroke: '#1a0a06',
        scale: 1.05,
        life: 0.82,
        pop: true
      });
    });
    this.bus.on('combat:cleave', ({ target }) => {
      if (!target) return;
      this.spawnRingBurst(target.renderX, target.renderY, '#ffd070', 0.32, 1.15);
      this._pushText({
        x: (target.renderX + 0.5) * TILE_SIZE,
        y: target.renderY * TILE_SIZE - 14,
        text: 'CLEAVE!',
        color: '#ffd070',
        stroke: '#1a0c06',
        scale: 0.92,
        life: 0.72
      });
    });
    this.bus.on('crate:broken', ({ x, y, kind }) => {
      const col = kind === 'oil_barrel' ? '#ff7a30' : '#b8864a';
      this.spawnSparks(x, y, col, kind === 'oil_barrel' ? 16 : 8, {
        spread: kind === 'oil_barrel' ? 1.8 : 1.0, life: 0.5, glow: kind === 'oil_barrel'
      });
      if (kind === 'oil_barrel') {
        this.spawnRingBurst(x, y, '#ff6830', 0.45, 1.65);
        this._pushText({
          x: (x + 0.5) * TILE_SIZE,
          y: y * TILE_SIZE - 8,
          text: 'BLAST!',
          color: '#ff9440',
          stroke: '#1e0804',
          scale: 1.2,
          life: 0.8,
          pop: true
        });
      }
    });
    this.bus.on('combat:overdrive', ({ entity, name }) => {
      if (!entity) return;
      this.spawnRingBurst(entity.renderX, entity.renderY, '#ffe082', 0.52, 2.1);
      this.spawnRingBurst(entity.renderX, entity.renderY, '#ffffff', 0.32, 1.35);
      this.spawnSparks(entity.renderX, entity.renderY, '#ffd670', this._leanCombatFx ? 8 : 20, {
        spread: 1.9, life: 0.55, glow: !this._leanCombatFx
      });
      this._pushText({
        x: (entity.renderX + 0.5) * TILE_SIZE,
        y: entity.renderY * TILE_SIZE - 16,
        text: (name || 'OVERDRIVE!').toUpperCase(),
        color: '#fff5d0',
        stroke: '#2a1604',
        scale: 1.22,
        life: 0.95,
        pop: true
      });
    });
    this.bus.on('combat:hazardSlam', ({ target, label }) => {
      if (!target) return;
      this.spawnRingBurst(target.renderX, target.renderY, '#ff8844', 0.42, 1.35);
      this.spawnSparks(target.renderX, target.renderY, '#ffaa44', this._leanCombatFx ? 6 : 14, {
        spread: 1.5, life: 0.48, glow: !this._leanCombatFx
      });
      this._pushText({
        x: (target.renderX + 0.5) * TILE_SIZE,
        y: target.renderY * TILE_SIZE - 16,
        text: label || 'HAZARD SLAM!',
        color: '#ffae52',
        stroke: '#1e0804',
        scale: 1.12,
        life: 0.88,
        pop: true
      });
    });
    this.bus.on('combat:archetype', ({ target, label, color }) => {
      if (!target || !label) return;
      this._pushText({
        x: (target.renderX + 0.5) * TILE_SIZE,
        y: target.renderY * TILE_SIZE - 12,
        text: label,
        color: color || '#ffe082',
        stroke: '#140c08',
        scale: 0.88,
        life: 0.72
      });
    });
    this.bus.on('combat:streak', ({ entity, streak }) => {
      if (!entity || streak < 2) return;
      this._pushText({
        x: (entity.renderX + 0.5) * TILE_SIZE,
        y: entity.renderY * TILE_SIZE - 18,
        text: `STREAK x${streak}`,
        color: streak >= 4 ? '#ff9440' : '#ffe082',
        stroke: '#1a0c04',
        scale: Math.min(1.2, 0.88 + streak * 0.06),
        life: 0.82,
        pop: streak >= 3
      });
    });
    this.bus.on('item:used', ({ by }) => {
      this.spawnSparks(by.renderX, by.renderY, '#d0c050', this._leanCombatFx ? 4 : 8, {
        spread: 0.65,
        life: 0.4,
        glow: !this._leanCombatFx
      });
      this.spawnRingBurst(by.renderX, by.renderY, '#d4be7a', 0.28, 0.7);
    });
    this.bus.on('item:pickedUp', ({ by, item }) => {
      if (!by) return;
      const color = ParticleSystem._rarityColor(item?.rarity);
      const count = this._leanCombatFx
        ? (item?.rarity === 'epic' ? 9 : 5)
        : (item?.rarity === 'epic' ? 18 : 10);
      this.spawnSparks(by.renderX, by.renderY, color, count, {
        spread: item?.rarity === 'epic' ? 1.25 : 0.9,
        life: item?.rarity === 'epic' ? 0.62 : 0.45,
        glow: !this._leanCombatFx
      });
      this.spawnRingBurst(by.renderX, by.renderY, color, item?.rarity === 'epic' ? 0.48 : 0.32, 0.75);
      if (item?.rarity === 'rare' || item?.rarity === 'epic') {
        this.spawnRingBurst(by.renderX, by.renderY, '#ffffff', 0.24, 1.05);
      }
    });
    this.bus.on('spell:cast', ({ entity, fx }) => {
      if (!entity) return;
      this.spawnSpellBurst(entity, fx || {});
    });
  }

  spawnSpellBurst(caster, fx) {
    const color = fx.color || '#d4be7a';
    const cx = fx.center?.x ?? caster.renderX;
    const cy = fx.center?.y ?? caster.renderY;
    const radius = Math.max(1, fx.radius || 1);

    // Lean / Play Store: one ring + a few sparks — no multi-ring rune storms.
    if (this._leanCombatFx) {
      this.spawnRingBurst(caster.renderX, caster.renderY, color, 0.28, 0.9);
      this.spawnSparks(caster.renderX, caster.renderY, color, 4, {
        spread: 0.7, life: 0.35, glow: false
      });
      if (fx.target) {
        this.spawnSparks(fx.target.x, fx.target.y, color, 3, {
          spread: 0.55, life: 0.3, glow: false
        });
      }
      return;
    }

    this.spawnRingBurst(caster.renderX, caster.renderY, color, 0.42, 1.1);
    const spellScale = 1;
    this.spawnSparks(caster.renderX, caster.renderY, color, Math.max(6, Math.round(16 * spellScale)), {
      spread: 1.1,
      life: 0.55,
      glow: true
    });

    if (fx.kind === 'hollow' && fx.target) {
      this._pushBeam(caster.renderX, caster.renderY, fx.target.x, fx.target.y, color, 0.34, 5);
      this.spawnRingBurst(fx.target.x, fx.target.y, '#c080ff', 0.46, 1.0);
      this.spawnSparks(fx.target.x, fx.target.y, '#9a60ff', Math.max(6, Math.round(18 * spellScale)), { spread: 1.15, life: 0.62, glow: true });
    } else if (fx.kind === 'inquisitor') {
      this._pushRune(cx, cy, color, radius, 0.62, 'flare');
      this.spawnRingBurst(cx, cy, color, 0.56, 1.7 + radius * 0.35);
      this.spawnSparks(cx, cy, '#ff8844', Math.max(8, Math.round(26 * spellScale)), { spread: 1.8, life: 0.7, glow: true });
    } else if (fx.kind === 'reaver') {
      this._pushRune(cx, cy, color, radius, 0.55, 'storm');
      for (let i = 0; i < 3; i++) this.spawnRingBurst(cx, cy, i % 2 ? '#8a8098' : color, 0.46 + i * 0.08, 1.2 + i * 0.55);
      this.spawnSparks(cx, cy, '#e8e0d0', Math.max(8, Math.round(24 * spellScale)), { spread: 2.0, life: 0.58, glow: true });
    } else if (fx.kind === 'pilgrim') {
      this._pushRune(cx, cy, color, radius, 0.72, 'sanctuary');
      this.spawnRingBurst(cx, cy, color, 0.72, 1.8 + radius * 0.35);
      this.spawnSparks(cx, cy, '#fff2c0', Math.max(7, Math.round(20 * spellScale)), { spread: 1.6, life: 0.75, glow: true });
    } else if (fx.kind === 'warden') {
      this._pushRune(cx, cy, '#bcd6ff', radius, 0.68, 'ward');
      for (let i = 0; i < 4; i++) this.spawnRingBurst(cx, cy, i % 2 ? '#5a8ed8' : color, 0.44 + i * 0.06, 1.1 + i * 0.34);
      this.spawnSparks(cx, cy, '#d8ecff', Math.max(6, Math.round(18 * spellScale)), { spread: 1.3, life: 0.72, glow: true });
    } else if (fx.kind === 'bladedancer' && fx.target) {
      this._pushBeam(caster.renderX, caster.renderY, fx.target.x, fx.target.y, '#ff8844', 0.22, 3);
      this._pushBeam(caster.renderX, caster.renderY, fx.target.x, fx.target.y, '#ffe0a0', 0.18, 4);
      this.spawnSparks(fx.target.x, fx.target.y, '#ffb060', Math.max(9, Math.round(28 * spellScale)), { spread: 1.15, life: 0.46, glow: true });
    } else if (fx.kind === 'echobinder') {
      this._pushRune(cx, cy, '#c060ff', radius, 0.64, 'storm');
      this.spawnRingBurst(cx, cy, '#c060ff', 0.52, 1.7 + radius * 0.45);
      this.spawnRingBurst(cx, cy, '#bcd6ff', 0.42, 1.2 + radius * 0.25);
      this.spawnSparks(cx, cy, '#d8a0ff', Math.max(8, Math.round(24 * spellScale)), { spread: 1.7, life: 0.66, glow: true });
    } else {
      this._pushRune(cx, cy, color, radius, 0.58, 'ward');
      this.spawnRingBurst(cx, cy, '#80b0ff', 0.58, 1.45);
    }
  }

  spawnHitFlash(tileX, tileY, strong = false) {
    const life = strong ? 0.18 : 0.12;
    const cx = (tileX + 0.5) * TILE_SIZE;
    const cy = (tileY + 0.5) * TILE_SIZE;
    if (this._particles.length >= this._maxParticles) this._particles.shift();
    this._particles.push({
      kind: 'flash',
      x: cx, y: cy,
      vx: 0, vy: 0,
      life, maxLife: life,
      size: TILE_SIZE * (strong ? 1.05 : 0.85),
      color: strong ? '#ffffff' : '#ffd0a8'
    });
  }

  spawnRingBurst(tileX, tileY, color, life = 0.35, scale = 1) {
    const cx = (tileX + 0.5) * TILE_SIZE;
    const cy = (tileY + 0.5) * TILE_SIZE;
    if (this._particles.length >= this._maxParticles) this._particles.shift();
    this._particles.push({
      kind: 'ring',
      x: cx, y: cy,
      vx: 0, vy: 0,
      life, maxLife: life,
      color,
      size: TILE_SIZE * 0.2 * scale,
      maxSize: TILE_SIZE * 0.55 * scale
    });
  }

  spawnSparks(tileX, tileY, color, count = 6, opts = {}) {
    const spread = opts.spread ?? 0.8;
    const life = opts.life ?? 0.35;
    const glow = opts.glow ?? false;
    const cx = (tileX + 0.5) * TILE_SIZE;
    const cy = (tileY + 0.5) * TILE_SIZE;
    for (let i = 0; i < count; i++) {
      if (this._particles.length >= this._maxParticles) break;
      const a = Math.random() * Math.PI * 2;
      const sp = Math.random() * spread * TILE_SIZE;
      this._particles.push({
        kind: 'spark',
        x: cx, y: cy,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - TILE_SIZE * 0.45,
        life, maxLife: life,
        color,
        size: 2 + Math.random() * (glow ? 3 : 2),
        glow
      });
    }
  }

  spawnDamageText(entity, amount, isCrit) {
    this._pushText({
      x: (entity.renderX + 0.5) * TILE_SIZE,
      y: entity.renderY * TILE_SIZE - 4,
      text: String(amount),
      color: isCrit ? COLOR.textCrit : '#f0e8e8',
      stroke: '#1a0810',
      scale: isCrit ? 1.55 : 1.05,
      life: TIMING.damageNumberLife / 1000,
      pop: isCrit
    });
  }

  spawnHealText(entity, amount) {
    this._pushText({
      x: (entity.renderX + 0.5) * TILE_SIZE,
      y: entity.renderY * TILE_SIZE,
      text: `+${amount}`,
      color: COLOR.textHeal,
      stroke: '#0a2010',
      scale: 1.05,
      life: TIMING.damageNumberLife / 1000
    });
  }

  spawnXPText(entity, amount) {
    this._pushText({
      x: (entity.renderX + 0.5) * TILE_SIZE,
      y: entity.renderY * TILE_SIZE - 6,
      text: `+${amount} XP`,
      color: COLOR.textXP,
      stroke: '#101828',
      scale: 0.95,
      life: (TIMING.damageNumberLife + 200) / 1000
    });
  }

  spawnMissText(entity) {
    this._pushText({
      x: (entity.renderX + 0.5) * TILE_SIZE,
      y: entity.renderY * TILE_SIZE,
      text: 'MISS',
      color: '#9090a8',
      stroke: '#181820',
      scale: 0.85,
      life: 0.55
    });
  }

  _pushText({ x, y, text, color, stroke, scale, life, pop = false }) {
    if (this._particles.length >= this._maxParticles) this._particles.shift();
    // Stagger overlapping combat popups vertically so buff labels and damage numbers remain crisp.
    let sy = y;
    for (let attempt = 0; attempt < 4; attempt++) {
      const collides = this._particles.some(
        (p) => p.kind === 'text' && Math.abs(p.x - x) < 34 && Math.abs(p.y - sy) < 16
      );
      if (!collides) break;
      sy -= 17;
    }
    this._particles.push({
      kind: 'text', x, y: sy, text, color, stroke, scale, pop,
      vx: (Math.random() - 0.5) * 10,
      vy: -36,
      life, maxLife: life
    });
  }

  _pushBeam(x0, y0, x1, y1, color, life, width = 4) {
    if (this._particles.length >= this._maxParticles) this._particles.shift();
    this._particles.push({
      kind: 'beam',
      x: (x0 + 0.5) * TILE_SIZE,
      y: (y0 + 0.5) * TILE_SIZE,
      x2: (x1 + 0.5) * TILE_SIZE,
      y2: (y1 + 0.5) * TILE_SIZE,
      vx: 0, vy: 0,
      life, maxLife: life,
      color,
      size: width
    });
  }

  _pushRune(tileX, tileY, color, radiusTiles, life, variant) {
    if (this._particles.length >= this._maxParticles) this._particles.shift();
    this._particles.push({
      kind: 'rune',
      x: (tileX + 0.5) * TILE_SIZE,
      y: (tileY + 0.5) * TILE_SIZE,
      vx: 0, vy: 0,
      life, maxLife: life,
      color,
      size: TILE_SIZE * Math.max(0.7, radiusTiles * 0.55),
      variant
    });
  }

  /** @param {number} dt seconds */
  update(dt) {
    const list = this._particles;
    this._leanCombatFx = prefersLeanCombatFx();
    this._maxParticles = this._leanCombatFx ? 48 : DEFAULT_MAX_PARTICLES;
    if (list.length > this._maxParticles) {
      list.splice(0, list.length - this._maxParticles);
    }
    let write = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'spark') {
        p.vy += 140 * dt;
        p.vx *= 1 - dt * 2.5;
      } else if (p.kind === 'text') {
        p.vy *= 1 - dt * 1.2;
      }
      list[write++] = p;
    }
    list.length = write;
  }

  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {{ x:number, y:number }} cameraOffset
   */
  render(ctx, cameraOffset = { x: 0, y: 0 }) {
    if (this._leanCombatFx) {
      this._renderLean(ctx, cameraOffset);
      return;
    }
    ctx.save();
    ctx.translate(cameraOffset.x, cameraOffset.y);
    if (cameraOffset.zoom && cameraOffset.zoom !== 1) ctx.scale(cameraOffset.zoom, cameraOffset.zoom);
    for (const p of this._particles) {
      const t = Math.max(0, p.life / p.maxLife);
      const alpha = p.kind === 'text' ? Math.min(1, t * 1.4) : t;
      ctx.save();
      ctx.globalAlpha = alpha;

      if (p.kind === 'spark') {
        const r = p.size / 2;
        if (p.glow && !this._leanCombatFx) {
          ctx.globalAlpha = alpha * 0.35;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = alpha;
        }
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'ring') {
        const grow = 1 - t;
        const rad = p.size + (p.maxSize - p.size) * grow;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2 + grow * 2;
        ctx.globalAlpha = alpha * 0.7;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'flash') {
        const s = p.size * (1 + (1 - t) * 0.15);
        ctx.globalAlpha = alpha * 0.55;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      } else if (p.kind === 'beam') {
        const pulse = 1 - t;
        ctx.globalAlpha = alpha * 0.35;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = (p.size + pulse * 5) * 1.9;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        const mx = (p.x + p.x2) / 2;
        const my = (p.y + p.y2) / 2 - TILE_SIZE * 0.18;
        ctx.quadraticCurveTo(mx, my, p.x2, p.y2);
        ctx.stroke();
        ctx.globalAlpha = alpha * 0.92;
        ctx.lineWidth = p.size + pulse * 4;
        ctx.stroke();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = '#fff2c0';
        ctx.lineWidth = Math.max(1, p.size * 0.35);
        ctx.stroke();
      } else if (p.kind === 'rune') {
        const grow = 0.75 + (1 - t) * 0.55;
        const rad = p.size * grow;
        ctx.translate(p.x, p.y);
        ctx.rotate((1 - t) * Math.PI * (p.variant === 'storm' ? 1.6 : 0.35));
        ctx.globalAlpha = alpha * 0.24;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.variant === 'sanctuary' ? 7 : 5;
        ctx.beginPath();
        ctx.arc(0, 0, rad, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = alpha * 0.62;
        ctx.lineWidth = p.variant === 'sanctuary' ? 3 : 2;
        ctx.stroke();
        ctx.globalAlpha = alpha * 0.42;
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI * 2 * i) / 6;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * rad * 0.28, Math.sin(a) * rad * 0.28);
          ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
          ctx.stroke();
        }
        if (p.variant === 'flare') {
          ctx.globalAlpha = alpha * 0.22;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(0, 0, rad * 0.72, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const pop = p.pop ? 1 + (1 - t) * 0.35 : 1;
        const px = 14 * (p.scale ?? 1) * pop;
        ctx.font = `bold ${px}px "Courier New", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (p.stroke) {
          ctx.strokeStyle = p.stroke;
          ctx.lineWidth = 3;
          ctx.strokeText(p.text, p.x, p.y);
        }
        ctx.fillStyle = p.color;
        ctx.fillText(p.text, p.x, p.y);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  _renderLean(ctx, cameraOffset = { x: 0, y: 0 }) {
    ctx.save();
    ctx.translate(cameraOffset.x, cameraOffset.y);
    if (cameraOffset.zoom && cameraOffset.zoom !== 1) ctx.scale(cameraOffset.zoom, cameraOffset.zoom);
    for (const p of this._particles) {
      const t = Math.max(0, p.life / p.maxLife);
      const alpha = p.kind === 'text' ? Math.min(1, t * 1.4) : t;
      ctx.globalAlpha = alpha;

      if (p.kind === 'spark') {
        const r = p.size / 2;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'ring') {
        const grow = 1 - t;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2 + grow * 1.5;
        ctx.globalAlpha = alpha * 0.65;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size + (p.maxSize - p.size) * grow, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'flash') {
        const s = p.size * (1 + (1 - t) * 0.1);
        ctx.globalAlpha = alpha * 0.45;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      } else if (p.kind === 'beam') {
        const pulse = 1 - t;
        ctx.globalAlpha = alpha * 0.85;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size + pulse * 3;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x2, p.y2);
        ctx.stroke();
      } else if (p.kind === 'rune') {
        const grow = 0.75 + (1 - t) * 0.45;
        ctx.globalAlpha = alpha * 0.5;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * grow, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        const px = 14 * (p.scale ?? 1);
        ctx.font = `bold ${px}px "Courier New", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (p.stroke) {
          ctx.strokeStyle = p.stroke;
          ctx.lineWidth = 3;
          ctx.strokeText(p.text, p.x, p.y);
        }
        ctx.fillStyle = p.color;
        ctx.fillText(p.text, p.x, p.y);
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  clear() {
    this._particles.length = 0;
  }

  static _rarityColor(rarity) {
    switch (rarity) {
      case 'uncommon': return COLOR.itemUncommon;
      case 'rare': return COLOR.itemRare;
      case 'epic': return COLOR.itemEpic;
      default: return COLOR.goldHi;
    }
  }
}
