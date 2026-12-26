/**
 * Main Application Controller for 云弈 · 五子棋
 * Connects Game Engine, AI, Canvas Renderer, Sound, QR Generator, and MQTT Multiplayer.
 */
(function () {
  'use strict';

  const BLACK = GomokuEngine.BLACK;
  const WHITE = GomokuEngine.WHITE;

  const DIFF_LABELS = { easy: '入门', medium: '进阶', hard: '大师' };

  // Core instances
  const engine = new GomokuEngine(15);
  const ai = new GomokuAI('medium');
  const sound = new SoundEngine();

  // App state
  const state = {
    view: 'ai',          // 'ai' | 'lobby' | 'face' | 'local'
    playMode: 'ai',      // 'ai' | 'local' | 'online'
    onlineOriginTab: 'lobby',
    humanColor: BLACK,   // Used in AI mode
    aiThinking: false,
    aiTimer: null,
    scores: {
      ai: { black: 0, white: 0 },
      local: { black: 0, white: 0 },
      online: { black: 0, white: 0 }
    },
    pendingRequest: null, // { type: 'undo' | 'rematch' }
    facePin: '',
    faceColor: BLACK,
    createColor: BLACK,
    previewCode: '',
    pendingUrlRoom: null,
    chatMessages: []
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  // Toast helper (capped at 2 stacked items so UI stays crisp)
  function showToast(msg, variant = '') {
    const stack = $('toastStack');
    while (stack.children.length >= 2) {
      stack.firstElementChild.remove();
    }
    const el = document.createElement('div');
    el.className = `toast ${variant}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  // Board Renderer
  const board = new BoardRenderer($('gomokuCanvas'), engine, {
    canInteract: () => canHumanPlaceStone(),
    getHoverColor: () => {
      if (state.playMode === 'online' && mp.currentRoom) return mp.currentRoom.myColor;
      if (state.playMode === 'ai') return state.humanColor;
      return engine.turn;
    },
    onCellClick: (row, col) => handleHumanMove(row, col)
  });

  // Multiplayer Manager
  const mp = new MultiplayerManager({
    getMoves: () => engine.exportMoves(),

    onConnectionStatus: ({ status, brokerLabel }) => {
      const dot = $('connDot');
      const text = $('connText');
      const nodeTag = $('lobbyNodeTag');
      dot.className = `status-dot ${status}`;
      if (status === 'connected') {
        text.textContent = '联机就绪';
        nodeTag.textContent = `已连 ${brokerLabel}`;
        if (state.pendingUrlRoom) {
          const targetCode = state.pendingUrlRoom;
          state.pendingUrlRoom = null;
          showToast(`正在通过邀请链接加入房间 ${targetCode}...`);
          mp.joinRoom(targetCode, { autoCreateIfEmpty: false });
        }
      } else if (status === 'connecting') {
        text.textContent = '连接中';
        nodeTag.textContent = '正在连接节点...';
      } else if (status === 'reconnecting') {
        text.textContent = '重连中';
        nodeTag.textContent = '尝试切换备用节点...';
      } else {
        text.textContent = '离线';
        nodeTag.textContent = '未连接';
      }
    },

    onLobbyUpdate: (rooms) => {
      renderLobby(rooms);
    },

    onJoining: (code) => {
      showToast(`正在寻找房间 ${code}...`);
    },

    onFaceToFaceWaiting: (code) => {
      showToast(`已创建面对面房间 ${code}，等待好友输入相同数字加入`, 'success');
    },

    onJoinFailed: (code, reason) => {
      showToast(reason || `无法加入房间 ${code}`, 'error');
    },

    onError: (msg) => {
      showToast(msg, 'error');
    },

    onRoomChanged: (room) => {
      if (room) {
        enterOnlineStage(room, true);
      } else if (state.playMode === 'online') {
        state.pendingRequest = null;
        hideRequestBanner();
        switchView('lobby');
      }
    },

    onMatchStart: (room, existingMoves) => {
      sound.playNotify();
      closeModal('qrModal');
      state.pendingRequest = null;
      hideRequestBanner();
      if (existingMoves && existingMoves.length > 0) {
        engine.loadMoves(existingMoves);
      } else {
        engine.reset();
      }
      state.chatMessages = [];
      enterOnlineStage(room, false);
      const opponent = room.role === 'host' ? room.guestName : room.hostName;
      addChatMessage('系统', `${opponent || '对手'} 已加入对局，棋局开始！`, true);
      showToast(`已匹配对手 ${opponent || '在线棋友'}，开始对局！`, 'success');
      board.render();
      updateAllUI();
    },

    onSync: (evt) => {
      if (evt.moves && evt.moves.length >= engine.history.length) {
        engine.loadMoves(evt.moves);
        board.render();
        updateAllUI();
      }
    },

    onRoomEvent: (evt, room) => {
      handleRemoteEvent(evt, room);
    }
  });

  /* =========================================================================
     Game Logic & Move Handling
     ========================================================================= */

  function canHumanPlaceStone() {
    if (engine.isGameOver()) return false;
    if (state.playMode === 'ai') {
      return !state.aiThinking && engine.turn === state.humanColor;
    }
    if (state.playMode === 'local') {
      return true;
    }
    if (state.playMode === 'online') {
      const room = mp.currentRoom;
      if (!room || room.status !== 'playing') return false;
      return engine.turn === room.myColor;
    }
    return false;
  }

  function handleHumanMove(row, col) {
    if (!canHumanPlaceStone()) return;

    const move = engine.placeStone(row, col);
    if (!move) return;

    sound.playStone(move.color === BLACK);
    board.triggerStoneDrop(move.row, move.col);

    if (state.playMode === 'online') {
      mp.sendMove(move.row, move.col, move.color, move.moveNum);
    }

    onPostMove();

    if (state.playMode === 'ai' && !engine.isGameOver()) {
      scheduleAIMove();
    }
  }

  function scheduleAIMove() {
    if (state.playMode !== 'ai' || engine.isGameOver()) return;
    const aiColor = state.humanColor === BLACK ? WHITE : BLACK;
    if (engine.turn !== aiColor) return;

    state.aiThinking = true;
    updateAllUI();

    clearTimeout(state.aiTimer);
    // Slight natural pause so human sees their own stone settle
    const delay = ai.difficulty === 'hard' ? 280 : 210;
    state.aiTimer = setTimeout(() => {
      if (state.playMode !== 'ai' || engine.isGameOver()) {
        state.aiThinking = false;
        return;
      }
      const best = ai.chooseMove(engine, aiColor);
      state.aiThinking = false;
      if (best) {
        const move = engine.placeStone(best.row, best.col, aiColor);
        if (move) {
          sound.playStone(move.color === BLACK);
          board.triggerStoneDrop(move.row, move.col);
          onPostMove();
        }
      }
      updateAllUI();
    }, delay);
  }

  function onPostMove() {
    if (engine.isGameOver()) {
      if (engine.winner === BLACK) state.scores[state.playMode].black++;
      else if (engine.winner === WHITE) state.scores[state.playMode].white++;

      if (engine.winLine.length >= 5) {
        board.startWinAnimation();
      }
      sound.playWin();
    }
    board.render();
    updateAllUI();
  }

  function startNewLocalOrAiGame() {
    clearTimeout(state.aiTimer);
    state.aiThinking = false;
    engine.reset();
    board.render();
    updateAllUI();

    if (state.playMode === 'ai' && state.humanColor === WHITE) {
      scheduleAIMove();
    }
  }

  function handleUndo() {
    if (engine.history.length === 0) {
      showToast('棋盘还没有落子哦');
      return;
    }

    if (state.playMode === 'ai') {
      if (state.aiThinking) return;
      // Undo back to human's turn (usually 2 moves, or 1 if game just ended on human move)
      const steps = engine.turn === state.humanColor && !engine.isGameOver()
        ? Math.min(2, engine.history.length)
        : (engine.getLastMove().color === state.humanColor ? 1 : Math.min(2, engine.history.length));
      engine.undo(steps);
      board.render();
      updateAllUI();
      showToast('已悔棋');
      return;
    }

    if (state.playMode === 'local') {
      engine.undo(1);
      board.render();
      updateAllUI();
      showToast('已撤回上一手');
      return;
    }

    if (state.playMode === 'online') {
      if (!mp.currentRoom || mp.currentRoom.status !== 'playing') {
        showToast('对局尚未开始');
        return;
      }
      if (engine.isGameOver()) {
        showToast('本局已结束，请点击“再来一局”');
        return;
      }
      mp.sendUndoRequest();
      showToast('已向对方发送悔棋请求，等待同意...');
      addChatMessage('系统', '你发起了悔棋请求', true);
    }
  }

  function handleSurrender() {
    if (engine.isGameOver()) return;
    if (state.playMode === 'online') {
      if (!mp.currentRoom || mp.currentRoom.status !== 'playing') return;
      engine.surrender(mp.currentRoom.myColor);
      mp.sendSurrender();
      onPostMove();
      addChatMessage('系统', '你选择了认输', true);
      return;
    }
    const loser = state.playMode === 'ai' ? state.humanColor : engine.turn;
    engine.surrender(loser);
    onPostMove();
  }

  function handleRestart() {
    if (state.playMode === 'online') {
      if (!mp.currentRoom || mp.currentRoom.status !== 'playing') {
        showToast('等待对手加入中...');
        return;
      }
      mp.sendRematchRequest();
      showToast('已向对方发出“再来一局”邀请...');
      addChatMessage('系统', '你发出了再来一局邀请', true);
      return;
    }
    startNewLocalOrAiGame();
  }

  /* =========================================================================
     Remote Online Events
     ========================================================================= */

  function handleRemoteEvent(evt, room) {
    switch (evt.type) {
      case 'move': {
        // Idempotent check via moveNum
        if (evt.moveNum && evt.moveNum <= engine.history.length) return;
        const move = engine.placeStone(evt.row, evt.col, evt.color);
        if (move) {
          sound.playStone(move.color === BLACK);
          board.triggerStoneDrop(move.row, move.col);
          onPostMove();
        } else {
          // Out of sync — ask host for full history
          mp.sendEvent({ type: 'sync_req' });
        }
        break;
      }

      case 'undo_req': {
        sound.playNotify();
        state.pendingRequest = { type: 'undo' };
        showRequestBanner(`${evt.senderName || '对方'} 请求悔棋一步，是否同意？`);
        break;
      }

      case 'undo_res': {
        if (evt.accepted) {
          engine.undo(evt.steps || 1);
          board.render();
          updateAllUI();
          showToast('对方同意了悔棋', 'success');
          addChatMessage('系统', '对方同意了悔棋', true);
        } else {
          showToast('对方婉拒了悔棋请求');
          addChatMessage('系统', '对方婉拒了悔棋请求', true);
        }
        break;
      }

      case 'rematch_req': {
        sound.playNotify();
        state.pendingRequest = { type: 'rematch' };
        showRequestBanner(`${evt.senderName || '对方'} 邀请再来一局（将互换黑白），是否同意？`);
        break;
      }

      case 'rematch_ack': {
        sound.playNotify();
        state.pendingRequest = null;
        hideRequestBanner();
        engine.reset();
        board.render();
        updateAllUI();
        showToast('新的一局开始了！（已互换先手）', 'success');
        addChatMessage('系统', '双方互换黑白，新一局开始！', true);
        break;
      }

      case 'surrender': {
        if (!engine.isGameOver()) {
          engine.surrender(evt.loserColor);
          onPostMove();
          showToast('对方已认输，恭喜获胜！', 'success');
          addChatMessage('系统', `${evt.senderName || '对方'} 认输了`, true);
        }
        break;
      }

      case 'chat': {
        sound.playNotify();
        addChatMessage(evt.senderName || '对方', evt.text, false, false);
        break;
      }

      case 'leave': {
        sound.playNotify();
        state.pendingRequest = null;
        hideRequestBanner();
        if (room.role === 'host') {
          engine.reset();
          board.render();
          addChatMessage('系统', `${evt.senderName || '对手'} 离开了房间，继续等待新棋友...`, true);
          showToast('对手已离开，房间恢复等待状态');
          updateAllUI();
          renderRoomQrCodes(room.roomCode);
        } else {
          showToast('房主已离开房间，即将返回大厅');
          mp.leaveRoom(true);
          switchView('lobby');
        }
        break;
      }
    }
  }

  function showRequestBanner(text) {
    $('requestText').textContent = text;
    $('requestBanner').classList.remove('hidden');
  }

  function hideRequestBanner() {
    $('requestBanner').classList.add('hidden');
  }

  function respondToRequest(accepted) {
    const req = state.pendingRequest;
    state.pendingRequest = null;
    hideRequestBanner();
    if (!req || !mp.currentRoom) return;

    if (req.type === 'undo') {
      if (accepted) {
        const steps = engine.turn === mp.currentRoom.myColor ? 1 : Math.min(2, engine.history.length);
        engine.undo(steps);
        mp.sendUndoResponse(true, steps);
        board.render();
        updateAllUI();
        addChatMessage('系统', '你同意了对方悔棋', true);
      } else {
        mp.sendUndoResponse(false, 0);
        addChatMessage('系统', '你婉拒了悔棋请求', true);
      }
    } else if (req.type === 'rematch') {
      if (accepted) {
        mp.sendRematchAccept(true);
        engine.reset();
        board.render();
        updateAllUI();
        showToast('新一局开始！（已互换黑白）', 'success');
        addChatMessage('系统', '双方互换黑白，新一局开始！', true);
      } else {
        addChatMessage('系统', '你婉拒了再来一局', true);
      }
    }
  }

  function addChatMessage(author, text, isSystem = false, isSelf = false) {
    const log = $('chatLog');
    const div = document.createElement('div');
    div.className = `chat-msg ${isSystem ? 'sys' : ''} ${isSelf ? 'self' : ''}`;
    if (isSystem) {
      div.textContent = `— ${text} —`;
    } else {
      const span = document.createElement('span');
      span.className = 'chat-author';
      span.textContent = `${author}:`;
      div.appendChild(span);
      div.appendChild(document.createTextNode(text));
    }
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  /* =========================================================================
     View Switching & UI Rendering
     ========================================================================= */

  function switchView(view) {
    // If leaving an active online match by clicking AI or Local tab, cleanly leave the room
    if ((view === 'ai' || view === 'local') && mp.currentRoom) {
      mp.leaveRoom(true);
      state.pendingRequest = null;
      hideRequestBanner();
    }

    state.view = view;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const isActive = btn.dataset.view === view;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });

    $('viewPlay').classList.toggle('active', view === 'ai' || view === 'local' || view === 'online');
    $('viewLobby').classList.toggle('active', view === 'lobby');
    $('viewFace').classList.toggle('active', view === 'face');

    if (view === 'ai') {
      if (state.playMode !== 'ai') {
        state.playMode = 'ai';
        startNewLocalOrAiGame();
      } else {
        updateAllUI();
      }
      requestAnimationFrame(() => board.resize());
    } else if (view === 'local') {
      if (state.playMode !== 'local') {
        state.playMode = 'local';
        startNewLocalOrAiGame();
      } else {
        updateAllUI();
      }
      requestAnimationFrame(() => board.resize());
    } else if (view === 'face') {
      rerollPreviewCode();
      renderPinSlots();
    } else if (view === 'lobby') {
      mp.requestLobbyRefresh();
      renderLobby(mp.getWaitingRooms());
    }
  }

  function enterOnlineStage(room, resetBoard) {
    clearTimeout(state.aiTimer);
    state.aiThinking = false;
    state.playMode = 'online';
    state.view = 'online';

    // Highlight originating online tab ('lobby' or 'face')
    const activeTab = state.onlineOriginTab === 'face' ? 'face' : 'lobby';
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const isMatch = btn.dataset.view === activeTab;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });

    $('viewPlay').classList.add('active');
    $('viewLobby').classList.remove('active');
    $('viewFace').classList.remove('active');

    if (resetBoard) {
      engine.reset();
      $('chatLog').innerHTML = '';
      addChatMessage('系统', `房间 ${room.roomCode} 已创建，等待好友加入...`, true);
    }

    updateAllUI();
    renderRoomQrCodes(room.roomCode);
    requestAnimationFrame(() => board.resize());
  }

  function renderRoomQrCodes(roomCode) {
    const shareUrl = mp.getShareUrl(roomCode);
    $('sidebarRoomCode').textContent = roomCode;
    $('inlineWaitCode').textContent = roomCode;
    $('activeRoomCode').textContent = roomCode;
    $('modalRoomCode').textContent = roomCode;
    $('modalShareUrl').value = shareUrl;

    try {
      GomokuQR.renderToCanvas($('inlineQrCanvas'), shareUrl, { size: 154 });
      GomokuQR.renderToCanvas($('modalQrCanvas'), shareUrl, { size: 224 });
    } catch (err) {
      console.error('QR render error:', err);
    }
  }

  function updateAllUI() {
    const isAi = state.playMode === 'ai';
    const isOnline = state.playMode === 'online';
    const room = mp.currentRoom;

    // Show/hide mode-specific sidebar cards
    $('aiConfigCard').classList.toggle('hidden', !isAi);
    $('onlineRoomCard').classList.toggle('hidden', !isOnline);
    $('leaveRoomBtn').classList.toggle('hidden', !isOnline);
    $('activeRoomBadge').classList.toggle('hidden', !isOnline || !room);

    // Move count & last coordinate
    $('moveCountChip').textContent = `第 ${engine.history.length} 手`;
    const last = engine.getLastMove();
    $('lastCoordText').textContent = last
      ? `上一步：${last.color === BLACK ? '黑' : '白'} ${GomokuEngine.formatCoord(last.row, last.col)}`
      : '';

    // Player labels & scores
    const sc = state.scores[state.playMode];
    $('blackScore').textContent = `${sc.black} 胜`;
    $('whiteScore').textContent = `${sc.white} 胜`;

    if (isAi) {
      const diffName = DIFF_LABELS[ai.difficulty];
      if (state.humanColor === BLACK) {
        $('blackName').textContent = `${mp.playerName}（你）`;
        $('blackRole').textContent = '先手 · 玩家';
        $('whiteName').textContent = `AI 棋手（${diffName}）`;
        $('whiteRole').textContent = state.aiThinking ? '思考落子中...' : '后手 · 人机';
      } else {
        $('blackName').textContent = `AI 棋手（${diffName}）`;
        $('blackRole').textContent = state.aiThinking ? '思考落子中...' : '先手 · 人机';
        $('whiteName').textContent = `${mp.playerName}（你）`;
        $('whiteRole').textContent = '后手 · 玩家';
      }
    } else if (state.playMode === 'local') {
      $('blackName').textContent = '黑方玩家';
      $('blackRole').textContent = '先手 · 同屏对战';
      $('whiteName').textContent = '白方玩家';
      $('whiteRole').textContent = '后手 · 同屏对战';
    } else if (isOnline && room) {
      const hostIsBlack = room.hostColor === BLACK;
      const blackIsMe = room.myColor === BLACK;
      const hostLabel = room.hostName || '房主';
      const guestLabel = room.guestName || '等待加入...';

      $('blackName').textContent = `${hostIsBlack ? hostLabel : guestLabel}${blackIsMe ? '（你）' : ''}`;
      $('blackRole').textContent = hostIsBlack ? '先手 · 房主' : '先手 · 挑战者';
      $('whiteName').textContent = `${hostIsBlack ? guestLabel : hostLabel}${!blackIsMe ? '（你）' : ''}`;
      $('whiteRole').textContent = hostIsBlack ? '后手 · 挑战者' : '后手 · 房主';

      // Room waiting vs playing state
      const waiting = room.status !== 'playing';
      const tag = $('roomStatusTag');
      tag.textContent = waiting ? '等待加入' : '对局中';
      tag.className = `room-status-tag ${waiting ? 'waiting' : 'playing'}`;
      $('inlineQrWait').classList.toggle('hidden', !waiting);
      $('onlineChatBox').classList.toggle('hidden', waiting);
      $('restartBtn').textContent = '🔄 再来一局';
    }

    if (!isOnline) {
      $('restartBtn').textContent = '🔄 重新开始';
    }

    // Active turn row highlight
    const activeBlack = !engine.isGameOver() && engine.turn === BLACK && (!isOnline || (room && room.status === 'playing'));
    const activeWhite = !engine.isGameOver() && engine.turn === WHITE && (!isOnline || (room && room.status === 'playing'));
    $('blackPlayerRow').classList.toggle('active-turn', activeBlack);
    $('whitePlayerRow').classList.toggle('active-turn', activeWhite);

    // Top Turn Indicator Banner
    const turnStone = $('turnStone');
    const turnText = $('turnText');
    if (isOnline && room && room.status !== 'playing') {
      turnStone.className = `mini-stone ${room.myColor === BLACK ? 'black' : 'white'}`;
      turnText.textContent = `房间 ${room.roomCode} 等待好友扫码或输入数字加入...`;
    } else if (engine.isGameOver()) {
      turnStone.className = `mini-stone ${engine.winner === WHITE ? 'white' : 'black'}`;
      turnText.textContent = engine.winner === 3
        ? '本局和棋'
        : `${engine.winner === BLACK ? '黑方' : '白方'}获胜`;
    } else if (state.aiThinking) {
      turnStone.className = `mini-stone ${engine.turn === BLACK ? 'black' : 'white'}`;
      turnText.textContent = 'AI 正在思考落子...';
    } else if (isOnline && room) {
      const isMyTurn = engine.turn === room.myColor;
      turnStone.className = `mini-stone ${engine.turn === BLACK ? 'black' : 'white'}`;
      turnText.textContent = isMyTurn
        ? `轮到你落子（${room.myColor === BLACK ? '黑棋' : '白棋'}）`
        : `等待对方落子（${engine.turn === BLACK ? '黑棋' : '白棋'}）...`;
    } else {
      turnStone.className = `mini-stone ${engine.turn === BLACK ? 'black' : 'white'}`;
      const who = engine.turn === BLACK ? '黑方' : '白方';
      turnText.textContent = engine.history.length === 0 ? `${who}先手 · 请落子` : `轮到${who}落子`;
    }

    // Result banner
    const resultBanner = $('resultBanner');
    if (engine.isGameOver()) {
      resultBanner.classList.remove('hidden');
      if (engine.winner === 3) {
        $('resultTitle').textContent = '平局和棋！';
        $('resultSub').textContent = '棋盘已满，势均力敌';
      } else {
        const winSide = engine.winner === BLACK ? '黑方' : '白方';
        let extra = '';
        if (isOnline && room) {
          extra = engine.winner === room.myColor ? '（你赢了！）' : '（惜败）';
        } else if (isAi) {
          extra = engine.winner === state.humanColor ? '（恭喜击败 AI！）' : '（AI 胜出）';
        }
        $('resultTitle').textContent = `${winSide}获胜${extra}`;
        $('resultSub').textContent = engine.winReason === 'surrender'
          ? '对方投子认负'
          : `共 ${engine.history.length} 手，五子连珠！`;
      }
    } else {
      resultBanner.classList.add('hidden');
    }

    // Button enabled states
    const onlineWaiting = isOnline && (!room || room.status !== 'playing');
    $('undoBtn').disabled = state.aiThinking || engine.history.length === 0 || onlineWaiting || (isOnline && engine.isGameOver());
    $('surrenderBtn').disabled = state.aiThinking || engine.isGameOver() || onlineWaiting;
    $('restartBtn').disabled = state.aiThinking || onlineWaiting;
  }

  /* =========================================================================
     Lobby Rendering
     ========================================================================= */

  function formatRelativeTime(ts) {
    const diff = Math.max(0, Math.floor((Date.now() - (ts || Date.now())) / 1000));
    if (diff < 15) return '刚刚创建';
    if (diff < 60) return `${diff} 秒前`;
    const mins = Math.floor(diff / 60);
    return `${mins} 分钟前`;
  }

  function renderLobby(rooms) {
    const waitingRooms = rooms.filter((r) => r.status === 'waiting');
    $('waitingRoomCount').textContent = String(waitingRooms.length);

    const badge = $('lobbyCountBadge');
    if (waitingRooms.length > 0) {
      badge.textContent = String(waitingRooms.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const grid = $('lobbyGrid');
    const empty = $('lobbyEmpty');
    grid.innerHTML = '';

    if (rooms.length === 0) {
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    for (const room of rooms) {
      const card = document.createElement('div');
      card.className = 'room-card';
      const isWaiting = room.status === 'waiting';
      const isMine = room.hostId === mp.playerId;
      const hostStone = room.hostColor === BLACK ? 'black' : 'white';
      const joinAs = room.hostColor === BLACK ? '你将执白' : '你将执黑';

      card.innerHTML = `
        <div class="room-card-top">
          <span class="room-card-code">#${room.roomCode}</span>
          <span class="room-status-tag ${isWaiting ? 'waiting' : 'playing'}">
            ${isWaiting ? '等待加入' : '对局中'}
          </span>
        </div>
        <h4 class="room-card-title"></h4>
        <div class="room-card-meta">
          <span class="room-host-pill">
            <span class="mini-stone ${hostStone}"></span>
            <span class="host-name-slot"></span>
          </span>
          <span>${isWaiting ? joinAs : formatRelativeTime(room.createdAt)}</span>
        </div>
        <button class="btn ${isWaiting ? 'btn-primary' : 'btn-ghost'} btn-sm btn-block join-room-btn" ${!isWaiting && !isMine ? 'disabled' : ''}>
          ${isMine ? '回到我的房间' : (isWaiting ? '立即加入对局' : '正在对战中')}
        </button>
      `;

      // Safe text assignment against XSS
      card.querySelector('.room-card-title').textContent = room.title || `房间 ${room.roomCode}`;
      card.querySelector('.host-name-slot').textContent = `${room.hostName || '棋友'}（${room.hostColor === BLACK ? '执黑' : '执白'}）`;

      const joinBtn = card.querySelector('.join-room-btn');
      if (isMine && mp.currentRoom && mp.currentRoom.roomCode === room.roomCode) {
        joinBtn.addEventListener('click', () => enterOnlineStage(mp.currentRoom, false));
      } else if (isWaiting) {
        joinBtn.addEventListener('click', () => {
          mp.joinRoom(room.roomCode, { autoCreateIfEmpty: false });
        });
      }

      grid.appendChild(card);
    }
  }

  /* =========================================================================
     Face-to-Face 4-Digit PIN & QR Helpers
     ========================================================================= */

  function rerollPreviewCode() {
    state.previewCode = mp.generateRoomCode();
    $('previewRandomCode').textContent = state.previewCode;
  }

  function renderPinSlots() {
    const slots = document.querySelectorAll('#pinDisplay .pin-slot');
    slots.forEach((slot, idx) => {
      const ch = state.facePin[idx] || '';
      slot.textContent = ch;
      slot.classList.toggle('filled', ch !== '');
      slot.classList.toggle('active', idx === state.facePin.length && state.facePin.length < 4);
    });
    const joinBtn = $('faceJoinBtn');
    const ready = state.facePin.length === 4;
    joinBtn.disabled = !ready;
    joinBtn.textContent = ready ? `进入 / 匹配房间 ${state.facePin}` : '输入 4 位数字进入对局';
  }

  function handlePinKey(key) {
    if (key === 'back') {
      state.facePin = state.facePin.slice(0, -1);
    } else if (key === 'random') {
      state.facePin = mp.generateRoomCode();
    } else if (/^\d$/.test(key) && state.facePin.length < 4) {
      state.facePin += key;
    }
    renderPinSlots();
  }

  function triggerFacePinMatch() {
    if (state.facePin.length !== 4) return;
    state.onlineOriginTab = 'face';
    const code = state.facePin;
    mp.joinRoom(code, { autoCreateIfEmpty: true });
  }

  /* =========================================================================
     Copy & Modal Utilities
     ========================================================================= */

  function copyShareLink() {
    if (!mp.currentRoom) return;
    const url = mp.getShareUrl(mp.currentRoom.roomCode);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => showToast('邀请链接已复制，快发给好友吧！', 'success'))
        .catch(() => fallbackCopy(url));
    } else {
      fallbackCopy(url);
    }
  }

  function fallbackCopy(text) {
    const input = $('modalShareUrl');
    const prev = input.value;
    input.value = text;
    input.select();
    try {
      document.execCommand('copy');
      showToast('邀请链接已复制！', 'success');
    } catch (_) {
      showToast('请手动复制输入框内的链接');
    }
    input.value = prev;
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  /* =========================================================================
     Event Bindings
     ========================================================================= */

  function bindEvents() {
    // Top navigation
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('brandHome').addEventListener('click', () => {
      if (mp.currentRoom) enterOnlineStage(mp.currentRoom, false);
      else switchView('ai');
    });

    // Sound toggle
    const updateSoundBtn = () => {
      $('soundToggleBtn').textContent = sound.enabled ? '🔊' : '🔇';
    };
    updateSoundBtn();
    $('soundToggleBtn').addEventListener('click', () => {
      sound.toggle();
      updateSoundBtn();
      showToast(sound.enabled ? '已开启落子音效' : '已静音');
    });

    // Connection manual reconnect
    $('connStatusBtn').addEventListener('click', () => {
      showToast('正在重新连接联机服务器...');
      mp.reconnect();
    });

    // Nickname modal
    $('nicknameDisplay').textContent = mp.playerName;
    $('nicknameBtn').addEventListener('click', () => {
      $('nicknameInput').value = mp.playerName;
      openModal('nicknameModal');
      setTimeout(() => $('nicknameInput').focus(), 60);
    });
    $('nicknameForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const updated = mp.setNickname($('nicknameInput').value);
      $('nicknameDisplay').textContent = updated;
      closeModal('nicknameModal');
      updateAllUI();
      showToast(`昵称已更新为 ${updated}`, 'success');
    });

    // Board display toggles
    $('toggleCoords').checked = board.showCoords;
    $('toggleNumbers').checked = board.showNumbers;
    $('toggleCoords').addEventListener('change', (e) => board.setShowCoords(e.target.checked));
    $('toggleNumbers').addEventListener('change', (e) => board.setShowNumbers(e.target.checked));

    // AI Config
    $('aiDifficultyGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      $('aiDifficultyGroup').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ai.setDifficulty(btn.dataset.diff);
      showToast(`AI 棋力已切换为「${DIFF_LABELS[btn.dataset.diff]}」`);
      updateAllUI();
    });

    $('aiColorGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      $('aiColorGroup').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.humanColor = Number(btn.dataset.color);
      startNewLocalOrAiGame();
    });

    // Game action buttons
    $('undoBtn').addEventListener('click', handleUndo);
    $('restartBtn').addEventListener('click', handleRestart);
    $('resultRematchBtn').addEventListener('click', handleRestart);
    $('surrenderBtn').addEventListener('click', handleSurrender);
    $('leaveRoomBtn').addEventListener('click', () => {
      mp.leaveRoom(false);
      showToast('已离开房间');
    });

    // Incoming request accept/decline
    $('requestAcceptBtn').addEventListener('click', () => respondToRequest(true));
    $('requestDeclineBtn').addEventListener('click', () => respondToRequest(false));

    // Room QR & Copy triggers
    const showQr = () => {
      if (!mp.currentRoom) return;
      renderRoomQrCodes(mp.currentRoom.roomCode);
      openModal('qrModal');
    };
    $('showQrModalBtn').addEventListener('click', showQr);
    $('activeRoomBadge').addEventListener('click', showQr);
    $('copyInviteBtn').addEventListener('click', copyShareLink);
    $('modalCopyBtn').addEventListener('click', copyShareLink);

    // Quick Chat
    document.querySelectorAll('.phrase-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msg = btn.dataset.msg;
        if (mp.sendChat(msg)) addChatMessage(mp.playerName, msg, false, true);
      });
    });
    $('chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('chatInput');
      const txt = input.value.trim();
      if (!txt) return;
      if (mp.sendChat(txt)) {
        addChatMessage(mp.playerName, txt, false, true);
        input.value = '';
      }
    });

    // Lobby actions
    $('openCreateRoomBtn').addEventListener('click', () => {
      $('createRoomDrawer').classList.toggle('hidden');
    });
    $('closeCreateDrawerBtn').addEventListener('click', () => {
      $('createRoomDrawer').classList.add('hidden');
    });
    $('emptyCreateBtn').addEventListener('click', () => {
      $('createRoomDrawer').classList.remove('hidden');
      $('roomTitleInput').focus();
    });
    $('emptyPlayAiBtn').addEventListener('click', () => switchView('ai'));
    $('gotoFaceFromLobbyBtn').addEventListener('click', () => switchView('face'));

    $('createColorGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      $('createColorGroup').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.createColor = Number(btn.dataset.color);
    });

    $('createRoomForm').addEventListener('submit', (e) => {
      e.preventDefault();
      state.onlineOriginTab = 'lobby';
      const title = $('roomTitleInput').value.trim() || '轻松切磋，欢迎加入';
      const isPublic = $('createPublicCheck').checked;
      const created = mp.createRoom({ title, hostColor: state.createColor, isPublic });
      if (created) {
        $('createRoomDrawer').classList.add('hidden');
        showToast(`房间 ${created.roomCode} 已创建！`, 'success');
      }
    });

    $('lobbyQuickJoinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = $('lobbyCodeInput').value.replace(/\D/g, '').slice(0, 4);
      if (code.length !== 4) {
        showToast('请输入 4 位数字房间号', 'error');
        return;
      }
      mp.joinRoom(code, { autoCreateIfEmpty: false });
      $('lobbyCodeInput').value = '';
    });

    // Face-to-Face Numpad & Keyboard
    $('faceNumpad').addEventListener('click', (e) => {
      const btn = e.target.closest('.pad-key');
      if (!btn) return;
      handlePinKey(btn.dataset.key);
    });

    document.addEventListener('keydown', (e) => {
      if (state.view !== 'face') return;
      if (e.target.tagName === 'INPUT') return;
      if (/^\d$/.test(e.key)) {
        handlePinKey(e.key);
      } else if (e.key === 'Backspace') {
        handlePinKey('back');
      } else if (e.key === 'Enter' && state.facePin.length === 4) {
        triggerFacePinMatch();
      }
    });

    $('faceJoinBtn').addEventListener('click', triggerFacePinMatch);

    $('faceColorGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      $('faceColorGroup').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.faceColor = Number(btn.dataset.color);
    });

    $('rerollCodeBtn').addEventListener('click', rerollPreviewCode);

    $('faceCreateQrBtn').addEventListener('click', () => {
      state.onlineOriginTab = 'face';
      const code = state.previewCode || mp.generateRoomCode();
      const isPublic = $('facePublicCheck').checked;
      const room = mp.createRoom({
        roomCode: code,
        hostColor: state.faceColor,
        isPublic,
        title: `面对面房间 ${code}`
      });
      if (room) {
        showToast(`已创建房间 ${room.roomCode}，让好友扫码加入吧！`, 'success');
        openModal('qrModal');
      }
    });

    // Modal close buttons & backdrop clicks
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });
  }

  /* =========================================================================
     Initialization & Deep-Link (?room=XXXX) Auto-Join
     ========================================================================= */

  function init() {
    bindEvents();
    rerollPreviewCode();
    renderPinSlots();
    updateAllUI();
    board.render();

    // Check if opened via QR Code / Share URL (?room=XXXX)
    const params = new URLSearchParams(window.location.search);
    const urlRoom = (params.get('room') || '').replace(/\D/g, '').slice(0, 4);
    if (urlRoom.length === 4) {
      state.pendingUrlRoom = urlRoom;
      // Clean URL without reloading so refresh doesn't accidentally re-trigger stale room
      if (window.history && window.history.replaceState) {
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      }
      switchView('lobby');
    }

    mp.connect();
  }

  init();
})();
