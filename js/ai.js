/**
 * Gomoku AI Engine with 3 difficulty levels (easy / medium / hard).
 * Uses gapped pattern recognition (broken threes & fours), tactical threat prioritization,
 * and Alpha-Beta minimax search on pruned local candidate moves.
 */
(function (global) {
  'use strict';

  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const DIRS = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1]
  ];

  const SCORES = {
    FIVE: 1000000,
    LIVE_FOUR: 120000,
    RUSH_FOUR: 18000,
    LIVE_THREE: 14000,
    SLEEP_THREE: 1800,
    LIVE_TWO: 1400,
    SLEEP_TWO: 180,
    LIVE_ONE: 40
  };

  class GomokuAI {
    constructor(difficulty = 'medium') {
      this.difficulty = difficulty;
    }

    setDifficulty(diff) {
      this.difficulty = diff;
    }

    chooseMove(engine, aiColor) {
      const size = engine.size;
      const board = engine.board;
      const humanColor = aiColor === BLACK ? WHITE : BLACK;

      // First move: center (天元)
      if (engine.history.length === 0) {
        const mid = Math.floor(size / 2);
        return { row: mid, col: mid };
      }

      // Second move: classic diagonal or adjacent response near first stone
      if (engine.history.length === 1) {
        const first = engine.history[0];
        const offsets = [
          [-1, -1], [-1, 1], [1, -1], [1, 1],
          [0, 1], [1, 0], [0, -1], [-1, 0]
        ];
        const valid = offsets
          .map(([dr, dc]) => ({ row: first.row + dr, col: first.col + dc }))
          .filter((p) => p.row >= 2 && p.row < size - 2 && p.col >= 2 && p.col < size - 2 && board[p.row][p.col] === EMPTY);
        if (valid.length > 0) {
          const pick = valid[Math.floor(Math.random() * Math.min(4, valid.length))];
          return pick;
        }
      }

      const candidates = this._getCandidates(board, size, aiColor, humanColor);
      if (candidates.length === 0) return null;

      // 1. Immediate winning move (5-in-a-row)
      for (const c of candidates) {
        if (this._makesFive(board, size, c.row, c.col, aiColor)) {
          return { row: c.row, col: c.col };
        }
      }

      // 2. Must block opponent's immediate 5-in-a-row
      for (const c of candidates) {
        if (this._makesFive(board, size, c.row, c.col, humanColor)) {
          return { row: c.row, col: c.col };
        }
      }

      // 3. Immediate Live Four for AI (unstoppable win)
      if (this.difficulty !== 'easy') {
        for (const c of candidates) {
          if (c.aiScore >= SCORES.LIVE_FOUR) {
            return { row: c.row, col: c.col };
          }
        }
      }

      // Easy mode: fast single-ply heuristic with slight human-like imperfection
      if (this.difficulty === 'easy') {
        // Still defend live four / double threat so it feels reasonable
        if (candidates[0].humanScore >= SCORES.LIVE_FOUR) {
          return { row: candidates[0].row, col: candidates[0].col };
        }
        const poolSize = Math.min(4, candidates.length);
        const top = candidates.slice(0, poolSize);
        const weights = [0.55, 0.25, 0.13, 0.07];
        let r = Math.random();
        for (let i = 0; i < top.length; i++) {
          r -= weights[i] || 0.05;
          if (r <= 0) return { row: top[i].row, col: top[i].col };
        }
        return { row: top[0].row, col: top[0].col };
      }

      // Medium (depth 2) & Hard (depth 4) Alpha-Beta search
      const maxDepth = this.difficulty === 'hard' ? 4 : 2;
      const branchLimit = this.difficulty === 'hard' ? 12 : 10;
      const topCandidates = candidates.slice(0, branchLimit);

      let bestMove = topCandidates[0];
      let bestScore = -Infinity;
      let alpha = -Infinity;
      const beta = Infinity;

      for (const move of topCandidates) {
        board[move.row][move.col] = aiColor;
        const score = this._alphaBeta(
          board,
          size,
          maxDepth - 1,
          alpha,
          beta,
          false,
          aiColor,
          humanColor
        );
        board[move.row][move.col] = EMPTY;

        // Slight tie-break favoring center and stronger local heuristic
        const adjusted = score + move.totalScore * 0.0001;
        if (adjusted > bestScore) {
          bestScore = adjusted;
          bestMove = move;
        }
        if (score > alpha) alpha = score;
      }

      return { row: bestMove.row, col: bestMove.col };
    }

    _alphaBeta(board, size, depth, alpha, beta, isMaximizing, aiColor, humanColor) {
      if (depth === 0) {
        return this._evaluateBoard(board, size, aiColor, humanColor);
      }

      const current = isMaximizing ? aiColor : humanColor;
      const opponent = isMaximizing ? humanColor : aiColor;
      const candidates = this._getCandidates(board, size, current, opponent);

      if (candidates.length === 0) {
        return this._evaluateBoard(board, size, aiColor, humanColor);
      }

      // Instant win check at node
      for (let i = 0; i < Math.min(6, candidates.length); i++) {
        const c = candidates[i];
        if (this._makesFive(board, size, c.row, c.col, current)) {
          return isMaximizing ? SCORES.FIVE + depth * 1000 : -(SCORES.FIVE + depth * 1000);
        }
      }

      const limit = Math.min(candidates.length, depth >= 3 ? 10 : 8);

      if (isMaximizing) {
        let value = -Infinity;
        for (let i = 0; i < limit; i++) {
          const m = candidates[i];
          board[m.row][m.col] = aiColor;
          const score = this._alphaBeta(board, size, depth - 1, alpha, beta, false, aiColor, humanColor);
          board[m.row][m.col] = EMPTY;
          if (score > value) value = score;
          if (value > alpha) alpha = value;
          if (alpha >= beta) break;
        }
        return value;
      } else {
        let value = Infinity;
        for (let i = 0; i < limit; i++) {
          const m = candidates[i];
          board[m.row][m.col] = humanColor;
          const score = this._alphaBeta(board, size, depth - 1, alpha, beta, true, aiColor, humanColor);
          board[m.row][m.col] = EMPTY;
          if (score < value) value = score;
          if (value < beta) beta = value;
          if (alpha >= beta) break;
        }
        return value;
      }
    }

    _makesFive(board, size, r, c, color) {
      for (const [dr, dc] of DIRS) {
        let count = 1;
        for (const sign of [-1, 1]) {
          let nr = r + dr * sign;
          let nc = c + dc * sign;
          while (nr >= 0 && nr < size && nc >= 0 && nc < size && board[nr][nc] === color) {
            count++;
            nr += dr * sign;
            nc += dc * sign;
          }
        }
        if (count >= 5) return true;
      }
      return false;
    }

    _getCandidates(board, size, attackColor, defendColor) {
      const visited = new Uint8Array(size * size);
      const list = [];
      const mid = (size - 1) / 2;

      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (board[r][c] === EMPTY) continue;
          for (let dr = -2; dr <= 2; dr++) {
            const nr = r + dr;
            if (nr < 0 || nr >= size) continue;
            for (let dc = -2; dc <= 2; dc++) {
              const nc = c + dc;
              if (nc < 0 || nc >= size) continue;
              const idx = nr * size + nc;
              if (visited[idx] || board[nr][nc] !== EMPTY) continue;
              visited[idx] = 1;

              const aiScore = this._scorePoint(board, size, nr, nc, attackColor);
              const humanScore = this._scorePoint(board, size, nr, nc, defendColor);
              const centerBonus = (14 - (Math.abs(nr - mid) + Math.abs(nc - mid))) * 4;
              // Slightly favor attack when equal, strongly respect opponent threats
              const totalScore = Math.max(aiScore * 1.08, humanScore) + Math.min(aiScore, humanScore) * 0.35 + centerBonus;
              list.push({ row: nr, col: nc, aiScore, humanScore, totalScore });
            }
          }
        }
      }

      list.sort((a, b) => b.totalScore - a.totalScore);
      return list;
    }

    _scorePoint(board, size, r, c, color) {
      let total = 0;
      let rushFours = 0;
      let liveThrees = 0;

      for (const [dr, dc] of DIRS) {
        const res = this._analyzeLineAt(board, size, r, c, dr, dc, color);
        total += res.score;
        if (res.kind === 'RUSH_FOUR') rushFours++;
        else if (res.kind === 'LIVE_THREE') liveThrees++;
      }

      // Compound lethal forks
      if (rushFours >= 2) total += 75000;
      else if (rushFours >= 1 && liveThrees >= 1) total += 65000;
      else if (liveThrees >= 2) total += 52000;

      return total;
    }

    /**
     * Extracts a 9-cell window centered at (r,c) assuming (r,c) is played by `color`,
     * and matches both solid and gapped (broken) Gomoku threat shapes.
     */
    _analyzeLineAt(board, size, r, c, dr, dc, color) {
      // Build a 9-char pattern string: '1' = own, '0' = empty, '2' = blocked/wall
      let s = '';
      for (let step = -4; step <= 4; step++) {
        if (step === 0) {
          s += '1';
          continue;
        }
        const nr = r + dr * step;
        const nc = c + dc * step;
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) {
          s += '2';
        } else {
          const cell = board[nr][nc];
          s += cell === color ? '1' : cell === EMPTY ? '0' : '2';
        }
      }

      if (s.includes('11111')) return { score: SCORES.FIVE, kind: 'FIVE' };
      if (s.includes('011110')) return { score: SCORES.LIVE_FOUR, kind: 'LIVE_FOUR' };

      // Rush Four (solid blocked 4 or gapped 4: 11101, 11011, 10111)
      if (
        s.includes('01111') || s.includes('11110') ||
        s.includes('11101') || s.includes('10111') || s.includes('11011')
      ) {
        return { score: SCORES.RUSH_FOUR, kind: 'RUSH_FOUR' };
      }

      // Live Three (open 3 or gapped open 3: 011010, 010110)
      if (
        s.includes('001110') || s.includes('011100') ||
        s.includes('011010') || s.includes('010110')
      ) {
        return { score: SCORES.LIVE_THREE, kind: 'LIVE_THREE' };
      }

      // Sleep Three
      if (
        s.includes('00111') || s.includes('11100') ||
        s.includes('01110') || s.includes('01101') || s.includes('10110') ||
        s.includes('11001') || s.includes('10011') || s.includes('10101')
      ) {
        return { score: SCORES.SLEEP_THREE, kind: 'SLEEP_THREE' };
      }

      // Live Two (open 2 or gapped open 2)
      if (
        s.includes('001100') || s.includes('00110') || s.includes('01100') ||
        s.includes('01010') || s.includes('010010')
      ) {
        return { score: SCORES.LIVE_TWO, kind: 'LIVE_TWO' };
      }

      if (s.includes('0011') || s.includes('1100') || s.includes('0101') || s.includes('1010')) {
        return { score: SCORES.SLEEP_TWO, kind: 'SLEEP_TWO' };
      }

      if (s.includes('010')) return { score: SCORES.LIVE_ONE, kind: 'LIVE_ONE' };
      return { score: 0, kind: 'NONE' };
    }

    /**
     * Full board static evaluation across all rows, columns, and diagonals.
     */
    _evaluateBoard(board, size, aiColor, humanColor) {
      let aiTotal = 0;
      let humanTotal = 0;

      const evalLine = (line) => {
        if (line.length < 5) return;
        aiTotal += this._scoreFullLine(line, aiColor);
        humanTotal += this._scoreFullLine(line, humanColor);
      };

      // Rows
      for (let r = 0; r < size; r++) {
        evalLine(board[r]);
      }
      // Columns
      const colBuf = new Uint8Array(size);
      for (let c = 0; c < size; c++) {
        for (let r = 0; r < size; r++) colBuf[r] = board[r][c];
        evalLine(colBuf);
      }
      // Diagonals \
      for (let start = -(size - 5); start <= size - 5; start++) {
        const line = [];
        for (let r = 0; r < size; r++) {
          const c = r - start;
          if (c >= 0 && c < size) line.push(board[r][c]);
        }
        evalLine(line);
      }
      // Anti-diagonals /
      for (let sum = 4; sum <= 2 * size - 6; sum++) {
        const line = [];
        for (let r = 0; r < size; r++) {
          const c = sum - r;
          if (c >= 0 && c < size) line.push(board[r][c]);
        }
        evalLine(line);
      }

      // Slightly weight opponent threats higher when it's not guaranteed our turn
      return aiTotal - humanTotal * 1.12;
    }

    _scoreFullLine(line, color) {
      const n = line.length;
      let score = 0;
      let i = 0;
      while (i < n) {
        if (line[i] !== color) {
          i++;
          continue;
        }
        let j = i;
        while (j < n && line[j] === color) j++;
        const count = j - i;
        const leftOpen = i > 0 && line[i - 1] === EMPTY;
        const rightOpen = j < n && line[j] === EMPTY;

        // Check 1-gap continuation to the right (e.g., XX_X or X_XX)
        let gapRight = 0;
        if (rightOpen && j + 1 < n && line[j + 1] === color) {
          let k = j + 1;
          while (k < n && line[k] === color) k++;
          gapRight = k - (j + 1);
          const farRightOpen = k < n && line[k] === EMPTY;
          const combined = count + gapRight;
          if (combined >= 4) {
            score += SCORES.RUSH_FOUR;
          } else if (combined === 3 && leftOpen && farRightOpen) {
            score += SCORES.LIVE_THREE * 0.9;
          } else if (combined === 3 && (leftOpen || farRightOpen)) {
            score += SCORES.SLEEP_THREE * 0.85;
          }
        }

        if (count >= 5) score += SCORES.FIVE;
        else if (count === 4) {
          if (leftOpen && rightOpen) score += SCORES.LIVE_FOUR;
          else if (leftOpen || rightOpen) score += SCORES.RUSH_FOUR;
        } else if (count === 3) {
          if (leftOpen && rightOpen) score += SCORES.LIVE_THREE;
          else if (leftOpen || rightOpen) score += SCORES.SLEEP_THREE;
        } else if (count === 2) {
          if (leftOpen && rightOpen) score += SCORES.LIVE_TWO;
          else if (leftOpen || rightOpen) score += SCORES.SLEEP_TWO;
        } else if (count === 1 && leftOpen && rightOpen) {
          score += SCORES.LIVE_ONE;
        }

        i = j;
      }
      return score;
    }
  }

  global.GomokuAI = GomokuAI;
})(window);
