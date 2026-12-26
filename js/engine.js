/**
 * Core 15x15 Gomoku game rules, history management, and win detection.
 */
(function (global) {
  'use strict';

  const BOARD_SIZE = 15;
  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const DIRS = [
    [0, 1],  // horizontal
    [1, 0],  // vertical
    [1, 1],  // diagonal \
    [1, -1]  // anti-diagonal /
  ];

  class GomokuEngine {
    constructor(size = BOARD_SIZE) {
      this.size = size;
      this.reset();
    }

    reset() {
      this.board = Array.from({ length: this.size }, () => new Uint8Array(this.size));
      this.history = [];
      this.turn = BLACK;
      this.winner = EMPTY; // 0 = none, 1 = black, 2 = white, 3 = draw
      this.winLine = [];
      this.winReason = '';
    }

    isValid(r, c) {
      return r >= 0 && r < this.size && c >= 0 && c < this.size;
    }

    isEmpty(r, c) {
      return this.isValid(r, c) && this.board[r][c] === EMPTY;
    }

    isGameOver() {
      return this.winner !== EMPTY;
    }

    getLastMove() {
      return this.history.length > 0 ? this.history[this.history.length - 1] : null;
    }

    placeStone(r, c, forcedColor = null) {
      if (this.isGameOver()) return null;
      if (!this.isEmpty(r, c)) return null;

      const color = forcedColor || this.turn;
      if (color !== this.turn) return null;

      this.board[r][c] = color;
      const move = {
        row: r,
        col: c,
        color,
        moveNum: this.history.length + 1
      };
      this.history.push(move);

      const line = this.checkWinAt(r, c, color);
      if (line) {
        this.winner = color;
        this.winLine = line;
        this.winReason = 'five';
      } else if (this.history.length >= this.size * this.size) {
        this.winner = 3; // Draw
        this.winReason = 'draw';
      } else {
        this.turn = color === BLACK ? WHITE : BLACK;
      }

      return move;
    }

    checkWinAt(r, c, color) {
      for (const [dr, dc] of DIRS) {
        const cells = [{ row: r, col: c }];
        for (const sign of [-1, 1]) {
          let nr = r + dr * sign;
          let nc = c + dc * sign;
          while (this.isValid(nr, nc) && this.board[nr][nc] === color) {
            if (sign === -1) cells.unshift({ row: nr, col: nc });
            else cells.push({ row: nr, col: nc });
            nr += dr * sign;
            nc += dc * sign;
          }
        }
        if (cells.length >= 5) {
          return cells;
        }
      }
      return null;
    }

    undo(steps = 1) {
      if (this.history.length === 0) return [];
      const count = Math.min(steps, this.history.length);
      const removed = [];
      for (let i = 0; i < count; i++) {
        const last = this.history.pop();
        this.board[last.row][last.col] = EMPTY;
        removed.push(last);
      }
      this.winner = EMPTY;
      this.winLine = [];
      this.winReason = '';
      this.turn = this.history.length % 2 === 0 ? BLACK : WHITE;
      return removed;
    }

    surrender(loserColor) {
      if (this.isGameOver()) return;
      this.winner = loserColor === BLACK ? WHITE : BLACK;
      this.winLine = [];
      this.winReason = 'surrender';
    }

    loadMoves(moves) {
      this.reset();
      for (const m of moves) {
        this.placeStone(m.row, m.col, m.color);
      }
    }

    exportMoves() {
      return this.history.map((m) => ({ row: m.row, col: m.col, color: m.color }));
    }

    static formatCoord(row, col, size = BOARD_SIZE) {
      const letter = String.fromCharCode(65 + col);
      const num = size - row;
      return `${letter}${num}`;
    }
  }

  GomokuEngine.BOARD_SIZE = BOARD_SIZE;
  GomokuEngine.EMPTY = EMPTY;
  GomokuEngine.BLACK = BLACK;
  GomokuEngine.WHITE = WHITE;

  global.GomokuEngine = GomokuEngine;
})(window);
