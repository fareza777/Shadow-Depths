/**
 * CharacterSelect — pick one of the 5 hero variants before a run begins.
 *
 * Carousel layout (matches hero-sprites.jsx mock):
 *   1. Top bar: ◀ back · CHOOSE YOUR VIGIL · "1 / 5" slot indicator
 *   2. Big portrait inside brass-bordered well with corner rivets
 *   3. Hero name (huge spaced serif) + italic subtitle
 *   4. 3 tag chips (iron plate pills)
 *   5. Stats row — ATK / DEF / DEX / TORCH (big numbers + small caps label)
 *   6. PREV  · CHOOSE · NEXT row at the bottom
 *
 * On CHOOSE: persists chosen kind to meta.settings.lastHero and emits
 * `request:newRun` with `{ heroKind }` so Game.newRun forwards it to
 * GameScene → Player.
 */
import {
  CANVAS_WIDTH, CANVAS_HEIGHT, IS_LANDSCAPE,
  FONT_DISPLAY, FONT_BODY, FONT_MONO, uiSize
} from '../config/constants.js';
import { Layout } from '../config/layoutMetrics.js';
import { HERO_SPELLS } from '../config/heroSpells.js';
import { HERO_ORDER, HERO_DEFS } from '../rendering/heroSprites.js';
import { heroPassiveLabel } from '../gameplay/heroPassives.js';
import {
  drawIronPanel, drawIronPlate, drawIronActionButton,
  drawBrassRivet, drawSpacedText, drawFittedSpacedText, IRON_PALETTE
} from './ironPanel.js';
import { t } from '../content/i18n.js';

export class CharacterSelect {
  /** @param {{ bus: object, metaProgress?: object }} deps */
  constructor({ bus, metaProgress }) {
    this.bus = bus;
    this.meta = metaProgress || null;
    this.open = false;
    this.index = 0;
    this._mode = 'normal'; // forwarded to request:newRun
    bus.on('scene:switched', ({ to }) => {
      if (to !== 'title') this.hide();
    });
  }

  /**
   * Show the picker. `mode` is forwarded to the eventual request:newRun so
   * Daily Seed can use the same picker.
   * @param {{ mode?: string }} [opts]
   */
  show(opts = {}) {
    this.open = true;
    this._mode = opts.mode || 'normal';
    this._seed = opts.seed;
    // Default to last-chosen hero (if any).
    const last = this.meta?.state?.settings?.lastHero;
    if (last && HERO_ORDER.includes(last)) {
      this.index = HERO_ORDER.indexOf(last);
    } else {
      this.index = 0;
    }
  }
  hide() { this.open = false; }
  toggle() { this.open ? this.hide() : this.show(); }

  currentKind() { return HERO_ORDER[this.index]; }
  currentDef()  { return HERO_DEFS[this.currentKind()]; }

  // --- input -------------------------------------------------------
  handleInput(action) {
    if (!this.open) return false;
    switch (action.type) {
      case 'move':
        if (action.dx === -1) this._prev();
        else if (action.dx === 1) this._next();
        return true;
      case 'confirm':
      case 'pickup':
        this._choose();
        return true;
      case 'escape':
      case 'inventory':
      case 'vigil':
        this.hide();
        return true;
      default:
        return true;
    }
  }

  handleCanvasTap(canvasX, canvasY) {
    if (!this.open) return false;
    if (this._insideHeaderBack(canvasX, canvasY)) {
      this.hide();
      return true;
    }
    // 1. Bottom action row — PREV / CHOOSE / NEXT.
    const b = this._buttonLayout();
    if (CharacterSelect._inside(canvasX, canvasY, b.prev))   { this._prev();  return true; }
    if (CharacterSelect._inside(canvasX, canvasY, b.choose)) { this._choose(); return true; }
    if (CharacterSelect._inside(canvasX, canvasY, b.next))   { this._next();  return true; }
    // 1b. Optional Iron Seal ascension toggle pill inside dossier.
    if (this._sealBtnRect && CharacterSelect._inside(canvasX, canvasY, this._sealBtnRect)) {
      const maxSeal = this.meta?.maxUnlockedIronSeal?.() || 0;
      if (maxSeal > 0 && this.meta) {
        const cur = Number(this.meta.state?.settings?.ironSeal || 0);
        this.meta.setSetting('ironSeal', (cur + 1) % (maxSeal + 1));
      }
      return true;
    }
    // 2. Whole carousel area — left half = prev, right half = next.
    //    Generous hit zones make this work even on very small screens
    //    where the labelled side buttons are hard to hit accurately.
    const buttonRowTop = b.prev.y - 8;
    const headerBottom = 60;
    if (canvasY >= headerBottom && canvasY <= buttonRowTop) {
      const mid = CANVAS_WIDTH / 2;
      if (canvasX < mid) { this._prev(); return true; }
      this._next();
      return true;
    }
    return true;
  }

  _prev()  { this.index = (this.index - 1 + HERO_ORDER.length) % HERO_ORDER.length; }
  _next()  { this.index = (this.index + 1) % HERO_ORDER.length; }
  _choose() {
    const kind = this.currentKind();
    if (this.meta) this.meta.setSetting('lastHero', kind);
    this.hide();
    const payload = { heroKind: kind, mode: this._mode };
    if (this._seed != null) payload.seed = this._seed;
    this.bus.emit('request:newRun', payload);
  }

  static _inside(x, y, r) { return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h; }

  _insideHeaderBack(x, y) { return x >= 6 && x <= 54 && y >= 14 && y <= 58; }

  // --- geometry ----------------------------------------------------
  _portraitRect() {
    const w = IS_LANDSCAPE ? 200 : 240;
    const h = w;
    return {
      x: (CANVAS_WIDTH - w) / 2,
      y: IS_LANDSCAPE ? 78 : 96,
      w, h
    };
  }

  _buttonLayout() {
    const screenH = Layout.canvasH || CANVAS_HEIGHT;
    const baseY = screenH - (IS_LANDSCAPE ? 60 : 76);
    const btnH = IS_LANDSCAPE ? 44 : 56;
    const sideW = 64;
    const gap = 8;
    const mainW = CANVAS_WIDTH - sideW * 2 - gap * 2 - 24;
    return {
      prev:   { x: 12,                          y: baseY, w: sideW, h: btnH },
      choose: { x: 12 + sideW + gap,            y: baseY, w: mainW, h: btnH },
      next:   { x: CANVAS_WIDTH - sideW - 12,   y: baseY, w: sideW, h: btnH }
    };
  }

  // --- render ------------------------------------------------------
  render(renderer) {
    if (!this.open) return;
    const screenH = Layout.canvasH || CANVAS_HEIGHT;
    const seal = Number(this.meta?.state?.settings?.ironSeal || 0);
    const mastery = this.meta?.heroMasteryInfo?.(this.currentKind());
    const uiKey = `char-ui|${this.index}|${CANVAS_WIDTH}|${screenH}|${Layout.dpr || 1}|s${seal}|m${mastery?.rank || 1}:${mastery?.into || 0}`;
    const paintStatic = () => {
      drawIronPanel(renderer.ctx, 0, 0, CANVAS_WIDTH, screenH);
      this._renderHeader(renderer);
      this._renderInfo(renderer);
      this._renderButtons(renderer);
    };
    if (typeof renderer.drawCachedScreenLayerOnce === 'function') {
      renderer.drawCachedScreenLayerOnce('char-select-ui', uiKey, paintStatic);
    } else {
      paintStatic();
    }
    this._renderPortrait(renderer);
  }

  _renderHeader(r) {
    const ctx = r.ctx;
    drawIronPlate(ctx, 10, 18, 38, 38, { rivets: true });
    r.drawText('◀', 29, 37, {
      size: uiSize(18), align: 'center', baseline: 'middle',
      family: FONT_DISPLAY, color: IRON_PALETTE.brass
    });

    ctx.save();
    ctx.font = `bold ${uiSize(13)}px ${FONT_DISPLAY}`;
    ctx.fillStyle = IRON_PALETTE.brass;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawFittedSpacedText(ctx, t('char.choose'), CANVAS_WIDTH / 2, 37,
      CANVAS_WIDTH - 132, 3);
    ctx.restore();

    // Slot indicator (1 / 5) on the right.
    r.drawText(`${this.index + 1} / ${HERO_ORDER.length}`,
      CANVAS_WIDTH - 16, 37, {
        size: uiSize(12), align: 'right', baseline: 'middle',
        family: FONT_MONO, color: IRON_PALETTE.boneDim
      });
  }

  _renderPortrait(r) {
    const ctx = r.ctx;
    const p = this._portraitRect();
    // Recessed well with radial vignette.
    const pg = ctx.createRadialGradient(
      p.x + p.w / 2, p.y + p.h * 0.3, 4,
      p.x + p.w / 2, p.y + p.h / 2, p.w * 0.8);
    pg.addColorStop(0, IRON_PALETTE.plate2);
    pg.addColorStop(1, IRON_PALETTE.ink);
    ctx.fillStyle = pg;
    ctx.fillRect(p.x, p.y, p.w, p.h);
    // Brass border + crisp outer rim (zero shadowBlur).
    ctx.save();
    ctx.strokeStyle = IRON_PALETTE.brass + '44';
    ctx.lineWidth = 5;
    ctx.strokeRect(p.x - 1, p.y - 1, p.w + 2, p.h + 2);
    ctx.strokeStyle = IRON_PALETTE.brass;
    ctx.lineWidth = 2;
    ctx.strokeRect(p.x + 1, p.y + 1, p.w - 2, p.h - 2);
    ctx.restore();
    // Hero sprite — slight inset + downward bias so tall helmet plumes stay inside the brass frame.
    const sprSize = p.w - 34;
    r.sprites.draw(`hero_${this.currentKind()}`, ctx,
      p.x + (p.w - sprSize) / 2,
      p.y + (p.h - sprSize) / 2 + 4,
      { size: sprSize });
    // Corner brass rivets.
    drawBrassRivet(ctx, p.x + 6, p.y + 6, 3);
    drawBrassRivet(ctx, p.x + p.w - 6, p.y + 6, 3);
    drawBrassRivet(ctx, p.x + 6, p.y + p.h - 6, 3);
    drawBrassRivet(ctx, p.x + p.w - 6, p.y + p.h - 6, 3);

    // Carousel arrows (faint hints flanking the portrait).
    ctx.save();
    ctx.font = `${uiSize(32)}px ${FONT_DISPLAY}`;
    ctx.fillStyle = IRON_PALETTE.brass;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 0.55;
    ctx.fillText('◀', p.x - 22, p.y + p.h / 2);
    ctx.fillText('▶', p.x + p.w + 22, p.y + p.h / 2);
    ctx.restore();
  }

  _renderInfo(r) {
    const ctx = r.ctx;
    const def = this.currentDef();
    const p = this._portraitRect();

    // Hero name — big spaced serif (zero shadowBlur).
    const nameY = p.y + p.h + 24;
    ctx.save();
    ctx.font = `bold ${uiSize(20)}px ${FONT_DISPLAY}`;
    ctx.fillStyle = IRON_PALETTE.bone;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawFittedSpacedText(ctx, def.name.toUpperCase(), CANVAS_WIDTH / 2, nameY,
      CANVAS_WIDTH - 48, 1.4);
    ctx.restore();

    // Italic subtitle.
    r.drawText(def.subtitle,
      CANVAS_WIDTH / 2, nameY + 22, {
        size: uiSize(11), italic: true, align: 'center',
        family: FONT_BODY, color: IRON_PALETTE.boneDim
      });

    const roleY = nameY + 40;
    drawIronPlate(ctx, CANVAS_WIDTH / 2 - 42, roleY, 84, 18, { rivets: false });
    ctx.save();
    ctx.font = `bold ${uiSize(9)}px ${FONT_DISPLAY}`;
    ctx.fillStyle = IRON_PALETTE.brass;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawSpacedText(ctx, (def.role || 'WANDERER').toUpperCase(),
      CANVAS_WIDTH / 2, roleY + 9, 1.5);
    ctx.restore();

    // 3 tag chips — measure true spaced width so pills never collide or overflow.
    const tagsY = nameY + 64;
    const tagSpacing = 1.2;
    let tagFontSize = uiSize(8.5);
    const maxTagsTotal = CANVAS_WIDTH - 28;
    const measureChipWidths = (fSize, spacing) => {
      ctx.font = `bold ${fSize}px ${FONT_DISPLAY}`;
      return def.tags.map((tag) => {
        const up = tag.toUpperCase();
        return Math.ceil(ctx.measureText(up).width + Math.max(0, up.length - 1) * spacing + 16);
      });
    };
    let chipW = measureChipWidths(tagFontSize, tagSpacing);
    const chipGap = 6;
    let total = chipW.reduce((a, b) => a + b, 0) + (def.tags.length - 1) * chipGap;
    while (total > maxTagsTotal && tagFontSize > 8) {
      tagFontSize -= 0.5;
      chipW = measureChipWidths(tagFontSize, 0.8);
      total = chipW.reduce((a, b) => a + b, 0) + (def.tags.length - 1) * chipGap;
    }
    const usedSpacing = tagFontSize < uiSize(8.5) ? 0.8 : tagSpacing;
    let cx = (CANVAS_WIDTH - total) / 2;
    for (let i = 0; i < def.tags.length; i++) {
      drawIronPlate(ctx, cx, tagsY, chipW[i], 22, { rivets: false });
      ctx.save();
      ctx.font = `bold ${tagFontSize}px ${FONT_DISPLAY}`;
      ctx.fillStyle = IRON_PALETTE.brass;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawSpacedText(ctx, def.tags[i].toUpperCase(),
        cx + chipW[i] / 2, tagsY + 11, usedSpacing);
      ctx.restore();
      cx += chipW[i] + chipGap;
    }

    const spellY = tagsY + 34;
    this._renderSpellCard(r, def, spellY);

    const passiveY = spellY + 56;
    r.drawText(heroPassiveLabel(def.kind), CANVAS_WIDTH / 2, passiveY, {
      size: uiSize(10), italic: true, align: 'center',
      family: FONT_BODY, color: IRON_PALETTE.bone
    });

    // Stat strip — HP / ATK / DEF / DEX / TORCH.
    const statsY = passiveY + 24;
    const cells = [
      ['HP',    def.stats.hp ?? 30],
      ['ATK',   def.stats.atk],
      ['DEF',   def.stats.def],
      ['DEX',   def.stats.dex],
      ['TORCH', def.stats.torchRadius]
    ];
    const cellW = (CANVAS_WIDTH - 32) / cells.length;
    for (let i = 0; i < cells.length; i++) {
      const cx2 = 16 + i * cellW;
      r.drawText(String(cells[i][1]), cx2 + cellW / 2, statsY + 8, {
        size: uiSize(22), bold: true, align: 'center', baseline: 'middle',
        family: FONT_MONO, color: IRON_PALETTE.bone
      });
      ctx.save();
      ctx.font = `${uiSize(9)}px ${FONT_DISPLAY}`;
      ctx.fillStyle = IRON_PALETTE.boneDim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawSpacedText(ctx, cells[i][0],
        cx2 + cellW / 2, statsY + 30, 2);
      ctx.restore();
      // hairline divider between cells.
      if (i > 0) {
        ctx.fillStyle = IRON_PALETTE.plate2;
        ctx.fillRect(cx2, statsY - 2, 1, 44);
      }
    }

    // Fill lower space cleanly in portrait mode: tactical dossier + 8-hero selector dots.
    const btns = this._buttonLayout();
    const dossierY = statsY + 56;
    const availH = btns.choose.y - dossierY - 34;
    if (!IS_LANDSCAPE && availH >= 64) {
      this._renderTacticalDossier(r, def, dossierY, Math.min(118, availH));
    }
    if (!IS_LANDSCAPE) {
      const dotY = btns.choose.y - 18;
      const dotStep = 18;
      const dotStart = CANVAS_WIDTH / 2 - ((HERO_ORDER.length - 1) * dotStep) / 2;
      ctx.save();
      for (let i = 0; i < HERO_ORDER.length; i++) {
        const dx = dotStart + i * dotStep;
        const active = i === this.index;
        ctx.fillStyle = active ? IRON_PALETTE.brass : IRON_PALETTE.plate2;
        ctx.beginPath();
        ctx.arc(dx, dotY, active ? 4 : 2.5, 0, Math.PI * 2);
        ctx.fill();
        if (active) {
          ctx.strokeStyle = '#fff5d0';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  _renderTacticalDossier(r, def, y, h) {
    const ctx = r.ctx;
    const x = 24;
    const w = CANVAS_WIDTH - 48;
    drawIronPlate(ctx, x, y, w, h, { rivets: true });
    ctx.save();
    ctx.font = `bold ${uiSize(8.5)}px ${FONT_DISPLAY}`;
    ctx.fillStyle = IRON_PALETTE.brass;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    drawSpacedText(ctx, 'VIGIL DOSSIER', CANVAS_WIDTH / 2, y + 10, 2);
    ctx.restore();

    // Subtle brass divider.
    ctx.fillStyle = 'rgba(212,172,108,0.28)';
    ctx.fillRect(x + 28, y + 26, w - 56, 1);

    const roleTips = {
      vigil: 'Endures heavy blows and holds chokepoints with steady armor.',
      hollow: 'High melee strike power; sustains through relentless kills.',
      inquisitor: 'Wide torchlight reveals threats early and controls rooms.',
      reaver: 'Punishes packs up close; grows stronger right after each kill.',
      pilgrim: 'Broadest lantern vision and nimble evasion for safe scouting.',
      warden: 'Unbreakable frontline defense; shrugs off poison and slows foes.',
      bladedancer: 'High dexterity and crit burst; thrives on rapid precision strikes.',
      echobinder: 'Long-range shockwaves freeze threats before they close in.'
    };
    const tip = roleTips[def.kind] || def.subtitle;
    drawWrappedCenteredText(ctx, tip, CANVAS_WIDTH / 2, y + 36, w - 36,
      uiSize(10.5), 18, FONT_BODY, IRON_PALETTE.bone);

    const mastery = this.meta?.heroMasteryInfo?.(def.kind) || { rank: 1, into: 0, need: 100 };
    const maxSeal = this.meta?.maxUnlockedIronSeal?.() || 0;
    const curSeal = Number(this.meta?.state?.settings?.ironSeal || 0);
    const badgeY = y + h - 22;
    const masteryText = `MASTERY LV ${mastery.rank}/10  (${mastery.into}/${mastery.need} XP)`;
    if (maxSeal > 0) {
      r.drawText(masteryText, x + 14, badgeY, {
        size: uiSize(8), bold: true, align: 'left', baseline: 'middle',
        family: FONT_MONO, color: IRON_PALETTE.brass
      });
      const sw = 122, sh = 20;
      const sx = x + w - sw - 10, sy = badgeY - sh / 2;
      this._sealBtnRect = { x: sx, y: sy, w: sw, h: sh };
      drawIronPlate(ctx, sx, sy, sw, sh, { rivets: false, glow: curSeal > 0 ? '#ff9440' : null });
      r.drawText(curSeal > 0 ? `SEAL ${curSeal}/${maxSeal} · +${curSeal * 25}%` : `IRON SEAL: OFF`, sx + sw / 2, badgeY, {
        size: uiSize(7.5), bold: true, align: 'center', baseline: 'middle',
        family: FONT_MONO, color: curSeal > 0 ? '#ffd080' : IRON_PALETTE.boneDim
      });
    } else {
      this._sealBtnRect = null;
      const torchNote = `${masteryText}  ·  VISION ${def.stats.torchRadius}T`;
      r.drawText(torchNote, CANVAS_WIDTH / 2, badgeY, {
        size: uiSize(8), bold: true, align: 'center', baseline: 'middle',
        family: FONT_MONO, color: IRON_PALETTE.brass
      });
    }
  }

  _renderSpellCard(r, def, y) {
    const ctx = r.ctx;
    const spell = HERO_SPELLS[def.kind];
    if (!spell) return;
    const x = 24;
    const w = CANVAS_WIDTH - 48;
    const h = 46;
    drawIronPlate(ctx, x, y, w, h, { rivets: false, glow: spell.color });
    ctx.save();
    ctx.font = `bold ${uiSize(8.5)}px ${FONT_DISPLAY}`;
    ctx.fillStyle = spell.color || IRON_PALETTE.brass;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    drawSpacedText(ctx, 'SKILL', x + 36, y + 8, 1.5);
    ctx.restore();
    r.drawText(spell.name.toUpperCase(), x + 72, y + 7, {
      size: uiSize(11), bold: true, family: FONT_DISPLAY,
      color: IRON_PALETTE.bone
    });
    const meta = `CD ${spell.cooldown}${spell.range ? `  RNG ${spell.range}` : ''}${spell.radius ? `  AREA ${spell.radius}` : ''}`;
    r.drawText(meta, x + w - 10, y + 8, {
      size: uiSize(8), bold: true, align: 'right',
      family: FONT_MONO, color: IRON_PALETTE.boneDim
    });
    drawFittedPlainText(ctx, spell.description, x + 72, y + 26, w - 84,
      uiSize(9.5), FONT_BODY, IRON_PALETTE.boneDim);
  }

  _renderButtons(r) {
    const b = this._buttonLayout();
    drawIronActionButton(r, b.prev.x, b.prev.y, b.prev.w, b.prev.h, '◀', {
      accent: IRON_PALETTE.brass, fontSize: 18, rivets: false
    });
    drawIronActionButton(r, b.choose.x, b.choose.y, b.choose.w, b.choose.h, t('char.choose_btn'), {
      accent: IRON_PALETTE.brass, fontSize: 14
    });
    drawIronActionButton(r, b.next.x, b.next.y, b.next.w, b.next.h, '▶', {
      accent: IRON_PALETTE.brass, fontSize: 18, rivets: false
    });
  }
}

function drawFittedPlainText(ctx, text, x, y, maxW, preferredSize, family, color) {
  let size = preferredSize;
  ctx.font = `italic ${size}px ${family}`;
  while (size > 9 && ctx.measureText(text).width > maxW) {
    size -= 1;
    ctx.font = `italic ${size}px ${family}`;
  }
  ctx.save();
  ctx.font = `italic ${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawWrappedCenteredText(ctx, text, cx, y, maxW, size, lineH, family, color) {
  ctx.save();
  ctx.font = `${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const words = String(text || '').split(/\s+/);
  let line = '';
  let row = 0;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxW && line) {
      ctx.fillText(line, cx, y + row * lineH);
      line = w;
      row += 1;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, cx, y + row * lineH);
  ctx.restore();
}
