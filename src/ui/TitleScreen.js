/**
 * TitleScreen — main menu in the style of the Shadow Depths mock.
 *
 * Layout:
 *   - "SHADOW DEPTHS" big serif logo (Cinzel)
 *   - Star ornament + italic tagline (IM Fell English)
 *   - 6 menu rows (each with icon + label + right-side status text)
 *   - Footer stat line: "THE DEPTHS REMEMBER YOU · X FLOORS · Y FOES · Z RELICS"
 *
 * Menu rows include status info pulled from MetaProgress so the screen
 * feels alive — the menu remembers your last run, your codex progress,
 * your meta level, etc.
 */
import {
  COLOR, CANVAS_WIDTH, CANVAS_HEIGHT, IS_LANDSCAPE,
  FONT_DISPLAY, FONT_BODY, FONT_MONO, uiSize
} from '../config/constants.js';
import { Layout } from '../config/layoutMetrics.js';
import { IRON, drawBrassRivet } from './ironHud.js';
import {
  drawIronPanel, drawIronPlate, drawIronActionButton,
  drawInsetCard, IRON_PALETTE
} from './ironPanel.js';
import { t } from '../content/i18n.js';
import { setPlayerUiScale } from '../config/constants.js';
import { setReduceMotion, setGraphicsQuality, syncLayoutFromWindow } from '../config/layoutMetrics.js';
import { APP_NAME, APP_VERSION } from '../config/appInfo.js';
import { openPlayStore } from '../platform/playStore.js';

const BRASS_DARK = '#7a5c2c';
const BRASS = '#d4ac6c';
const BRASS_HI = '#f1d49a';
const BRASS_WHITE = '#fff5d0';

const MENU_LABEL_KEYS = {
  continue: 'title.continue',
  newRun: 'title.newrun',
  rewards: 'title.rewards',
  tutorial: 'title.tutorial',
  daily: 'title.daily',
  unlock: 'title.unlock',
  shop: 'title.shop',
  codex: 'title.codex',
  meta: 'title.meta',
  settings: 'title.settings',
  about: 'title.about'
};

const MENU = [
  { id: 'newRun',   icon: '⚔', labelKey: 'title.newrun',   sub: 'Enter the Depths', hero: true },
  { id: 'blitz',    icon: '⚡', label: 'BLITZ 10F',          sub: '5-min · 2.5× loot', banner: true },
  { id: 'rewards',  icon: '◈', label: 'REWARDS',            sub: 'Daily & Offline',  banner: true },
  { id: 'daily',    icon: '☼', labelKey: 'title.daily',    sub: '' },
  { id: 'shop',     icon: '⚒', labelKey: 'title.shop',     sub: '' },
  { id: 'codex',    icon: '✦', labelKey: 'title.codex',    sub: '' },
  { id: 'meta',     icon: '★', labelKey: 'title.meta',     sub: '' },
  { id: 'tutorial', icon: '?', labelKey: 'title.tutorial', sub: 'Guided' },
  { id: 'unlock',   icon: '◆', labelKey: 'title.unlock',   sub: '' },
  { id: 'settings', icon: '⚙', labelKey: 'title.settings', sub: '' },
  { id: 'about',    icon: 'i', labelKey: 'title.about',    sub: '' }
];

const LAYOUT = IS_LANDSCAPE
  ? {
      logoY: 28, logoSize: 30, ornY: 56, tagY: 70, tagSize: 11,
      hsY: 92, coinY: 108,
      baseY: 122, rowH: 29, rowGap: 4, rowW: 360,
      footerY: CANVAS_HEIGHT - 14
    }
  : {
      logoY: 72, logoSize: 48, ornY: 128, tagY: 150, tagSize: 16,
      hsY: 178, coinY: 200,
      baseY: 228, rowH: 50, rowGap: 7, rowW: 360,
      footerY: CANVAS_HEIGHT - 28
    };

export class TitleScreen {
  /** @param {{ bus:object, state:object, content:object, metaProgress:object }} deps */
  constructor({ bus, state, content, metaProgress, characterSelect, billingService, paywallOverlay, lore }) {
    this.characterSelect = characterSelect || null;
    if (bus && this.characterSelect) {
      bus.on('request:openCharacterSelect', (opts) => {
        this.modal = null; // close any open menu modal
        this.characterSelect.show(opts || {});
      });
    }
    this.bus = bus;
    this.state = state;
    this.content = content || {};
    this.meta = metaProgress;
    this.billing = billingService || null;
    this.paywall = paywallOverlay || null;
    this.lore = lore || null;
    this.selected = 0;
    this.modal = null; // 'controls' | 'settings' | 'shop' | 'meta' | 'codex' | 'about' | null
    this._particles = TitleScreen._seedParticles();
    this._t = 0;
    this._shopFeedback = '';
    this._shopFeedbackUntil = 0;
    this._shopScroll = 0;
    this._codexDetail = null;
    this._aboutFeedback = '';
    this._aboutFeedbackUntil = 0;
  }

  enter() { this.selected = 0; this.modal = null; this._shopScroll = 0; }

  update(dt) {
    this._t += dt;
    for (const p of this._particles) {
      // Rising embers — gentle drift up + horizontal wobble + fade in/out.
      p.life += dt;
      p.y -= p.vy * dt;
      p.x += Math.sin(p.life * 1.4 + p.phase) * 8 * dt;
      p.alpha = Math.max(0, Math.min(p.peak, p.peak - Math.abs(p.life / p.duration - 0.5) * p.peak * 2));
      if (p.life > p.duration) {
        // Respawn at the bottom with a fresh trajectory.
        p.life = 0;
        p.x = Math.random() * CANVAS_WIDTH;
        p.y = CANVAS_HEIGHT + 8;
        p.vy = 22 + Math.random() * 26;
        p.duration = 5 + Math.random() * 4;
        p.phase = Math.random() * Math.PI * 2;
        p.peak = 0.5 + Math.random() * 0.4;
      }
    }
  }

  render(renderer) {
    // If the character picker is up, render it FULL-PANEL on top of the
    // title and skip every title decoration behind it.
    if (this.characterSelect?.open) {
      this.characterSelect.render(renderer);
      return;
    }

    this._renderBackdrop(renderer);
    const menuItems = this._menuItems();
    if (this.selected >= menuItems.length) this.selected = 0;

    // Rising embers (behind menu cards)
    this._renderEmbers(renderer);

    // Cache the entire title header, stats, menu cards, and footer into ONE
    // persistent offscreen bitmap so idle title frames do only 2 blits + embers
    // (eliminates 12 gradient allocations + 40 drawText calls per frame).
    const hs = this.state.state.meta.highscore || 0;
    const coins = this.state.state.meta.coins || 0;
    const runs = (this.state.state.meta.runsCompleted || 0) + (this.state.state.meta.runsDied || 0);
    const enemies = (this.state.state.meta.runHistory || [])
      .reduce((sum, r) => sum + (r.floorsCleared || 0) * 5, 0);
    const relics = Object.keys(this.content.items || {}).length;
    const rewardHot = this._hasClaimableRewards();
    const canContinue = !!this.state.state.run?.canContinue;
    const floorIdx = this.state.state.run?.floorIndex ?? -1;
    const fgKey = [
      'title-fg',
      Layout.canvasW, Layout.canvasH, Layout.dpr || 1,
      this.selected, hs, coins, runs, enemies, relics,
      rewardHot ? 1 : 0, canContinue ? 1 : 0, floorIdx,
      this.meta?.upgradeLevel?.('depth_foresight') || 0,
      this.state.state.meta.settings?.textScale || 1,
      this.state.state.meta.settings?.locale || 'en',
      this.billing?.isPremium?.() ? 1 : 0
    ].join('|');

    const paintForeground = () => {
      // Brass ornament row above title — lines + ✶ + diamond + ✶ + lines
      this._renderTitleOrnament(renderer, LAYOUT.logoY - 22);

      const titleSize = TitleScreen._fitTitleSize(renderer, 'SHADOW DEPTHS', uiSize(LAYOUT.logoSize));
      this._renderShimmerTitle(renderer, 'SHADOW DEPTHS', CANVAS_WIDTH / 2, LAYOUT.logoY, titleSize);

      renderer.drawText('✦  ·  ✦', CANVAS_WIDTH / 2, LAYOUT.ornY,
        { size: uiSize(16), align: 'center', color: BRASS_DARK, family: FONT_DISPLAY });
      renderer.drawText('a melancholic descent', CANVAS_WIDTH / 2, LAYOUT.tagY,
        { size: uiSize(LAYOUT.tagSize), italic: true, align: 'center',
          family: FONT_BODY, color: COLOR.textMuted });

      // --- Stats: high score + coins ---
      if (hs > 0) {
        renderer.drawText(`high score · ${hs}`, CANVAS_WIDTH / 2, LAYOUT.hsY,
          { size: uiSize(12), align: 'center', color: COLOR.textXP, family: FONT_BODY, italic: true });
      }
      renderer.drawText(`◈  ${coins} coins`, CANVAS_WIDTH / 2, LAYOUT.coinY,
        { size: uiSize(15), align: 'center', color: COLOR.gold, bold: true, family: FONT_MONO });

      // --- Menu rows ---
      this._renderMenuRows(renderer, menuItems);

      // --- Footer ---
      if (this.meta?.upgradeLevel?.('depth_foresight')) {
        const biomes = this.content.biomes?.biomes || [];
        const next = biomes[1] || biomes[0];
        if (next) {
          renderer.drawText(
            `foresight · ${next.name}`,
            CANVAS_WIDTH / 2, LAYOUT.footerY - uiSize(16),
            { size: uiSize(11), italic: true, align: 'center', family: FONT_BODY, color: IRON_PALETTE.brass }
          );
        }
      }
      renderer.drawText(
        `the depths remember you  ·  ${runs} runs  ·  ${enemies}+ foes  ·  ${relics} relics`,
        CANVAS_WIDTH / 2, LAYOUT.footerY,
        { size: uiSize(11), italic: true, align: 'center', family: FONT_BODY, color: COLOR.textMuted }
      );
    };

    if (typeof renderer.drawCachedScreenLayerOnce === 'function') {
      renderer.drawCachedScreenLayerOnce('title-fg', fgKey, paintForeground);
    } else {
      paintForeground();
    }

    if (this.modal === 'controls') this._renderControls(renderer);
    else if (this.modal === 'settings') this._renderSettings(renderer);
    else if (this.modal === 'shop') this._renderShop(renderer);
    else if (this.modal === 'meta') this._renderMeta(renderer);
    else if (this.modal === 'codex') this._renderCodex(renderer);
    else if (this.modal === 'about') this._renderAbout(renderer);
    else if (this.modal === 'rewards') this._renderRewards(renderer);

    if (this.paywall?.open) this.paywall.render(renderer);
  }

  _menuItems() {
    const run = this.state.state.run;
    if (!run?.canContinue) return MENU;
    return [
      { id: 'continue', icon: '▶', labelKey: 'title.continue', sub: '', hero: true },
      ...MENU
    ];
  }

  _menuCardRects(menuItems = this._menuItems()) {
    if (IS_LANDSCAPE) {
      const rowW = LAYOUT.rowW;
      const rowH = LAYOUT.rowH;
      const x = (CANVAS_WIDTH - rowW) / 2;
      return menuItems.map((item, i) => ({
        item, index: i, compact: false,
        x, y: LAYOUT.baseY + i * (rowH + LAYOUT.rowGap), w: rowW, h: rowH
      }));
    }
    const fullW = 392;
    const baseX = (CANVAS_WIDTH - fullW) / 2;
    const colGap = 10;
    const colW = (fullW - colGap) / 2;
    const rects = [];
    let y = LAYOUT.baseY;
    let gridCol = 0;
    let gridRowY = y;

    for (let i = 0; i < menuItems.length; i++) {
      const item = menuItems[i];
      if (item.hero || item.banner) {
        if (gridCol !== 0) {
          y = gridRowY + 56 + 8;
          gridCol = 0;
        }
        const h = item.hero ? 58 : 48;
        rects.push({ item, index: i, compact: false, x: baseX, y, w: fullW, h });
        y += h + 9;
        gridRowY = y;
      } else {
        if (gridCol === 0) gridRowY = y;
        const h = 54;
        const x = baseX + gridCol * (colW + colGap);
        rects.push({ item, index: i, compact: true, x, y: gridRowY, w: colW, h });
        gridCol += 1;
        if (gridCol >= 2) {
          gridCol = 0;
          y = gridRowY + h + 8;
        }
      }
    }
    return rects;
  }

  _hasClaimableRewards() {
    return !!(this.meta?.canClaimDailyReward?.() || this.meta?.pendingOfflineInfo?.().ready);
  }

  _renderMenuRows(r, menuItems = this._menuItems()) {
    const ctx = r.ctx;
    const rects = this._menuCardRects(menuItems);
    const tSec = this._t;
    for (const card of rects) {
      const { item, index, compact, x, y, w, h } = card;
      const selected = index === this.selected;
      const rewardHot = item.id === 'rewards' && this._hasClaimableRewards();
      const label = item.label || t(item.labelKey || MENU_LABEL_KEYS[item.id] || item.id);
      const sub = this._statusFor(item);

      ctx.save();
      const g = ctx.createLinearGradient(x, y, x, y + h);
      if (item.hero) {
        g.addColorStop(0, selected ? '#3c2e22' : '#2d221c');
        g.addColorStop(1, selected ? '#1c1512' : '#141016');
      } else if (rewardHot) {
        g.addColorStop(0, '#33281d');
        g.addColorStop(1, '#161114');
      } else if (selected) {
        g.addColorStop(0, IRON.plate1);
        g.addColorStop(1, IRON.plate0);
      } else {
        g.addColorStop(0, IRON.plate0);
        g.addColorStop(1, IRON.ink);
      }
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);

      if (selected || item.hero || rewardHot) {
        const pulse = 0.5 + 0.5 * Math.sin(tSec * (rewardHot ? 3.2 : 1.8));
        ctx.globalAlpha = 0.18 + pulse * 0.16;
        ctx.strokeStyle = rewardHot ? '#f5c460' : BRASS;
        ctx.lineWidth = 4;
        ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = rewardHot ? '#f5c460' : (selected ? BRASS_HI : BRASS);
        ctx.lineWidth = (selected || item.hero) ? 2 : 1.4;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      } else {
        ctx.strokeStyle = '#3c3448';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      }
      ctx.fillStyle = `${IRON.plateHi}88`;
      ctx.fillRect(x + 1, y + 1, w - 2, 1);
      ctx.fillStyle = IRON.ink;
      ctx.fillRect(x + 1, y + h - 2, w - 2, 1);
      if (selected || item.hero) {
        drawBrassRivet(ctx, x + 5, y + 5, 2.3);
        drawBrassRivet(ctx, x + w - 5, y + 5, 2.3);
        drawBrassRivet(ctx, x + 5, y + h - 5, 2.3);
        drawBrassRivet(ctx, x + w - 5, y + h - 5, 2.3);
      }
      ctx.restore();

      if (compact) {
        // 2-column compact card: crisp icon left + title top + subtext below.
        const iconCx = x + 22;
        r.drawText(item.icon, iconCx, y + h / 2, {
          size: uiSize(17), bold: true, align: 'center', baseline: 'middle',
          family: FONT_DISPLAY, color: selected ? BRASS_HI : BRASS
        });
        r.drawText(label, x + 40, y + (sub ? 18 : h / 2), {
          size: uiSize(11.5), bold: true, align: 'left', baseline: 'middle',
          family: FONT_DISPLAY, color: selected ? BRASS_HI : IRON.bone
        });
        if (sub) {
          r.drawText(sub, x + 40, y + 38, {
            size: uiSize(9.5), italic: true, align: 'left', baseline: 'middle',
            family: FONT_BODY, color: selected ? BRASS : COLOR.textMuted
          });
        }
      } else {
        const iconCx = x + 32;
        r.drawText(item.icon, iconCx, y + h / 2, {
          size: uiSize(item.hero ? 22 : 19), bold: true, align: 'center', baseline: 'middle',
          family: FONT_DISPLAY, color: (selected || item.hero || rewardHot) ? BRASS_HI : IRON.boneDim
        });
        r.drawText(label, x + 60, y + h / 2, {
          size: uiSize(item.hero ? 17 : 14), bold: true, align: 'left', baseline: 'middle',
          family: FONT_DISPLAY, color: (selected || item.hero) ? BRASS_HI : IRON.bone
        });
        if (sub) {
          r.drawText(sub, x + w - (selected || item.hero ? 32 : 14), y + h / 2, {
            size: uiSize(rewardHot ? 11.5 : 11), bold: rewardHot, italic: !rewardHot,
            align: 'right', baseline: 'middle',
            family: rewardHot ? FONT_MONO : FONT_BODY,
            color: rewardHot ? '#ffe082' : (selected || item.hero ? BRASS : COLOR.textMuted)
          });
        }
        if (selected || item.hero) {
          const bob = Math.sin(tSec * 3.9) * 2;
          r.drawText('›', x + w - 16, y + h / 2 + bob, {
            size: uiSize(22), bold: true, align: 'center', baseline: 'middle',
            family: FONT_DISPLAY, color: BRASS
          });
        }
      }
    }
  }

  /** Dynamic status text per row. */
  _statusFor(item) {
    if (item.id === 'continue') {
      const run = this.state.state.run || {};
      const floor = (run.floorIndex || 0) + 1;
      return `F${floor}/100 · Lv ${run.level || 1}`;
    }
    if (item.id === 'newRun') return '100 floors · 8 heroes';
    if (item.id === 'rewards') {
      const daily = this.meta?.nextDailyRewardInfo?.();
      const offline = this.meta?.pendingOfflineInfo?.();
      const claimable = (daily && !daily.claimedToday ? daily.coins : 0) + (offline?.ready ? offline.coins : 0);
      if (claimable > 0) return `CLAIM +${claimable} ◈`;
      return daily ? `Day ${daily.dayNumber} claimed` : 'Daily & Offline';
    }
    if (item.id === 'tutorial') return 'guided';
    if (item.id === 'shop') {
      const coins = this.state.state.meta.coins || 0;
      return `${coins} ◈`;
    }
    if (item.id === 'meta') {
      const m = this.state.state.meta;
      const runs = (m.runsCompleted || 0) + (m.runsDied || 0);
      return runs > 0 ? `${runs} runs` : 'no runs yet';
    }
    if (item.id === 'codex') {
      const m = this.state.state.meta;
      const seen = (m.discoveredItems || []).length + (m.discoveredEnemies || []).length;
      const total = Object.keys(this.content.items || {}).length
                  + Object.keys(this.content.enemies || {}).length;
      return `${seen} / ${total} seen`;
    }
    if (item.id === 'daily') {
      const key = TitleScreen.dailyKey();
      const ds = this.state.state.meta.dailyScores || {};
      const best = ds[key];
      return best != null ? `${key.slice(5)} · best ${best}` : `${key.slice(5)} · play`;
    }
    if (item.id === 'unlock') {
      if (this.meta?.isPremium?.() || this.state.state.meta?.premiumUnlocked) return 'AD-FREE';
      return this.billing?.priceLabel || 'remove ads';
    }
    if (item.id === 'settings') {
      const orient = this.state.state.meta.settings?.orientation || 'portrait';
      return orient;
    }
    if (item.id === 'about') return `v${APP_VERSION}`;
    return item.sub || '';
  }

  // --- input ---------------------------------------------------------
  handleInput(action) {
    if (this.paywall?.open) {
      if (action.type === 'pointer') {
        this.paywall.handleTap(action.x, action.y);
        return;
      }
      if (this.paywall.handleInput(action)) return;
    }
    // Character picker steals input first when open.
    if (this.characterSelect?.open) {
      if (action.type === 'pointer') {
        this.characterSelect.handleCanvasTap(action.x, action.y);
        return;
      }
      this.characterSelect.handleInput(action);
      return;
    }
    if (this.modal) {
      if (action.type === 'escape' || action.type === 'inventory') {
        this.modal = null; return;
      }
      if (action.type === 'tap') {
        const idx = action.buttonIndex;
        if (idx === 99) { this.modal = null; return; }
        if (this.modal === 'about' && idx === 500) {
          this._openRatingPage();
          return;
        }
        if (this.modal === 'about' && idx === 501) {
          this._shareGame();
          return;
        }
        if (this.modal === 'rewards' && idx === 600) {
          const res = this.meta?.claimDailyReward?.();
          if (res?.ok) {
            Object.assign(this.state.state.meta, this.meta.state);
            this._shopFeedback = `Daily Day ${res.dayNumber}: +${res.coins} coins!`;
            this._shopFeedbackUntil = this._t + 2.5;
          }
          return;
        }
        if (this.modal === 'rewards' && idx === 601) {
          const res = this.meta?.claimOfflineRewards?.();
          if (res?.ok) {
            Object.assign(this.state.state.meta, this.meta.state);
            this._shopFeedback = `Watchman's Cache: +${res.coins} coins!`;
            this._shopFeedbackUntil = this._t + 2.5;
          }
          return;
        }
        if (this.modal === 'shop' && typeof idx === 'number' && idx >= 200 && idx < 300) {
          const upgrades = this.content.shop?.upgrades || [];
          const u = upgrades[idx - 200];
          if (u) this._tryPurchase(u);
          return;
        }
        if (this.modal === 'settings' && idx === 302) {
          if (this.meta) {
            const cur = this.meta.state.settings?.volume ?? 0.6;
            const steps = [0, 0.25, 0.5, 0.75, 1];
            const i = steps.findIndex((v) => Math.abs(v - cur) < 0.01);
            const next = steps[(i + 1) % steps.length];
            this.meta.setSetting('volume', next);
          }
          return;
        }
        if (this.modal === 'settings' && (idx === 300 || idx === 301)) {
          const mode = idx === 300 ? 'portrait' : 'landscape';
          if (this.meta) {
            this.meta.setSetting('orientation', mode);
            setTimeout(() => location.reload(), 200);
          }
          return;
        }
        if (this.modal === 'settings' && idx === 303) {
          if (this.meta?.isPremium?.() || this.state.state.meta?.premiumUnlocked) {
            this._shopFeedback = 'Ads already removed';
            this._shopFeedbackUntil = performance.now() + 1800;
            return;
          }
          (async () => {
            const result = await this.billing?.restore?.();
            if (result?.ok) {
              this._shopFeedback = 'Purchases restored!';
              Object.assign(this.state.state.meta, this.meta.state);
            } else if (result?.reason === 'none') {
              this.modal = null;
              this.paywall?.show('menu');
            } else {
              this._shopFeedback = 'Restore failed — try Remove Ads';
            }
            this._shopFeedbackUntil = performance.now() + 2000;
          })();
          return;
        }
        if (this.modal === 'settings' && idx === 306) {
          if (this.meta) {
            const cur = !!this.meta.state.settings?.analyticsOptIn;
            this.meta.setSetting('analyticsOptIn', !cur);
          }
          return;
        }
        if (this.modal === 'settings' && idx === 307) {
          if (this.meta) {
            const cur = !!this.meta.state.settings?.reduceMotion;
            this.meta.setSetting('reduceMotion', !cur);
            setReduceMotion(!cur);
          }
          return;
        }
        if (this.modal === 'settings' && idx === 308) {
          if (this.meta) {
            const cur = !!this.meta.state.settings?.highContrastThreats;
            this.meta.setSetting('highContrastThreats', !cur);
          }
          return;
        }
        if (this.modal === 'settings' && idx === 309) {
          if (this.meta) {
            const next = (this.meta.state.settings?.textScale || 1) > 1 ? 1 : 1.15;
            this.meta.setSetting('textScale', next);
            setPlayerUiScale(next);
          }
          return;
        }
        if (this.modal === 'settings' && idx === 310) {
          if (this.meta) {
            const order = ['high', 'balanced', 'low'];
            const cur = this.meta.state.settings?.graphicsQuality || 'high';
            const next = order[(order.indexOf(cur) + 1) % order.length];
            this.meta.setSetting('graphicsQuality', next);
            setGraphicsQuality(next);
            const canvas = typeof document !== 'undefined' && document.getElementById('game-canvas');
            if (canvas) syncLayoutFromWindow(canvas);
          }
          return;
        }
        if (this.modal === 'settings' && idx === 311) {
          if (this.meta) {
            const cur = this.meta.state.settings?.theme || 'dark';
            const next = cur === 'dark' ? 'parchment' : 'dark';
            this.meta.setSetting('theme', next);
          }
          return;
        }
        // Codex tab change (400 + i) and pagination (410=prev, 411=next).
        if (this.modal === 'codex') {
          if (idx === 412) { this._codexDetail = null; return; }
          if (typeof idx === 'number' && idx >= 420 && idx < 440) {
            const row = idx - 420;
            const layout = this._codexListLayout();
            const e = layout.slice[row];
            if (e?.seen) {
              this._codexDetail = this._codexDetail?.id === e.id ? null : e;
            }
            return;
          }
          if (typeof idx === 'number' && idx >= 400 && idx < 410) {
            const tabs = this._codexTabs();
            const t = tabs[idx - 400];
            if (t) {
              this._codexTab = t.id;
              this._codexPage = 0;
              this._codexDetail = null;
            }
            return;
          }
          if (idx === 410) {
            this._codexPage = Math.max(0, (this._codexPage || 0) - 1);
            this._codexDetail = null;
            return;
          }
          if (idx === 411) {
            this._codexPage = (this._codexPage || 0) + 1;
            this._codexDetail = null;
            return;
          }
        }
        if (this.modal !== 'shop' && this.modal !== 'settings' && this.modal !== 'codex' && idx === 98) {
          this.modal = null;
        }
      }
      return;
    }
    switch (action.type) {
      case 'move':
        if (action.dy === -1) this.selected = (this.selected + this._menuItems().length - 1) % this._menuItems().length;
        else if (action.dy === 1) this.selected = (this.selected + 1) % this._menuItems().length;
        break;
      case 'confirm':
        this._activate(this._menuItems()[this.selected].id);
        break;
      case 'tap':
        const menuItems = this._menuItems();
        if (typeof action.buttonIndex === 'number' &&
            action.buttonIndex >= 0 && action.buttonIndex < menuItems.length) {
          this.selected = action.buttonIndex;
          this._activate(menuItems[action.buttonIndex].id);
        }
        break;
    }
  }

  _activate(id) {
    if (id === 'continue') this.bus.emit('request:continueRun', {});
    else if (id === 'newRun') {
      // Open the character picker; it emits request:newRun with heroKind.
      this.bus.emit('request:openCharacterSelect', { mode: 'normal' });
    }
    else if (id === 'blitz') {
      this.bus.emit('request:openCharacterSelect', { mode: 'blitz' });
    }
    else if (id === 'tutorial') {
      this.bus.emit('request:openCharacterSelect', { mode: 'tutorial' });
    }
    else if (id === 'daily') {
      const seed = TitleScreen.dailySeed();
      // Same picker, but the daily seed is attached when the player chooses.
      this.bus.emit('request:openCharacterSelect', { mode: 'daily', seed });
    }
    else if (id === 'unlock') {
      if (this.meta?.isPremium?.() || this.state.state.meta?.premiumUnlocked) {
        this._shopFeedback = 'Ads already removed';
        this._shopFeedbackUntil = performance.now() + 1800;
        return;
      }
      this.paywall?.show('menu');
    }
    else if (id === 'rewards') { this.modal = 'rewards'; }
    else if (id === 'shop') { this.modal = 'shop'; this._shopScroll = 0; }
    else if (id === 'codex') {
      this.modal = 'codex';
      this._codexTab = 'items';
      this._codexPage = 0;
      this._codexDetail = null;
    }
    else if (id === 'meta') this.modal = 'meta';
    else if (id === 'controls') this.modal = 'controls';
    else if (id === 'settings') this.modal = 'settings';
    else if (id === 'about') this.modal = 'about';
  }

  /** Daily seed derived from today's YYYY-MM-DD. */
  static dailySeed() {
    const d = new Date();
    const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  static dailyKey() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // --- modal close ---------------------------------------------------
  _modalCloseRect(explicitY) {
    const w = IS_LANDSCAPE ? 160 : 200;
    const h = IS_LANDSCAPE ? 40  : 48;
    const y = typeof explicitY === 'number'
      ? explicitY
      : (IS_LANDSCAPE ? CANVAS_HEIGHT - 56 : Layout.canvasH - 72);
    return { x: (CANVAS_WIDTH - w) / 2, y, w, h };
  }
  _renderModalCloseButton(r, explicitY) {
    const rect = this._modalCloseRect(explicitY);
    drawIronActionButton(r, rect.x, rect.y, rect.w, rect.h, 'CLOSE',
      { accent: IRON_PALETTE.brass, fontSize: uiSize(14), glyph: '✕' });
  }

  _renderIronModalChrome(r, g, title, subtitle = null) {
    drawIronPanel(r.ctx, g.modalX, g.modalY, g.modalW, g.modalH);
    const cx = CANVAS_WIDTH / 2;
    const titleY = g.modalY + 22;
    r.drawText(title, cx, titleY, {
      size: uiSize(20), bold: true, align: 'center',
      family: FONT_DISPLAY, color: IRON_PALETTE.brass
    });
    let ruleY = titleY + 24;
    if (subtitle) {
      r.drawText(subtitle, cx, g.modalY + 44, {
        size: uiSize(10.5), italic: true, align: 'center',
        family: FONT_BODY, color: IRON_PALETTE.boneDim
      });
      ruleY = g.modalY + 62;
    }
    r.ctx.fillStyle = IRON_PALETTE.brassDark;
    r.ctx.fillRect(g.modalX + 14, ruleY, g.modalW - 28, 1);
    drawBrassRivet(r.ctx, g.modalX + 10, g.modalY + 10, 2.5);
    drawBrassRivet(r.ctx, g.modalX + g.modalW - 10, g.modalY + 10, 2.5);
  }

  _renderIronPill(r, x, y, w, h, label, active) {
    drawIronPlate(r.ctx, x, y, w, h, {
      glow: active ? IRON_PALETTE.brass : null,
      rivets: false,
      pressed: false
    });
    if (!active) {
      r.ctx.strokeStyle = IRON_PALETTE.plate2;
      r.ctx.lineWidth = 1;
      r.ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
    r.drawText(label, x + w / 2, y + h / 2, {
      size: uiSize(11), bold: true, align: 'center', baseline: 'middle',
      family: FONT_DISPLAY,
      color: active ? IRON_PALETTE.brass : IRON_PALETTE.boneDim
    });
  }

  _renderIronTab(r, x, y, w, h, label, sublabel, active) {
    drawIronPlate(r.ctx, x, y, w, h, {
      glow: active ? IRON_PALETTE.brass : null,
      rivets: false
    });
    r.drawText(label, x + w / 2, y + h / 2 - 5, {
      size: uiSize(10), bold: true, align: 'center', baseline: 'middle',
      family: FONT_DISPLAY,
      color: active ? IRON_PALETTE.brass : IRON_PALETTE.boneDim
    });
    r.drawText(sublabel, x + w / 2, y + h - 7, {
      size: uiSize(8), align: 'center', baseline: 'middle',
      family: FONT_MONO, color: IRON_PALETTE.boneDark
    });
  }

  // --- Controls modal -----------------------------------------------
  _controlsGeometry() {
    const totalLines = 16;
    const lineSpacing = IS_LANDSCAPE ? 16 : 22;
    const closeH = IS_LANDSCAPE ? 40 : 48;
    const closeMargin = 14;
    const contentH = totalLines * lineSpacing + 16;
    const modalH = contentH + closeH + closeMargin * 2;
    const modalY = Math.max(12, (CANVAS_HEIGHT - modalH) / 2);
    return { modalY, modalH, closeY: modalY + modalH - closeH - closeMargin };
  }
  _renderControls(r) {
    const lines = [
      'CONTROLS',
      '',
      'Mobile:',
      '  D-pad moves you  ·  · = wait',
      '  PICK = grab item under foot',
      '  DOWN = descend the stairs',
      '  BAG  = open inventory',
      '  Tap a world tile to walk to it',
      '',
      'Keyboard (desktop):',
      '  Arrows / WASD / HJKL  move',
      '  Space / .  wait',
      '  G / Enter  pickup',
      '  >  descend     I/Tab  inventory',
      '  M  minimap     1-3    quick potions',
      '  4-9  bag slots'
    ];
    const lineSpacing = IS_LANDSCAPE ? 16 : 22;
    const lineSize    = IS_LANDSCAPE ? 11 : 12;
    const headerSize  = IS_LANDSCAPE ? 16 : 18;
    const closeH      = IS_LANDSCAPE ? 40 : 48;
    const closeMargin = 14;
    const padding     = IS_LANDSCAPE ? 30 : 50;
    const contentH    = lines.length * lineSpacing + 16;
    const modalH      = contentH + closeH + closeMargin * 2;
    const modalY      = Math.max(12, (CANVAS_HEIGHT - modalH) / 2);
    const modalX      = IS_LANDSCAPE ? 60 : 40;
    const modalW      = CANVAS_WIDTH - modalX * 2;
    r.drawRect(modalX, modalY, modalW, modalH, COLOR.bgPanel);
    r.drawStrokedRect(modalX, modalY, modalW, modalH, COLOR.gold, 1);
    for (let i = 0; i < lines.length; i++) {
      r.drawText(lines[i], CANVAS_WIDTH / 2, modalY + padding + i * lineSpacing, {
        size: i === 0 ? headerSize : lineSize, bold: i === 0, align: 'center',
        family: i === 0 ? FONT_DISPLAY : FONT_BODY,
        color: i === 0 ? COLOR.gold : COLOR.textPrimary
      });
    }
    const closeY = modalY + modalH - closeH - closeMargin;
    this._renderModalCloseButton(r, closeY);
  }

  // --- Settings modal -----------------------------------------------
  _settingsLayout() {
    // Real canvas height — CANVAS_HEIGHT is a fixed constant (1040) while
    // Layout.canvasH tracks the device (as low as 760). Centering on the
    // constant pushed the bottom rows off-screen.
    const canvasH = Layout.canvasH || CANVAS_HEIGHT;
    const modalX = IS_LANDSCAPE ? 60 : 40;
    const modalW = CANVAS_WIDTH - modalX * 2;
    const btnW = IS_LANDSCAPE ? 130 : 140;
    const btnH = IS_LANDSCAPE ? 36 : 44;
    const btnGap = 14;
    const totalW = btnW * 2 + btnGap;
    const baseX = (CANVAS_WIDTH - totalW) / 2;
    const closeH = IS_LANDSCAPE ? 40 : 48;

    if (IS_LANDSCAPE) {
      // Compact two-column layout — the single-column stack is ~630px tall
      // and overflows the 480px landscape canvas (CLOSE ended up cut off).
      const colW = (modalW - 40 - 16) / 2;
      const col1X = modalX + 20;
      const col2X = col1X + colW + 16;
      const bodyTop = 58;
      const soundLabelY = bodyTop;
      const soundCardY = soundLabelY + 12;
      const soundCardH = 28;
      const pillsLabelY = soundCardY + soundCardH + 10;
      const pillsY = pillsLabelY + 12;
      const pillsH = btnH;
      const row1Y = pillsY + pillsH + 8;
      const row2Y = row1Y + btnH + 6;
      const row3Y = row2Y + btnH + 6;
      const restoreY = row3Y + btnH + 8;
      const hintY = restoreY + btnH + 6;
      const closeY = hintY + 14;
      const modalH = closeY + closeH + 10;
      const modalY = Math.max(4, (canvasH - modalH) / 2);
      const y0 = modalY;
      return {
        modalX, modalY, modalW, modalH,
        btnW, btnH, btnGap, baseX, closeH,
        closeY: y0 + closeY,
        soundLabelY: y0 + soundLabelY,
        soundCardY: y0 + soundCardY,
        soundCardH,
        soundCardX: modalX + 20,
        soundCardW: modalW - 40,
        soundHintY: 0,
        orientLabelY: y0 + pillsLabelY,
        orientLabelX: CANVAS_WIDTH / 2,
        orientBtnY: y0 + pillsY,
        orientBaseX: baseX,
        analyticsY: y0 + row1Y, analyticsH: btnH,
        analyticsX: col1X, analyticsW: colW,
        motionY: y0 + row1Y, motionH: btnH,
        motionX: col2X, motionW: colW,
        contrastY: y0 + row2Y, contrastH: btnH,
        contrastX: col1X, contrastW: colW,
        textY: y0 + row2Y, textH: btnH,
        textX: col2X, textW: colW,
        qualityY: y0 + row3Y, qualityH: btnH,
        qualityX: col1X, qualityW: colW,
        themeY: y0 + row3Y, themeH: btnH,
        themeX: col2X, themeW: colW,
        restoreY: y0 + restoreY, restoreH: btnH,
        restoreX: modalX + 20, restoreW: modalW - 40,
        hintY: y0 + hintY
      };
    }

    const bodyTop = 68;
    const soundLabelY = bodyTop;
    const soundCardY = soundLabelY + 17;
    const soundCardH = 34;
    const soundHintY = soundCardY + soundCardH + 6;
    const orientLabelY = soundHintY + 20;
    const orientBtnY = orientLabelY + 16;
    const colGap = 10;
    const halfW = (modalW - 40 - colGap) / 2;
    const leftX = modalX + 20;
    const rightX = leftX + halfW + colGap;
    const rowH = 42;
    const qualityY = orientBtnY + btnH + 14;
    const analyticsY = qualityY + rowH + 10;
    const contrastY = analyticsY + rowH + 10;
    const restoreY = contrastY + rowH + 12;
    const hintY = restoreY + rowH + 10;
    const closeY = hintY + 18;
    const modalH = closeY + closeH + 14;
    const modalY = Math.max(8, (canvasH - modalH) / 2 - 4);

    const y0 = modalY;
    return {
      modalX, modalY, modalW, modalH,
      btnW, btnH, btnGap, baseX, closeH,
      closeY: y0 + closeY,
      soundLabelY: y0 + soundLabelY,
      soundCardY: y0 + soundCardY,
      soundCardH,
      soundCardX: modalX + 20,
      soundCardW: modalW - 40,
      soundHintY: y0 + soundHintY,
      orientLabelY: y0 + orientLabelY,
      orientLabelX: CANVAS_WIDTH / 2,
      orientBtnY: y0 + orientBtnY,
      orientBaseX: baseX,
      qualityY: y0 + qualityY, qualityH: rowH, qualityX: leftX, qualityW: halfW,
      themeY: y0 + qualityY, themeH: rowH, themeX: rightX, themeW: halfW,
      analyticsY: y0 + analyticsY, analyticsH: rowH, analyticsX: leftX, analyticsW: halfW,
      motionY: y0 + analyticsY, motionH: rowH, motionX: rightX, motionW: halfW,
      contrastY: y0 + contrastY, contrastH: rowH, contrastX: leftX, contrastW: halfW,
      textY: y0 + contrastY, textH: rowH, textX: rightX, textW: halfW,
      restoreY: y0 + restoreY, restoreH: rowH, restoreX: modalX + 20, restoreW: modalW - 40,
      hintY: y0 + hintY
    };
  }
  _settingsGeometry() {
    return this._settingsLayout();
  }
  _renderSettings(r) {
    const settings = this.state.state.meta.settings || {};
    const vol = Math.round((settings.volume ?? 0.6) * 100);
    const orient = settings.orientation || 'portrait';
    const analyticsOn = !!settings.analyticsOptIn;
    const reduceMotion = !!settings.reduceMotion;
    const hiContrast = !!settings.highContrastThreats;
    const textLarge = (settings.textScale || 1) > 1;
    const quality = (settings.graphicsQuality || 'high').toUpperCase();
    const theme = settings.theme === 'parchment' ? 'LIGHT' : 'DARK';
    const g = this._settingsLayout();
    this._renderIronModalChrome(r, g, t('title.settings'), 'iron-clad preferences');

    r.drawText('SOUND', CANVAS_WIDTH / 2, g.soundLabelY, {
      size: uiSize(11), align: 'center', family: FONT_DISPLAY, color: IRON_PALETTE.brass
    });
    drawInsetCard(r.ctx, g.soundCardX, g.soundCardY, g.soundCardW, g.soundCardH);
    r.drawText(`${vol}%  ·  ambient & effects`, CANVAS_WIDTH / 2, g.soundCardY + g.soundCardH / 2, {
      size: uiSize(12), bold: true, align: 'center', baseline: 'middle',
      family: FONT_MONO, color: IRON_PALETTE.bone
    });
    if (g.soundHintY) {
      r.drawText('tap bar to change', CANVAS_WIDTH / 2, g.soundHintY, {
        size: uiSize(9), italic: true, align: 'center',
        family: FONT_BODY, color: IRON_PALETTE.boneDim
      });
    }

    r.drawText('ORIENTATION', g.orientLabelX ?? CANVAS_WIDTH / 2, g.orientLabelY, {
      size: uiSize(11), align: 'center', family: FONT_DISPLAY, color: IRON_PALETTE.brass
    });
    for (let i = 0; i < 2; i++) {
      const key = i === 0 ? 'portrait' : 'landscape';
      const label = i === 0 ? 'PORTRAIT' : 'LANDSCAPE';
      const bx = (g.orientBaseX ?? g.baseX) + i * (g.btnW + g.btnGap);
      this._renderIronPill(r, bx, g.orientBtnY, g.btnW, g.btnH, label, orient === key);
    }

    drawIronActionButton(r, g.qualityX, g.qualityY, g.qualityW, g.qualityH,
      `GFX · ${quality}`,
      { accent: IRON_PALETTE.brass, fontSize: uiSize(10) });
    drawIronActionButton(r, g.themeX, g.themeY, g.themeW, g.themeH,
      `THEME · ${theme}`,
      { accent: IRON_PALETTE.brass, fontSize: uiSize(10) });

    drawIronActionButton(r, g.analyticsX, g.analyticsY, g.analyticsW, g.analyticsH,
      analyticsOn ? 'STATS · ON' : 'STATS · OFF',
      { accent: analyticsOn ? IRON_PALETTE.brass : '#8a8098', fontSize: uiSize(10) });
    drawIronActionButton(r, g.motionX, g.motionY, g.motionW, g.motionH,
      reduceMotion ? 'MOTION · LOW' : 'MOTION · FULL',
      { accent: reduceMotion ? IRON_PALETTE.brass : '#8a8098', fontSize: uiSize(10) });
    drawIronActionButton(r, g.contrastX, g.contrastY, g.contrastW, g.contrastH,
      hiContrast ? 'THREAT · HIGH' : 'THREAT · STD',
      { accent: hiContrast ? IRON_PALETTE.brass : '#8a8098', fontSize: uiSize(10) });
    drawIronActionButton(r, g.textX, g.textY, g.textW, g.textH,
      textLarge ? 'TEXT · LARGE' : 'TEXT · STD',
      { accent: textLarge ? IRON_PALETTE.brass : '#8a8098', fontSize: uiSize(10) });

    const premium = this.meta?.isPremium?.() || this.state.state.meta?.premiumUnlocked;
    drawIronActionButton(r, g.restoreX, g.restoreY, g.restoreW, g.restoreH,
      premium ? 'AD-FREE · OWNED' : 'RESTORE PURCHASES',
      { accent: premium ? IRON_PALETTE.brass : '#8a8098', fontSize: uiSize(12) });

    r.drawText('orientation reloads the game',
      CANVAS_WIDTH / 2, g.hintY,
      { size: uiSize(10), italic: true, align: 'center',
        family: FONT_BODY, color: IRON_PALETTE.boneDim });
    this._renderModalCloseButton(r, g.closeY);
  }

  _settingsVolumeHitTest(x, y) {
    if (this.modal !== 'settings') return false;
    const g = this._settingsLayout();
    return x >= g.soundCardX && x <= g.soundCardX + g.soundCardW &&
      y >= g.soundCardY && y <= g.soundCardY + g.soundCardH;
  }

  _settingsOrientationHitTest(x, y) {
    if (this.modal !== 'settings') return null;
    const g = this._settingsLayout();
    for (let i = 0; i < 2; i++) {
      const bx = (g.orientBaseX ?? g.baseX) + i * (g.btnW + g.btnGap);
      if (x >= bx && x <= bx + g.btnW && y >= g.orientBtnY && y <= g.orientBtnY + g.btnH) {
        return i === 0 ? 'portrait' : 'landscape';
      }
    }
    return null;
  }

  // --- About modal -------------------------------------------------
  _aboutLayout() {
    if (IS_LANDSCAPE) {
      const modalX = 72;
      const modalY = 14;
      const modalW = CANVAS_WIDTH - modalX * 2;
      const modalH = CANVAS_HEIGHT - modalY * 2;
      return {
        modalX, modalY, modalW, modalH,
        brandY: modalY + 72,
        versionY: modalY + 94,
        descriptionX: modalX + 28,
        descriptionY: modalY + 112,
        descriptionW: modalW - 56,
        descriptionH: 58,
        badgesY: modalY + 184,
        badgesH: 38,
        ratingX: modalX + 104,
        ratingY: modalY + 236,
        ratingW: modalW - 208,
        ratingH: 88,
        rateX: modalX + 152,
        rateY: modalY + 336,
        rateW: modalW - 304,
        rateH: 42,
        closeY: modalY + modalH - 54
      };
    }

    const modalX = 34;
    const modalH = 670;
    const modalY = (CANVAS_HEIGHT - modalH) / 2;
    const modalW = CANVAS_WIDTH - modalX * 2;
    return {
      modalX, modalY, modalW, modalH,
      brandY: modalY + 92,
      versionY: modalY + 120,
      descriptionX: modalX + 22,
      descriptionY: modalY + 148,
      descriptionW: modalW - 44,
      descriptionH: 104,
      badgesY: modalY + 276,
      badgesH: 48,
      ratingX: modalX + 22,
      ratingY: modalY + 350,
      ratingW: modalW - 44,
      ratingH: 140,
      rateX: modalX + 44,
      rateY: modalY + 512,
      rateW: modalW - 88,
      rateH: 52,
      closeY: modalY + modalH - 66
    };
  }

  _renderAbout(r) {
    const g = this._aboutLayout();
    const cx = CANVAS_WIDTH / 2;
    this._renderIronModalChrome(r, g, t('title.about'), t('about.subtitle'));

    r.drawText(APP_NAME.toUpperCase(), cx, g.brandY, {
      size: uiSize(IS_LANDSCAPE ? 24 : 30), bold: true, align: 'center',
      family: FONT_DISPLAY, color: IRON_PALETTE.brassHi
    });
    r.drawText(`${t('about.version')}  ${APP_VERSION}`, cx, g.versionY, {
      size: uiSize(10), align: 'center', family: FONT_MONO,
      color: IRON_PALETTE.boneDim
    });

    drawInsetCard(r.ctx, g.descriptionX, g.descriptionY, g.descriptionW, g.descriptionH, {
      borderColor: IRON_PALETTE.brassDark
    });
    TitleScreen._drawWrapped(
      r,
      t('about.description'),
      cx,
      g.descriptionY + (IS_LANDSCAPE ? 14 : 24),
      g.descriptionW - 36,
      g.descriptionH - 24,
      {
        size: uiSize(IS_LANDSCAPE ? 12 : 15), italic: true, align: 'center',
        family: FONT_BODY, color: IRON_PALETTE.bone
      }
    );

    const badges = [t('about.turn_based'), t('about.offline'), t('about.no_ads')];
    const badgeGap = IS_LANDSCAPE ? 14 : 8;
    const badgeAreaW = g.modalW - (IS_LANDSCAPE ? 112 : 44);
    const badgeW = (badgeAreaW - badgeGap * 2) / 3;
    const badgeX = g.modalX + (g.modalW - badgeAreaW) / 2;
    for (let i = 0; i < badges.length; i++) {
      const x = badgeX + i * (badgeW + badgeGap);
      drawInsetCard(r.ctx, x, g.badgesY, badgeW, g.badgesH, {
        borderColor: IRON_PALETTE.plate2
      });
      r.drawText(badges[i], x + badgeW / 2, g.badgesY + g.badgesH / 2, {
        size: uiSize(IS_LANDSCAPE ? 9 : 10), bold: true, align: 'center', baseline: 'middle',
        family: FONT_DISPLAY, color: IRON_PALETTE.brass
      });
    }

    drawInsetCard(r.ctx, g.ratingX, g.ratingY, g.ratingW, g.ratingH, {
      borderColor: IRON_PALETTE.brass
    });
    r.drawText('★  ★  ★  ★  ★', cx, g.ratingY + (IS_LANDSCAPE ? 18 : 30), {
      size: uiSize(IS_LANDSCAPE ? 20 : 26), bold: true, align: 'center',
      family: FONT_DISPLAY, color: BRASS_HI
    });
    const feedback = this._aboutFeedback && this._t < this._aboutFeedbackUntil
      ? this._aboutFeedback
      : t('about.rate_prompt');
    r.drawText(feedback, cx, g.ratingY + (IS_LANDSCAPE ? 58 : 92), {
      size: uiSize(IS_LANDSCAPE ? 11 : 13), italic: true, align: 'center',
      family: FONT_BODY,
      color: this._aboutFeedback && this._t < this._aboutFeedbackUntil
        ? IRON_PALETTE.ember : IRON_PALETTE.boneDim
    });

    const halfGap = 10;
    const halfBtnW = Math.floor((g.rateW - halfGap) / 2);
    drawIronActionButton(r, g.rateX, g.rateY, halfBtnW, g.rateH, t('about.rate'), {
      accent: IRON_PALETTE.brass,
      fontSize: uiSize(IS_LANDSCAPE ? 9.5 : 10.5)
    });
    drawIronActionButton(r, g.rateX + halfBtnW + halfGap, g.rateY, halfBtnW, g.rateH, 'SHARE', {
      accent: IRON_PALETTE.brass,
      fontSize: uiSize(IS_LANDSCAPE ? 9.5 : 10.5)
    });
    this._renderModalCloseButton(r, g.closeY);
  }

  async _shareGame() {
    const shareText = `Explore 100 dark-fantasy floors in ${APP_NAME}!`;
    const shareUrl = 'https://play.google.com/store/apps/details?id=com.shadowdepths.game';
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: APP_NAME, text: shareText, url: shareUrl });
        this._aboutFeedback = 'Thanks for sharing!';
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(`${shareText} ${shareUrl}`);
        this._aboutFeedback = 'Store link copied!';
      } else {
        this._aboutFeedback = 'Share via Google Play';
      }
    } catch {
      this._aboutFeedback = 'Share cancelled';
    }
    this._aboutFeedbackUntil = this._t + 2.5;
  }

  // --- Daily & Offline Rewards modal --------------------------------
  _rewardsLayout() {
    const canvasH = Layout.canvasH || CANVAS_HEIGHT;
    const modalX = IS_LANDSCAPE ? 60 : 24;
    const modalW = CANVAS_WIDTH - modalX * 2;
    const modalH = IS_LANDSCAPE ? 416 : 592;
    const modalY = Math.max(10, Math.round((canvasH - modalH) / 2));
    const closeH = IS_LANDSCAPE ? 40 : 48;
    const closeY = modalY + modalH - closeH - 14;
    const dailyBtnY = modalY + (IS_LANDSCAPE ? 214 : 306);
    const offlineCardY = dailyBtnY + (IS_LANDSCAPE ? 52 : 62);
    const offlineBtnY = offlineCardY + (IS_LANDSCAPE ? 48 : 62);
    return {
      modalX, modalY, modalW, modalH, closeY,
      dailyGridY: modalY + 74,
      dailyBtn: { x: modalX + 24, y: dailyBtnY, w: modalW - 48, h: 44 },
      offlineCardY,
      offlineBtn: { x: modalX + 24, y: offlineBtnY, w: modalW - 48, h: 42 }
    };
  }

  _renderRewards(r) {
    const g = this._rewardsLayout();
    const cx = CANVAS_WIDTH / 2;
    this._renderIronModalChrome(r, g, 'VIGIL REWARDS', 'daily tribute & offline watchman cache');

    const daily = this.meta?.nextDailyRewardInfo?.() || {
      claimedToday: false, streak: 0, dayNumber: 1, coins: 15, schedule: [15, 25, 35, 50, 65, 80, 120]
    };
    const offline = this.meta?.pendingOfflineInfo?.() || { coins: 0, elapsedMs: 0, ready: false };

    r.drawText(`7-DAY DESCENT STREAK  ·  DAY ${daily.dayNumber}`, cx, g.dailyGridY, {
      size: uiSize(10.5), bold: true, align: 'center', family: FONT_DISPLAY, color: IRON_PALETTE.brass
    });

    // 7-day grid (4 top + 3 bottom centered)
    const schedule = daily.schedule;
    const cardGap = 8;
    const cardW = Math.floor((g.modalW - 40 - cardGap * 3) / 4);
    const cardH = IS_LANDSCAPE ? 54 : 84;
    const row1Y = g.dailyGridY + 20;
    const row2Y = row1Y + cardH + 8;

    for (let i = 0; i < schedule.length; i++) {
      const row = i < 4 ? 0 : 1;
      const col = i < 4 ? i : i - 4;
      const rowCount = row === 0 ? 4 : 3;
      const rowTotalW = rowCount * cardW + (rowCount - 1) * cardGap;
      const rx = g.modalX + (g.modalW - rowTotalW) / 2 + col * (cardW + cardGap);
      const ry = row === 0 ? row1Y : row2Y;
      const dayNum = i + 1;
      const isCurrent = dayNum === daily.dayNumber;
      const isDone = dayNum < daily.dayNumber || (isCurrent && daily.claimedToday);
      drawInsetCard(r.ctx, rx, ry, cardW, cardH, {
        borderColor: isCurrent && !daily.claimedToday ? BRASS_HI : isDone ? '#6ad07c' : IRON_PALETTE.plate2
      });
      r.drawText(`DAY ${dayNum}`, rx + cardW / 2, ry + 14, {
        size: uiSize(8.5), bold: true, align: 'center', family: FONT_MONO,
        color: isCurrent ? BRASS_HI : IRON_PALETTE.boneDim
      });
      r.drawText(isDone ? '✓' : `+${schedule[i]}`, rx + cardW / 2, ry + cardH * 0.56, {
        size: uiSize(isDone ? 18 : 15), bold: true, align: 'center', baseline: 'middle',
        family: FONT_MONO, color: isDone ? '#6ad07c' : BRASS_HI
      });
      if (!isDone) {
        r.drawText('◈', rx + cardW / 2, ry + cardH - 12, {
          size: uiSize(9), align: 'center', baseline: 'middle', family: FONT_DISPLAY, color: BRASS
        });
      }
    }

    drawIronActionButton(
      r, g.dailyBtn.x, g.dailyBtn.y, g.dailyBtn.w, g.dailyBtn.h,
      daily.claimedToday ? 'CLAIMED TODAY  ✓' : `CLAIM DAY ${daily.dayNumber} (+${daily.coins} ◈)`,
      { accent: daily.claimedToday ? '#5a5568' : BRASS, disabled: daily.claimedToday, fontSize: uiSize(11) }
    );

    // Offline Watchman's Cache
    drawInsetCard(r.ctx, g.modalX + 20, g.offlineCardY, g.modalW - 40, IS_LANDSCAPE ? 96 : 114, {
      borderColor: offline.ready ? BRASS : IRON_PALETTE.plate2
    });
    r.drawText("WATCHMAN'S OFFLINE CACHE", cx, g.offlineCardY + 14, {
      size: uiSize(10.5), bold: true, align: 'center', family: FONT_DISPLAY, color: IRON_PALETTE.brass
    });
    const mins = Math.floor((offline.elapsedMs || 0) / 60000);
    const hrs = Math.floor(mins / 60);
    const offlineDesc = offline.ready
      ? `Away ${hrs > 0 ? `${hrs}h ${mins % 60}m` : `${mins}m`}  ·  +${offline.coins} coins gathered`
      : 'Gathers 4 coins/hour while away (up to 12h · min 15m)';
    r.drawText(offlineDesc, cx, g.offlineCardY + 36, {
      size: uiSize(10), italic: true, align: 'center', family: FONT_BODY,
      color: offline.ready ? IRON_PALETTE.bone : IRON_PALETTE.boneDim
    });
    drawIronActionButton(
      r, g.offlineBtn.x, g.offlineBtn.y, g.offlineBtn.w, g.offlineBtn.h,
      offline.ready ? `CLAIM CACHE (+${offline.coins} ◈)` : 'CACHE FILLING...',
      { accent: offline.ready ? BRASS : '#5a5568', disabled: !offline.ready, fontSize: uiSize(11) }
    );

    if (this._shopFeedback && this._t < this._shopFeedbackUntil) {
      r.drawText(this._shopFeedback, cx, g.closeY - 12, {
        size: uiSize(10.5), bold: true, align: 'center', baseline: 'bottom',
        family: FONT_MONO, color: '#ffe082'
      });
    }
    this._renderModalCloseButton(r, g.closeY);
  }

  async _openRatingPage() {
    try {
      await openPlayStore();
      this._aboutFeedback = '';
    } catch {
      this._aboutFeedback = t('about.rate_failed');
      this._aboutFeedbackUntil = this._t + 2.5;
    }
  }

  // --- Meta-progress modal ------------------------------------------
  _renderMeta(r) {
    const m = this.state.state.meta;
    const lines = [
      ['Total runs',     (m.runsCompleted || 0) + (m.runsDied || 0)],
      ['Victories',      m.runsCompleted || 0],
      ['Deaths',         m.runsDied || 0],
      ['High score',     m.highscore || 0],
      ['Coins earned',   m.coins || 0],
      ['Upgrades owned', Object.values(m.shopUpgrades || {}).reduce((a, b) => a + b, 0)],
      ['Unlocks',        (m.unlocks || []).length]
    ];
    // Daily leaderboard — last 7 days of best scores.
    const dailyEntries = Object.entries(m.dailyScores || {})
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .slice(0, 7);
    const showLeaderboard = dailyEntries.length > 0;

    const lineSpacing = IS_LANDSCAPE ? 22 : 30;
    const leaderH = showLeaderboard ? (28 + dailyEntries.length * 16) : 0;
    const closeH = IS_LANDSCAPE ? 40 : 48;
    const closeMargin = 14;
    const contentH = lines.length * lineSpacing + 70 + leaderH;
    const modalH = contentH + closeH + closeMargin * 2;
    const modalY = Math.max(12, (CANVAS_HEIGHT - modalH) / 2);
    const modalX = IS_LANDSCAPE ? 60 : 40;
    const modalW = CANVAS_WIDTH - modalX * 2;
    r.drawRect(modalX, modalY, modalW, modalH, COLOR.bgPanel);
    r.drawStrokedRect(modalX, modalY, modalW, modalH, COLOR.gold, 1);
    r.drawText('META-PROGRESS', CANVAS_WIDTH / 2, modalY + 24,
      { size: 18, bold: true, align: 'center', family: FONT_DISPLAY, color: COLOR.gold });
    r.drawText('what the depths remember', CANVAS_WIDTH / 2, modalY + 46,
      { size: 10, italic: true, align: 'center', family: FONT_BODY, color: COLOR.textMuted });
    for (let i = 0; i < lines.length; i++) {
      const [label, value] = lines[i];
      const ly = modalY + 70 + i * lineSpacing;
      r.drawText(label, modalX + 24, ly,
        { size: 12, align: 'left', family: FONT_BODY, color: COLOR.textMuted });
      r.drawText(String(value), modalX + modalW - 24, ly,
        { size: 13, bold: true, align: 'right', family: FONT_MONO, color: COLOR.gold });
    }
    // Daily seed leaderboard rows.
    if (showLeaderboard) {
      const leaderY = modalY + 70 + lines.length * lineSpacing + 8;
      r.drawText('DAILY SEED — RECENT BEST', CANVAS_WIDTH / 2, leaderY,
        { size: 11, bold: true, align: 'center', family: FONT_DISPLAY, color: COLOR.gold });
      for (let i = 0; i < dailyEntries.length; i++) {
        const [date, score] = dailyEntries[i];
        const ly = leaderY + 18 + i * 16;
        r.drawText(date, modalX + 24, ly,
          { size: 11, align: 'left', family: FONT_MONO, color: COLOR.textMuted });
        r.drawText(String(score), modalX + modalW - 24, ly,
          { size: 11, align: 'right', family: FONT_MONO, color: COLOR.textXP });
      }
    }
    const closeY = modalY + modalH - closeH - closeMargin;
    this._renderModalCloseButton(r, closeY);
  }

  // --- Codex modal --------------------------------------------------
  _codexGeometry() {
    const canvasH = Layout.canvasH || CANVAS_HEIGHT;
    const canvasW = Layout.canvasW || CANVAS_WIDTH;
    const modalX = 12;
    const modalY = 16;
    const modalW = canvasW - 24;
    const modalH = canvasH - 32;
    const tabH = IS_LANDSCAPE ? 28 : 32;
    const tabY = modalY + (IS_LANDSCAPE ? 48 : 56);
    const listY = tabY + tabH + 8;
    const closeH = IS_LANDSCAPE ? 40 : 48;
    const closeY = modalY + modalH - closeH - 14;
    return { modalX, modalY, modalW, modalH, tabH, tabY, listY, closeH, closeY };
  }

  _codexTabs() {
    const m = this.state.state.meta;
    const seen = (m.discoveredItems || []).length;
    const allItems = Object.keys(this.content.items || {}).length;
    const seenE = (m.discoveredEnemies || []).length;
    const allE = Object.keys(this.content.enemies || {}).length;
    const seenB = (m.discoveredBiomes || []).length;
    const allB = (this.content.biomes?.biomes || []).length;
    const unlockedAch = (m.achievementsUnlocked || []).length;
    const allAch = (this.content.achievements?.achievements || []).length;
    return [
      { id: 'items',     label: 'ITEMS',   count: `${seen}/${allItems}` },
      { id: 'enemies',   label: 'HORRORS', count: `${seenE}/${allE}` },
      { id: 'biomes',    label: 'BIOMES',  count: `${seenB}/${allB}` },
      { id: 'achieve',   label: 'TROPHIES',count: `${unlockedAch}/${allAch}` }
    ];
  }

  _renderCodex(r) {
    if (!this._codexTab) this._codexTab = 'items';
    const g = this._codexGeometry();
    this._renderIronModalChrome(r, g, 'CODEX', 'a chronicle of what you have seen');

    const tabs = this._codexTabs();
    const tabW = (g.modalW - 16) / tabs.length;
    for (let i = 0; i < tabs.length; i++) {
      const t = tabs[i];
      const active = t.id === this._codexTab;
      const x = g.modalX + 8 + i * tabW;
      this._renderIronTab(r, x + 2, g.tabY, tabW - 4, g.tabH, t.label, t.count, active);
    }

    this._renderCodexList(r, g);
    this._renderModalCloseButton(r, g.closeY);
  }

  _codexListLayout(g = null) {
    if (!g) g = this._codexGeometry();
    const tab = this._codexTab;
    const m = this.state.state.meta;
    let entries = [];
    if (tab === 'items') {
      const defs = this.content.items || {};
      const seen = new Set(m.discoveredItems || []);
      entries = Object.values(defs).map((d) => ({
        id: d.id, name: d.name, rarity: d.rarity,
        lore: d.lore, spriteKey: d.spriteKey,
        seen: seen.has(d.id)
      }));
    } else if (tab === 'enemies') {
      const defs = this.content.enemies || {};
      const seen = new Set(m.discoveredEnemies || []);
      entries = Object.values(defs).map((d) => ({
        id: d.id, name: d.name, rarity: 'common',
        lore: (this.lore?.enemy?.(d.id) || d.lore || ''),
        spriteKey: d.spriteKey, seen: seen.has(d.id)
      }));
    } else if (tab === 'biomes') {
      const defs = this.content.biomes?.biomes || [];
      const seen = new Set(m.discoveredBiomes || []);
      entries = defs.map((d) => ({
        id: d.id, name: d.name, rarity: 'rare',
        lore: d.atmosphere || (this.lore?.floor?.(d.name) || ''),
        spriteKey: null, seen: seen.has(d.id)
      }));
    } else if (tab === 'achieve') {
      const defs = this.content.achievements?.achievements || [];
      const unlocked = new Set(m.achievementsUnlocked || []);
      const counters = m.achievementCounters || {};
      entries = defs.map((d) => {
        const have = counters[d.trigger] || 0;
        const isDone = unlocked.has(d.id);
        const progress = isDone ? '' : ` (${Math.min(have, d.threshold)}/${d.threshold})`;
        return {
          id: d.id, name: d.name + progress, rarity: isDone ? 'legendary' : 'common',
          lore: d.description, spriteKey: null, seen: isDone
        };
      });
    }

    const rowH = IS_LANDSCAPE ? 32 : 46;
    const listX = g.modalX + 8;
    const listW = g.modalW - 16;
    const footReserve = 34;
    const listH = g.closeY - g.listY - 16 - footReserve;
    const perPage = Math.max(1, Math.floor(listH / rowH));
    const totalPages = Math.max(1, Math.ceil(entries.length / perPage));
    if (!this._codexPage) this._codexPage = 0;
    if (this._codexPage >= totalPages) this._codexPage = totalPages - 1;
    const start = this._codexPage * perPage;
    const slice = entries.slice(start, start + perPage);
    const footY = g.listY + perPage * rowH + 2;
    return { g, rowH, listX, listW, perPage, totalPages, slice, footY };
  }

  _renderCodexList(r, g) {
    if (this._codexDetail) {
      this._renderCodexDetail(r, g, this._codexDetail);
      return;
    }

    const { rowH, listX, listW, perPage, totalPages, slice, footY } = this._codexListLayout(g);

    const loreSize = uiSize(12);
    for (let i = 0; i < slice.length; i++) {
      const e = slice[i];
      const ry = g.listY + i * rowH;
      drawInsetCard(r.ctx, listX, ry, listW, rowH - 2, {
        borderColor: e.seen ? rarityColor(e.rarity) : IRON_PALETTE.plate2
      });

      const iconSize = rowH - 10;
      const iconX = listX + 6;
      const iconY = ry + 5;
      r.ctx.fillStyle = IRON_PALETTE.ink;
      r.ctx.fillRect(iconX, iconY, iconSize, iconSize);
      if (e.seen && e.spriteKey && r.sprites) {
        r.sprites.draw(e.spriteKey, r.ctx, iconX, iconY, { size: iconSize, enemyId: e.id });
      } else if (!e.seen) {
        r.drawText('?', iconX + iconSize / 2, iconY + iconSize / 2,
          { size: uiSize(16), bold: true, align: 'center', baseline: 'middle',
            family: FONT_DISPLAY, color: IRON_PALETTE.boneDim });
      }

      const tx = iconX + iconSize + 10;
      const textW = listW - (tx - listX) - 8;
      const name = e.seen ? e.name : '???';
      const nameColor = e.seen ? rarityColor(e.rarity) : IRON_PALETTE.boneDim;
      r.drawText(TitleScreen._fitText(r, name, textW, uiSize(13)), tx, ry + 6,
        { size: uiSize(13), bold: true, family: FONT_DISPLAY, color: nameColor });
      if (e.seen && e.lore) {
        TitleScreen._drawWrapped(r, `"${e.lore}"`, tx, ry + 22, textW, rowH - 26, {
          size: loreSize, italic: true, family: FONT_BODY, color: IRON_PALETTE.bone
        });
      } else if (!e.seen) {
        r.drawText('not yet seen in the depths', tx, ry + 24,
          { size: loreSize, italic: true, family: FONT_BODY, color: IRON_PALETTE.boneDim });
      }
    }

    if (totalPages > 1) {
      r.drawText(`Page ${this._codexPage + 1} / ${totalPages}`,
        CANVAS_WIDTH / 2, footY,
        { size: uiSize(10), align: 'center', family: FONT_MONO, color: IRON_PALETTE.boneDim });
      const btnW = 72, btnH = 28;
      const prevX = listX + 4, nextX = listX + listW - btnW - 4;
      this._renderIronPill(r, prevX, footY - 4, btnW, btnH, '◀ PREV', false);
      this._renderIronPill(r, nextX, footY - 4, btnW, btnH, 'NEXT ▶', false);
    }
  }

  _renderCodexDetail(r, g, entry) {
    const listX = g.modalX + 8;
    const listW = g.modalW - 16;
    const panelY = g.listY;
    const panelH = g.closeY - g.listY - 44;
    const cx = listX + listW / 2;
    const col = rarityColor(entry.rarity);
    const ctx = r.ctx;

    drawInsetCard(ctx, listX, panelY, listW, panelH, { borderColor: col });

    const iconSize = IS_LANDSCAPE ? 88 : 112;
    const iconX = cx - iconSize / 2;
    const iconY = panelY + 20;
    ctx.save();
    ctx.shadowColor = col;
    ctx.shadowBlur = 18;
    r.drawRect(iconX - 4, iconY - 4, iconSize + 8, iconSize + 8, '#08060c');
    r.drawStrokedRect(iconX - 4, iconY - 4, iconSize + 8, iconSize + 8, col, 2);
    ctx.restore();
    r.drawRect(iconX, iconY, iconSize, iconSize, COLOR.bgPanel);
    r.drawStrokedRect(iconX, iconY, iconSize, iconSize, col, 1);
    if (entry.spriteKey && r.sprites) {
      r.sprites.draw(entry.spriteKey, r.ctx, iconX + 10, iconY + 10, { size: iconSize - 20, enemyId: entry.id });
    }

    const nameY = iconY + iconSize + 18;
    const name = entry.name.toUpperCase();
    r.drawText(TitleScreen._fitText(r, name, listW - 32, 18),
      cx, nameY,
      { size: 18, bold: true, align: 'center', family: FONT_DISPLAY, color: col });

    const chipW = Math.max(72, entry.rarity.length * 9 + 24);
    const chipX = cx - chipW / 2;
    const chipY = nameY + 16;
    r.drawRect(chipX, chipY, chipW, 18, '#1a1218');
    r.drawStrokedRect(chipX, chipY, chipW, 18, col, 1);
    r.drawText(entry.rarity.toUpperCase(), cx, chipY + 9,
      { size: 10, align: 'center', baseline: 'middle', family: FONT_MONO, color: col });

    if (entry.lore) {
      const loreX = listX + 16;
      const loreY = chipY + 30;
      const loreW = listW - 32;
      const loreH = panelY + panelH - loreY - 28;
      drawInsetCard(ctx, loreX, loreY, loreW, loreH, { borderColor: col });
      ctx.fillStyle = col;
      ctx.fillRect(loreX, loreY, 3, loreH);
      TitleScreen._drawWrapped(r, `"${entry.lore}"`, loreX + 12, loreY + 12, loreW - 20, loreH - 20, {
        size: uiSize(IS_LANDSCAPE ? 13 : 15), italic: true, family: FONT_BODY, color: IRON_PALETTE.bone
      });
    }

    r.drawText('— tap to return —', cx, panelY + panelH - 12,
      { size: 9, italic: true, align: 'center', family: FONT_BODY, color: COLOR.textMuted });
  }

  static _fitText(r, text, maxW, size) {
    const opts = { size, family: FONT_DISPLAY, bold: true };
    if (r.measureText(text, opts) <= maxW) return text;
    let out = text;
    while (out.length > 1 && r.measureText(`${out}…`, opts) > maxW) out = out.slice(0, -1);
    return `${out}…`;
  }

  static _drawWrapped(r, text, x, y, maxW, maxH, opts) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lineH = (opts.size || 12) + 4;
    const maxLines = Math.max(1, Math.floor(maxH / lineH));
    const lines = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (r.measureText(next, opts) <= maxW) {
        line = next;
      } else {
        if (line) lines.push(line);
        line = word;
      }
      if (lines.length >= maxLines) break;
    }
    if (line && lines.length < maxLines) lines.push(line);
    if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
      let last = lines[maxLines - 1];
      while (last.length > 0 && r.measureText(`${last}…`, opts) > maxW) last = last.slice(0, -1);
      lines[maxLines - 1] = `${last}…`;
    }
    for (let i = 0; i < lines.length; i++) {
      r.drawText(lines[i], x, y + i * lineH, opts);
    }
  }

  // --- Shop modal ---------------------------------------------------
  _shopGeometry() {
    const upgrades = this.content.shop?.upgrades || [];
    const cols = IS_LANDSCAPE ? 2 : 1;
    const rows = Math.ceil(upgrades.length / cols);
    const rowH = IS_LANDSCAPE ? 68 : 64;
    const headerH = 58;
    const closeH = IS_LANDSCAPE ? 40 : 48;
    const closeMargin = 14;
    const footerH = closeH + closeMargin * 2;
    const listH = rows * rowH;
    const idealH = headerH + listH + footerH;
    const maxModalH = CANVAS_HEIGHT - (IS_LANDSCAPE ? 24 : 48);
    const modalH = Math.min(idealH, maxModalH);
    const modalY = Math.max(IS_LANDSCAPE ? 8 : 16, (CANVAS_HEIGHT - modalH) / 2);
    const modalX = 16;
    const modalW = CANVAS_WIDTH - modalX * 2;
    const listTop = modalY + headerH;
    const listViewH = modalH - headerH - footerH;
    const scrollMax = Math.max(0, listH - listViewH);
    this._shopScroll = Math.max(0, Math.min(this._shopScroll || 0, scrollMax));
    const cardPad = 8;
    const cardGap = 8;
    const cardW = (modalW - cardPad * 2 - cardGap * (cols - 1)) / cols;
    const cardH = rowH - cardGap;
    const cards = [];
    for (let i = 0; i < upgrades.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = modalX + cardPad + col * (cardW + cardGap);
      const cy = listTop + row * rowH - this._shopScroll;
      cards.push({ x: cx, y: cy, w: cardW, h: cardH, index: i });
    }
    return {
      modalX, modalY, modalW, modalH,
      headerH, closeH, closeMargin, listTop, listViewH, scrollMax,
      closeY: modalY + modalH - closeH - closeMargin,
      cards
    };
  }
  _renderShop(r) {
    const upgrades = this.content.shop?.upgrades || [];
    const g = this._shopGeometry();
    const coins = this.state.state.meta.coins || 0;
    this._renderIronModalChrome(r, g, 'EMPORIUM', `◈  ${coins} coins`);

    const ctx = r.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(g.modalX + 4, g.listTop, g.modalW - 8, g.listViewH);
    ctx.clip();

    for (let i = 0; i < upgrades.length; i++) {
      const u = upgrades[i];
      const card = g.cards[i];
      const ownedLevel = this.meta?.upgradeLevel(u.id) || 0;
      const maxed = ownedLevel >= (u.maxLevel || 1);
      const cost = TitleScreen._nextCost(u, ownedLevel);
      const canAfford = coins >= cost;
      const borderCol = maxed ? IRON_PALETTE.plate2
        : canAfford ? '#6b9156' : '#8b4a4a';
      drawInsetCard(r.ctx, card.x, card.y, card.w, card.h, { borderColor: borderCol });

      const levelTxt = u.maxLevel > 1
        ? `  ${ownedLevel}/${u.maxLevel}`
        : (ownedLevel > 0 ? '  OWNED' : '');
      r.drawText(`${u.name}${levelTxt}`, card.x + 10, card.y + 8,
        { size: uiSize(13), bold: true, family: FONT_DISPLAY, color: IRON_PALETTE.brass });
      const descW = card.w - 96;
      TitleScreen._drawWrapped(r, u.description, card.x + 10, card.y + 26, descW, card.h - 34, {
        size: uiSize(12), italic: true, family: FONT_BODY, color: IRON_PALETTE.bone
      });

      const btnW = 76, btnH = 32;
      const btnX = card.x + card.w - btnW - 8;
      const btnY = card.y + card.h - btnH - 8;
      const label = maxed ? 'MAX' : `${cost} ◈`;
      drawIronActionButton(r, btnX, btnY, btnW, btnH, label, {
        disabled: maxed,
        accent: maxed ? IRON_PALETTE.boneDim
          : canAfford ? '#a8ff90' : '#ff9090',
        fontSize: uiSize(11)
      });
    }
    ctx.restore();

    if (g.scrollMax > 0) {
      const trackX = g.modalX + g.modalW - 10;
      const trackY = g.listTop + 4;
      const trackH = g.listViewH - 8;
      ctx.fillStyle = IRON_PALETTE.plate1;
      ctx.fillRect(trackX, trackY, 4, trackH);
      const thumbH = Math.max(24, trackH * (g.listViewH / (g.listViewH + g.scrollMax)));
      const thumbY = trackY + (g.scrollMax > 0
        ? (this._shopScroll / g.scrollMax) * (trackH - thumbH) : 0);
      ctx.fillStyle = IRON_PALETTE.brassDark;
      ctx.fillRect(trackX, thumbY, 4, thumbH);
    }

    if (this._shopFeedback && this._t < this._shopFeedbackUntil) {
      r.drawText(this._shopFeedback, CANVAS_WIDTH / 2, g.closeY - 10,
        { size: uiSize(11), italic: true, align: 'center',
          family: FONT_BODY, color: IRON_PALETTE.ember });
    }
    this._renderModalCloseButton(r, g.closeY);
  }
  static _nextCost(u, currentLevel) {
    return (u.cost ?? 0) + (u.costGrowth ?? 0) * currentLevel;
  }
  _tryPurchase(upgrade) {
    if (!this.meta) return;
    const ok = this.meta.purchaseUpgrade(upgrade);
    if (ok) {
      this._shopFeedback = `Bought: ${upgrade.name}`;
    } else {
      const ownedLevel = this.meta.upgradeLevel(upgrade.id);
      if (ownedLevel >= (upgrade.maxLevel || 1)) {
        this._shopFeedback = 'Already at max level.';
      } else {
        this._shopFeedback = 'Not enough coins.';
      }
    }
    this._shopFeedbackUntil = this._t + 2.5;
    Object.assign(this.state.state.meta, this.meta.state);
  }

  // --- hit-test ------------------------------------------------------
  hitTest(x, y) {
    // Character picker handles its own raw-pointer taps — let them pass
    // through as `pointer` actions rather than packaging a buttonIndex.
    if (this.characterSelect?.open) return -1;
    // Modal-specific hit tests first.
    if (this.modal === 'shop') {
      const g = this._shopGeometry();
      const btnW = 76, btnH = 32;
      if (g.scrollMax > 0) {
        const trackX = g.modalX + g.modalW - 14;
        if (x >= trackX && x <= g.modalX + g.modalW &&
            y >= g.listTop && y <= g.listTop + g.listViewH) {
          const ratio = (y - g.listTop) / Math.max(1, g.listViewH);
          this._shopScroll = Math.round(ratio * g.scrollMax);
          return -1;
        }
        if (y >= g.listTop && y <= g.listTop + g.listViewH &&
            x >= g.modalX && x <= g.modalX + g.modalW - 16) {
          const step = 64;
          if (y < g.listTop + 28) this._shopScroll = Math.max(0, this._shopScroll - step);
          else if (y > g.listTop + g.listViewH - 28) {
            this._shopScroll = Math.min(g.scrollMax, this._shopScroll + step);
          }
        }
      }
      for (let i = 0; i < g.cards.length; i++) {
        const card = g.cards[i];
        if (card.y + card.h < g.listTop || card.y > g.listTop + g.listViewH) continue;
        const btnX = card.x + card.w - btnW - 8;
        const btnY = card.y + card.h - btnH - 8;
        if (x >= btnX && x <= btnX + btnW && y >= btnY && y <= btnY + btnH) {
          return 200 + card.index;
        }
      }
      const closeRect = this._modalCloseRect(g.closeY);
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return -1;
    }
    if (this.modal === 'settings') {
      if (this._settingsVolumeHitTest(x, y)) return 302;
      const orient = this._settingsOrientationHitTest(x, y);
      if (orient) return orient === 'portrait' ? 300 : 301;
      const g = this._settingsGeometry();
      if (x >= g.qualityX && x <= g.qualityX + g.qualityW
          && y >= g.qualityY && y <= g.qualityY + g.qualityH) return 310;
      if (x >= g.themeX && x <= g.themeX + g.themeW
          && y >= g.themeY && y <= g.themeY + g.themeH) return 311;
      if (x >= g.analyticsX && x <= g.analyticsX + g.analyticsW
          && y >= g.analyticsY && y <= g.analyticsY + g.analyticsH) return 306;
      if (x >= g.motionX && x <= g.motionX + g.motionW
          && y >= g.motionY && y <= g.motionY + g.motionH) return 307;
      if (x >= g.contrastX && x <= g.contrastX + g.contrastW
          && y >= g.contrastY && y <= g.contrastY + g.contrastH) return 308;
      if (x >= g.textX && x <= g.textX + g.textW
          && y >= g.textY && y <= g.textY + g.textH) return 309;
      if (x >= g.restoreX && x <= g.restoreX + g.restoreW
          && y >= g.restoreY && y <= g.restoreY + g.restoreH) return 303;
      const closeRect = this._modalCloseRect(g.closeY);
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return -1;
    }
    if (this.modal === 'rewards') {
      const g = this._rewardsLayout();
      if (TitleScreen._inside(x, y, g.dailyBtn)) return 600;
      if (TitleScreen._inside(x, y, g.offlineBtn)) return 601;
      const closeRect = this._modalCloseRect(g.closeY);
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return -1;
    }
    if (this.modal === 'about') {
      const g = this._aboutLayout();
      const halfGap = 10;
      const halfBtnW = Math.floor((g.rateW - halfGap) / 2);
      const rateRect = { x: g.rateX, y: g.rateY, w: halfBtnW, h: g.rateH };
      const shareRect = { x: g.rateX + halfBtnW + halfGap, y: g.rateY, w: halfBtnW, h: g.rateH };
      if (TitleScreen._inside(x, y, rateRect)) return 500;
      if (TitleScreen._inside(x, y, shareRect)) return 501;
      const closeRect = this._modalCloseRect(g.closeY);
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return -1;
    }
    if (this.modal === 'controls') {
      const g = this._controlsGeometry();
      const closeRect = this._modalCloseRect(g.closeY);
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return 98;
    }
    if (this.modal === 'codex') {
      const g = this._codexGeometry();
      const tabs = this._codexTabs();
      const tabW = (g.modalW - 16) / tabs.length;
      if (y >= g.tabY && y <= g.tabY + g.tabH) {
        for (let i = 0; i < tabs.length; i++) {
          const tx = g.modalX + 8 + i * tabW;
          if (x >= tx && x <= tx + tabW) return 400 + i;
        }
      }
      if (this._codexDetail) {
        const panelY = g.listY;
        const panelH = g.closeY - g.listY - 44;
        if (x >= g.modalX + 8 && x <= g.modalX + g.modalW - 8 &&
            y >= panelY && y <= panelY + panelH) {
          return 412;
        }
      } else {
        const { rowH, listX, listW, perPage, totalPages, slice, footY } = this._codexListLayout(g);
        if (y >= g.listY && y < g.listY + slice.length * rowH &&
            x >= listX && x <= listX + listW) {
          const row = Math.floor((y - g.listY) / rowH);
          if (row >= 0 && row < slice.length) return 420 + row;
        }
        if (totalPages > 1) {
          const btnW = 72, btnH = 28;
          const prevX = listX + 4, nextX = listX + listW - btnW - 4;
          if (y >= footY - 4 && y <= footY - 4 + btnH) {
            if (x >= prevX && x <= prevX + btnW) return 410;
            if (x >= nextX && x <= nextX + btnW) return 411;
          }
        }
      }
      const closeRect = this._modalCloseRect(g.closeY);
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return -1;
    }
    if (this.modal) {
      // Generic modal (meta) — close on close-button or outside tap.
      const closeRect = this._modalCloseRect();
      if (TitleScreen._inside(x, y, closeRect)) return 99;
      return 98;
    }

    // Menu cards (unified portrait grid + landscape list hit-testing)
    const rects = this._menuCardRects(this._menuItems());
    for (const card of rects) {
      if (TitleScreen._inside(x, y, card)) return card.index;
    }
    return -1;
  }

  static _inside(x, y, rect) {
    return x >= rect.x && x <= rect.x + rect.w &&
           y >= rect.y && y <= rect.y + rect.h;
  }

  /** Shrink title until it fits canvas width (fixes clipped "S"). */
  static _fitTitleSize(renderer, text, startSize) {
    const maxW = CANVAS_WIDTH - 28;
    let size = startSize;
    const opts = { bold: true, family: FONT_DISPLAY };
    while (size > 22 && renderer.measureText(text, { ...opts, size }) > maxW) {
      size -= 2;
    }
    return size;
  }

  /**
   * SHADOW DEPTHS rendered with an animated brass gradient that sweeps
   * left→right (matches `sd-shimmer` keyframe in iron-title-hud.jsx).
   * We achieve the gradient-on-text effect on canvas by:
   *   1. drawing the engraved back-shadow (ink + 2px offset)
   *   2. clipping to the text shape and filling with a sliding linear
   *      gradient that includes a hot bright-gold band.
   */
  _renderShimmerTitle(renderer, text, cx, y, size) {
    const ctx = renderer.ctx;
    ctx.save();
    ctx.font = `bold ${size}px ${FONT_DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const w = ctx.measureText(text).width;
    // Engraved back-shadow.
    ctx.fillStyle = IRON.ink;
    ctx.fillText(text, cx + 2, y + 2);
    // Sliding brass gradient — bright band sweeps across the glyph.
    const phase = (this._t * 0.22) % 1;
    const gx0 = cx - w / 2 - w * 0.4 + phase * w * 1.8;
    const grad = ctx.createLinearGradient(gx0, 0, gx0 + w * 0.8, 0);
    grad.addColorStop(0,     BRASS_DARK);
    grad.addColorStop(0.40,  BRASS_HI);
    grad.addColorStop(0.50,  BRASS_WHITE);
    grad.addColorStop(0.60,  BRASS_HI);
    grad.addColorStop(1,     BRASS_DARK);
    ctx.fillStyle = grad;
    ctx.fillText(text, cx, y);
    ctx.restore();
  }

  /** Ornamental row above title: ─── ✶ ◆ ✶ ─── */
  _renderTitleOrnament(renderer, y) {
    const ctx = renderer.ctx;
    const cx = CANVAS_WIDTH / 2;
    ctx.save();
    // Left line
    const lineG1 = ctx.createLinearGradient(cx - 90, 0, cx - 24, 0);
    lineG1.addColorStop(0, 'rgba(212,172,108,0)');
    lineG1.addColorStop(1, BRASS);
    ctx.fillStyle = lineG1;
    ctx.fillRect(cx - 90, y, 66, 1);
    // Right line
    const lineG2 = ctx.createLinearGradient(cx + 24, 0, cx + 90, 0);
    lineG2.addColorStop(0, BRASS);
    lineG2.addColorStop(1, 'rgba(212,172,108,0)');
    ctx.fillStyle = lineG2;
    ctx.fillRect(cx + 24, y, 66, 1);
    // Flickering stars + center diamond
    const flick1 = 0.7 + 0.3 * Math.sin(this._t * 2.5);
    const flick2 = 0.7 + 0.3 * Math.sin(this._t * 3.1 + 1.2);
    ctx.globalAlpha = flick1;
    renderer.drawText('✶', cx - 16, y - 6,
      { size: 13, align: 'center', color: BRASS, family: FONT_DISPLAY, bold: true });
    ctx.globalAlpha = flick2;
    renderer.drawText('✶', cx + 16, y - 6,
      { size: 13, align: 'center', color: BRASS, family: FONT_DISPLAY, bold: true });
    ctx.globalAlpha = 1;
    // Center diamond (rotated square, zero shadowBlur)
    ctx.save();
    ctx.translate(cx, y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = BRASS;
    ctx.fillRect(-3, -3, 6, 6);
    ctx.restore();
    ctx.restore();
  }

  _renderEmbers(renderer) {
    const ctx = renderer.ctx;
    ctx.save();
    for (const p of this._particles) {
      // Soft two-rect ember glow (zero shadowBlur — 20× faster on Android WebView).
      ctx.fillStyle = p.color;
      ctx.globalAlpha = p.alpha * 0.28;
      ctx.fillRect(p.x - 1.5, p.y - 1.5, p.size + 3, p.size + 3);
      ctx.globalAlpha = p.alpha;
      ctx.fillRect(p.x, p.y, p.size, p.size);
    }
    ctx.restore();
  }

  _renderBackdrop(renderer) {
    const ctx = renderer.ctx;
    const w = CANVAS_WIDTH;
    const h = CANVAS_HEIGHT;
    const lightTheme = this.state?.state?.meta?.settings?.theme === 'parchment';
    const cacheKey = `${w}x${h}|${lightTheme ? 'light' : 'dark'}`;
    if (typeof document !== 'undefined') {
      if (!this._backdropCache || this._backdropCache.key !== cacheKey) {
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const bctx = cv.getContext('2d');
        if (bctx) {
          const fakeR = {
            ctx: bctx,
            drawRect: (rx, ry, rw, rh, col) => { bctx.fillStyle = col; bctx.fillRect(rx, ry, rw, rh); },
            drawStrokedRect: (rx, ry, rw, rh, col, lw = 1) => {
              bctx.strokeStyle = col; bctx.lineWidth = lw;
              bctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
            }
          };
          this._paintStaticBackdrop(fakeR, w, h, lightTheme);
        }
        this._backdropCache = { key: cacheKey, canvas: cv };
      }
      ctx.drawImage(this._backdropCache.canvas, 0, 0, w, h);
    } else {
      this._paintStaticBackdrop(renderer, w, h, lightTheme);
    }
    this._renderAnimatedMuralFx(renderer);
  }

  _paintStaticBackdrop(renderer, w, h, lightTheme) {
    const ctx = renderer.ctx;
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    if (lightTheme) {
      grad.addColorStop(0, '#3a3028');
      grad.addColorStop(0.45, '#2b231d');
      grad.addColorStop(1, '#1c1714');
    } else {
      grad.addColorStop(0, '#221a2e');
      grad.addColorStop(0.45, '#120e18');
      grad.addColorStop(1, '#0a0810');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    renderer.drawRect(0, 0, 28, h, '#0c0a12');
    renderer.drawRect(w - 28, 0, 28, h, '#0c0a12');
    for (let y = 22; y < h - 32; y += 42) {
      renderer.drawRect(8, y, 20, 1, '#24182a');
      renderer.drawRect(w - 28, y + 18, 20, 1, '#24182a');
    }
    renderer.drawRect(0, 0, w, 3, COLOR.goldDim);
    renderer.drawRect(0, h - 4, w, 4, '#1a1420');
    ctx.save();
    ctx.globalAlpha = 0.35;
    renderer.drawRect(0, 0, w, 48, '#000');
    renderer.drawRect(0, h - 56, w, 56, '#000');
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 0.12;
    const cx = w / 2;
    const rg = ctx.createRadialGradient(cx, LAYOUT.logoY + 20, 8, cx, LAYOUT.logoY + 20, 140);
    rg.addColorStop(0, COLOR.gold);
    rg.addColorStop(1, 'transparent');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    this._renderDepthMural(renderer);
  }

  _renderAnimatedMuralFx(renderer) {
    const ctx = renderer.ctx;
    const w = CANVAS_WIDTH;
    const h = CANVAS_HEIGHT;
    const t = this._t;
    ctx.save();
    ctx.globalAlpha = IS_LANDSCAPE ? 0.08 : 0.16;
    for (let i = 0; i < 5; i++) {
      const mistW = 96 + i * 28;
      const mx = ((t * (10 + i * 3) + i * 91) % (w + mistW)) - mistW;
      const my = h - 214 + i * 25 + Math.sin(t * 0.8 + i) * 4;
      renderer.drawRect(mx, my, mistW, 2, i % 2 ? '#d4be7a28' : '#ffffff18');
      renderer.drawRect(mx + 24, my + 8, mistW * 0.55, 1, '#6a608030');
    }
    ctx.globalAlpha = 0.44;
    for (let i = 0; i < 9; i++) {
      const sx = 62 + i * 44;
      const sy = h - 86 - (i % 3) * 11;
      const flicker = Math.sin(t * 7 + i) * 2;
      renderer.drawRect(sx - 1, sy + 8, 2, 18, '#4a3424');
      renderer.drawRect(sx - 3, sy + 5, 6, 4, '#2a1a14');
      renderer.drawRect(sx - 1, sy + flicker, 2, 8, COLOR.goldHi);
      renderer.drawRect(sx, sy + 5 + flicker, 1, 4, '#e85a4a');
    }
    ctx.restore();
  }

  _renderDepthMural(renderer) {
    const ctx = renderer.ctx;
    const w = CANVAS_WIDTH;
    const h = CANVAS_HEIGHT;
    const baseY = IS_LANDSCAPE ? h - 138 : h - 316;
    const cx = w / 2;

    ctx.save();
    ctx.globalAlpha = IS_LANDSCAPE ? 0.22 : 0.34;

    // Distant ritual door.
    const doorW = IS_LANDSCAPE ? 120 : 188;
    const doorH = IS_LANDSCAPE ? 84 : 178;
    const doorX = cx - doorW / 2;
    const doorY = baseY + (IS_LANDSCAPE ? 18 : 28);
    const doorGrad = ctx.createLinearGradient(0, doorY, 0, doorY + doorH);
    doorGrad.addColorStop(0, '#2a2030');
    doorGrad.addColorStop(0.55, '#100b18');
    doorGrad.addColorStop(1, '#050408');
    ctx.fillStyle = doorGrad;
    ctx.fillRect(doorX, doorY + 22, doorW, doorH - 22);
    ctx.beginPath();
    ctx.arc(cx, doorY + 24, doorW / 2, Math.PI, 0);
    ctx.lineTo(doorX + doorW, doorY + 36);
    ctx.lineTo(doorX, doorY + 36);
    ctx.closePath();
    ctx.fill();
    renderer.drawStrokedRect(doorX, doorY + 26, doorW, doorH - 26, '#4a3a50', 1);

    // Glowing seal.
    ctx.globalAlpha = IS_LANDSCAPE ? 0.28 : 0.42;
    ctx.strokeStyle = COLOR.goldDim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, doorY + doorH * 0.48, 28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, doorY + doorH * 0.48 - 22);
    ctx.lineTo(cx + 22, doorY + doorH * 0.48);
    ctx.lineTo(cx, doorY + doorH * 0.48 + 22);
    ctx.lineTo(cx - 22, doorY + doorH * 0.48);
    ctx.closePath();
    ctx.stroke();

    // Descending steps toward the player.
    ctx.globalAlpha = IS_LANDSCAPE ? 0.18 : 0.3;
    for (let i = 0; i < 7; i++) {
      const stepW = 52 + i * 34;
      const stepY = doorY + doorH - 12 + i * 18;
      renderer.drawRect(cx - stepW / 2, stepY, stepW, 4, i % 2 ? '#1a1220' : '#2a2030');
      renderer.drawRect(cx - stepW / 2, stepY + 4, stepW, 1, '#5a4830');
    }
    ctx.restore();
  }

  static _seedParticles() {
    const arr = [];
    const tints = [BRASS_HI, BRASS, '#ff8844'];
    for (let i = 0; i < 18; i++) {
      const duration = 5 + Math.random() * 4;
      arr.push({
        x: Math.random() * CANVAS_WIDTH,
        y: Math.random() * CANVAS_HEIGHT,
        vy: 22 + Math.random() * 26,
        size: 1 + Math.floor(Math.random() * 2),
        peak: 0.5 + Math.random() * 0.4,
        alpha: 0,
        color: tints[i % tints.length],
        life: Math.random() * duration,
        duration,
        phase: Math.random() * Math.PI * 2
      });
    }
    return arr;
  }
}

function rarityColor(r) {
  switch (r) {
    case 'uncommon': return COLOR.itemUncommon;
    case 'rare':     return COLOR.itemRare;
    case 'epic':     return COLOR.itemEpic;
    default:         return COLOR.itemCommon;
  }
}
