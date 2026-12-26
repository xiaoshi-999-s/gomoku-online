/**
 * High-DPI HTML5 Canvas Gomoku Board Renderer.
 * Procedural warm kaya wood grain, 3D shaded stones, hover preview,
 * coordinate labels, move numbers, and animated win-line highlight.
 */
(function (global) {
  'use strict';

  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;

  class BoardRenderer {
    constructor(canvas, engine, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.engine = engine;
      this.onCellClick = options.onCellClick || (() => {});
      this.canInteract = options.canInteract || (() => true);
      this.getHoverColor = options.getHoverColor || (() => this.engine.turn);

      this.showCoords = localStorage.getItem('gomoku_coords') !== 'off';
      this.showNumbers = localStorage.getItem('gomoku_numbers') === 'on';

      this.hoverCell = null;
      this.confirmCell = null; // Optional touch tap-preview on small screens
      this.woodCanvas = null;
      this.cssSize = 560;
      this.dpr = 1;
      this.pad = 32;
      this.cellSize = 35;

      this.animFrame = null;
      this.pulsePhase = 0;
      this.dropAnim = null; // { row, col, startTime }

      this._bindEvents();
      this.resize();
    }

    _bindEvents() {
      this.canvas.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch') return;
        const cell = this._eventToCell(e);
        if (!cell || !this.canInteract() || !this.engine.isEmpty(cell.row, cell.col)) {
          if (this.hoverCell) {
            this.hoverCell = null;
            this.canvas.style.cursor = 'default';
            this.render();
          }
          return;
        }
        this.canvas.style.cursor = 'pointer';
        if (!this.hoverCell || this.hoverCell.row !== cell.row || this.hoverCell.col !== cell.col) {
          this.hoverCell = cell;
          this.render();
        }
      });

      this.canvas.addEventListener('pointerleave', () => {
        if (this.hoverCell) {
          this.hoverCell = null;
          this.render();
        }
      });

      this.canvas.addEventListener('click', (e) => {
        if (!this.canInteract()) return;
        const cell = this._eventToCell(e);
        if (!cell || !this.engine.isEmpty(cell.row, cell.col)) return;
        this.hoverCell = null;
        this.onCellClick(cell.row, cell.col);
      });

      window.addEventListener('resize', () => this.resize());
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const maxWidth = Math.min(rect.width || 560, 620);
      const size = Math.max(290, Math.floor(maxWidth));

      this.cssSize = size;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(size * this.dpr);
      this.canvas.height = Math.round(size * this.dpr);
      this.canvas.style.width = `${size}px`;
      this.canvas.style.height = `${size}px`;

      this.pad = Math.round(size * (this.showCoords ? 0.068 : 0.052));
      this.cellSize = (size - this.pad * 2) / (this.engine.size - 1);

      this._buildWoodTexture();
      this.render();
    }

    setShowCoords(val) {
      this.showCoords = !!val;
      localStorage.setItem('gomoku_coords', this.showCoords ? 'on' : 'off');
      this.resize();
    }

    setShowNumbers(val) {
      this.showNumbers = !!val;
      localStorage.setItem('gomoku_numbers', this.showNumbers ? 'on' : 'off');
      this.render();
    }

    triggerStoneDrop(row, col) {
      this.dropAnim = { row, col, startTime: performance.now() };
      this._ensureLoop();
    }

    _ensureLoop() {
      if (this.animFrame) return;
      const tick = (now) => {
        let keepRunning = false;
        if (this.dropAnim) {
          if (now - this.dropAnim.startTime < 190) {
            keepRunning = true;
          } else {
            this.dropAnim = null;
          }
        }
        if (this.engine.winLine && this.engine.winLine.length > 0) {
          this.pulsePhase = (now / 650) % (Math.PI * 2);
          keepRunning = true;
        }
        this.render();
        if (keepRunning) {
          this.animFrame = requestAnimationFrame(tick);
        } else {
          this.animFrame = null;
        }
      };
      this.animFrame = requestAnimationFrame(tick);
    }

    startWinAnimation() {
      this._ensureLoop();
    }

    _eventToCell(e) {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const col = Math.round((x - this.pad) / this.cellSize);
      const row = Math.round((y - this.pad) / this.cellSize);
      if (row < 0 || row >= this.engine.size || col < 0 || col >= this.engine.size) {
        return null;
      }
      // Require pointer reasonably close to intersection
      const ix = this.pad + col * this.cellSize;
      const iy = this.pad + row * this.cellSize;
      const dist = Math.hypot(x - ix, y - iy);
      if (dist > this.cellSize * 0.48) return null;
      return { row, col };
    }

    _buildWoodTexture() {
      const w = this.canvas.width;
      const h = this.canvas.height;
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const ctx = off.getContext('2d');

      // Base warm Kaya / Shin-Kaya gradient
      const grad = ctx.createRadialGradient(w * 0.35, h * 0.3, w * 0.05, w * 0.5, h * 0.5, w * 0.8);
      grad.addColorStop(0, '#E8C485');
      grad.addColorStop(0.55, '#DCAD66');
      grad.addColorStop(1, '#C69148');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle procedural organic wood grain streaks
      ctx.save();
      for (let i = 0; i < 95; i++) {
        const y = (i / 95) * h + Math.sin(i * 1.7) * 6;
        ctx.beginPath();
        ctx.moveTo(0, y);
        const amp = 2 + (i % 4) * 1.4;
        const freq = 0.004 + (i % 5) * 0.0012;
        for (let x = 0; x <= w; x += 24) {
          ctx.lineTo(x, y + Math.sin(x * freq + i) * amp);
        }
        ctx.strokeStyle = i % 2 === 0
          ? 'rgba(130, 82, 28, 0.055)'
          : 'rgba(255, 236, 198, 0.05)';
        ctx.lineWidth = (1 + (i % 3) * 0.7) * this.dpr;
        ctx.stroke();
      }
      ctx.restore();

      // Subtle inner bevel shadow
      ctx.strokeStyle = 'rgba(92, 54, 16, 0.25)';
      ctx.lineWidth = 4 * this.dpr;
      ctx.strokeRect(2 * this.dpr, 2 * this.dpr, w - 4 * this.dpr, h - 4 * this.dpr);

      this.woodCanvas = off;
    }

    render() {
      const ctx = this.ctx;
      const size = this.engine.size;
      const dpr = this.dpr;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (this.woodCanvas) {
        ctx.drawImage(this.woodCanvas, 0, 0);
      }
      ctx.scale(dpr, dpr);

      const pad = this.pad;
      const cell = this.cellSize;
      const gridSpan = cell * (size - 1);

      // Draw grid lines
      ctx.strokeStyle = 'rgba(54, 34, 14, 0.72)';
      ctx.lineWidth = 1;
      for (let i = 0; i < size; i++) {
        const p = Math.round(pad + i * cell) + 0.5;
        // Horizontal
        ctx.beginPath();
        ctx.moveTo(pad, p);
        ctx.lineTo(pad + gridSpan, p);
        ctx.stroke();
        // Vertical
        ctx.beginPath();
        ctx.moveTo(p, pad);
        ctx.lineTo(p, pad + gridSpan);
        ctx.stroke();
      }

      // Crisp slightly thicker outer frame around the grid
      ctx.strokeStyle = 'rgba(46, 28, 10, 0.88)';
      ctx.lineWidth = 1.8;
      ctx.strokeRect(pad - 0.5, pad - 0.5, gridSpan + 1, gridSpan + 1);

      // Five traditional star points (天元 & 四星位)
      const stars = [
        [3, 3], [3, 11], [7, 7], [11, 3], [11, 11]
      ];
      ctx.fillStyle = '#3A230D';
      const starRadius = Math.max(2.6, cell * 0.105);
      for (const [r, c] of stars) {
        ctx.beginPath();
        ctx.arc(pad + c * cell, pad + r * cell, starRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      // Optional coordinate labels (A-O, 15-1)
      if (this.showCoords) {
        const fontSize = Math.max(9, Math.min(12, Math.round(cell * 0.31)));
        ctx.fillStyle = 'rgba(66, 40, 16, 0.68)';
        ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const offset = Math.max(12, pad * 0.48);
        for (let i = 0; i < size; i++) {
          const letter = String.fromCharCode(65 + i);
          const x = pad + i * cell;
          ctx.fillText(letter, x, pad + gridSpan + offset);

          const num = String(size - i);
          const y = pad + i * cell;
          ctx.fillText(num, pad - offset, y);
        }
      }

      // Hover preview stone
      if (this.hoverCell && this.canInteract() && this.engine.isEmpty(this.hoverCell.row, this.hoverCell.col)) {
        const hx = pad + this.hoverCell.col * cell;
        const hy = pad + this.hoverCell.row * cell;
        const hColor = this.getHoverColor();
        ctx.save();
        ctx.globalAlpha = 0.42;
        this._drawStone(ctx, hx, hy, cell * 0.44, hColor, false);
        ctx.restore();
      }

      // Draw placed stones
      const lastMove = this.engine.getLastMove();
      const moveNumMap = this.showNumbers ? new Map() : null;
      if (moveNumMap) {
        for (const m of this.engine.history) {
          moveNumMap.set(m.row * size + m.col, m.moveNum);
        }
      }

      const now = performance.now();
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const color = this.engine.board[r][c];
          if (color === EMPTY) continue;

          const x = pad + c * cell;
          const y = pad + r * cell;
          let radius = cell * 0.455;

          // Subtle elastic scale-in animation on newly dropped stone
          if (this.dropAnim && this.dropAnim.row === r && this.dropAnim.col === c) {
            const t = Math.min(1, (now - this.dropAnim.startTime) / 170);
            const ease = 1 - Math.pow(1 - t, 3);
            radius *= 0.78 + 0.22 * ease;
          }

          this._drawStone(ctx, x, y, radius, color, true);

          if (this.showNumbers) {
            const num = moveNumMap.get(r * size + c);
            const isLast = lastMove && lastMove.row === r && lastMove.col === c;
            ctx.fillStyle = isLast ? '#F05A3F' : (color === BLACK ? 'rgba(255,255,255,0.88)' : 'rgba(30,24,18,0.85)');
            ctx.font = `700 ${Math.max(9, Math.round(cell * 0.34))}px -apple-system, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(num), x, y + 0.5);
          } else if (lastMove && lastMove.row === r && lastMove.col === c) {
            // Crisp vermilion indicator dot on the latest move
            ctx.beginPath();
            ctx.arc(x, y, Math.max(3.2, radius * 0.24), 0, Math.PI * 2);
            ctx.fillStyle = '#D94832';
            ctx.fill();
            ctx.lineWidth = 1.4;
            ctx.strokeStyle = color === BLACK ? 'rgba(255,245,235,0.85)' : 'rgba(255,255,255,0.95)';
            ctx.stroke();
          }
        }
      }

      // Animated highlight on winning 5-in-a-row line
      if (this.engine.winLine && this.engine.winLine.length >= 5) {
        const first = this.engine.winLine[0];
        const last = this.engine.winLine[this.engine.winLine.length - 1];
        const x1 = pad + first.col * cell;
        const y1 = pad + first.row * cell;
        const x2 = pad + last.col * cell;
        const y2 = pad + last.row * cell;
        const pulse = 0.55 + 0.45 * Math.sin(this.pulsePhase * 2);

        // Glowing vermilion connector line
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = `rgba(217, 72, 50, ${0.48 + pulse * 0.32})`;
        ctx.lineWidth = Math.max(4, cell * 0.16);
        ctx.lineCap = 'round';
        ctx.stroke();

        // Halos around winning stones
        for (const p of this.engine.winLine) {
          const px = pad + p.col * cell;
          const py = pad + p.row * cell;
          ctx.beginPath();
          ctx.arc(px, py, cell * 0.48, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(225, 72, 46, ${0.5 + pulse * 0.45})`;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.restore();
    }

    _drawStone(ctx, x, y, r, color, withShadow) {
      ctx.save();
      if (withShadow) {
        ctx.shadowColor = 'rgba(34, 18, 4, 0.42)';
        ctx.shadowBlur = Math.max(4, r * 0.42);
        ctx.shadowOffsetX = r * 0.14;
        ctx.shadowOffsetY = r * 0.2;
      }

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);

      if (color === BLACK) {
        const grad = ctx.createRadialGradient(x - r * 0.32, y - r * 0.34, r * 0.08, x, y, r);
        grad.addColorStop(0, '#5A5856');
        grad.addColorStop(0.28, '#282624');
        grad.addColorStop(0.78, '#141312');
        grad.addColorStop(1, '#080807');
        ctx.fillStyle = grad;
      } else {
        const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.32, r * 0.08, x, y, r);
        grad.addColorStop(0, '#FFFFFF');
        grad.addColorStop(0.55, '#F5F1E8');
        grad.addColorStop(0.88, '#DDD5C7');
        grad.addColorStop(1, '#BFB5A4');
        ctx.fillStyle = grad;
      }

      ctx.fill();
      ctx.restore();

      // Delicate rim edge for crispness on bright wood
      if (color === WHITE) {
        ctx.beginPath();
        ctx.arc(x, y, r - 0.3, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(120, 102, 76, 0.28)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }
  }

  global.BoardRenderer = BoardRenderer;
})(window);
