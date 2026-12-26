/**
 * Serverless Real-Time Online Multiplayer Manager over MQTT WebSocket.
 * Supports:
 *  1. Public Lobby (live list of open waiting rooms with heartbeat TTL & instant cleanup)
 *  2. Face-to-Face 4-Digit Room Code (like WeChat face-to-face group join — enter same 4 digits to auto-match!)
 *  3. QR Code & Deep-Link Sharing (?room=XXXX auto-join)
 *  4. Full live gameplay sync (moves, undo requests, rematch with color swap, surrender, quick chat)
 */
(function (global) {
  'use strict';

  const NAMESPACE = 'gomoku-xiaoshi/v1';
  const BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  const BROKER_LABELS = ['EMQX 节点', 'HiveMQ 备用节点'];
  const STALE_ROOM_MS = 35000;
  const HEARTBEAT_MS = 10000;

  function randomId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function getOrCreatePlayerId() {
    // Use sessionStorage so opening two tabs on the same computer yields 2 distinct players
    let id = sessionStorage.getItem('gomoku_player_id');
    if (!id) {
      id = randomId('p');
      sessionStorage.setItem('gomoku_player_id', id);
    }
    return id;
  }

  function getOrCreateNickname() {
    let name = localStorage.getItem('gomoku_nickname');
    if (!name) {
      const prefixes = ['清风', '落子', '松烟', '明月', '竹影', '听雨', '星弈', '浮云', '墨韵', '山涧'];
      const p = prefixes[Math.floor(Math.random() * prefixes.length)];
      const num = Math.floor(100 + Math.random() * 900);
      name = `${p}${num}`;
      localStorage.setItem('gomoku_nickname', name);
    }
    return name;
  }

  class MultiplayerManager {
    constructor(callbacks = {}) {
      this.cb = callbacks;
      this.playerId = getOrCreatePlayerId();
      this.playerName = getOrCreateNickname();

      // Allow URL ?b=1 to pin to same broker as host if host failed over
      const params = new URLSearchParams(window.location.search);
      const urlBroker = parseInt(params.get('b'), 10);
      const initialBroker = Number.isInteger(urlBroker) && urlBroker >= 0 && urlBroker < BROKERS.length ? urlBroker : 0;

      this.mqtt = new global.MiniMqttClient(BROKERS, {
        clientId: `gm_${this.playerId.slice(-10)}_${Math.floor(Math.random() * 999)}`,
        brokerIndex: initialBroker
      });

      this.lobbyRooms = new Map(); // roomCode -> roomObj
      this.currentRoom = null;
      this.heartbeatTimer = null;
      this.lobbyPruneTimer = null;
      this.pendingJoin = null; // { code, timer, autoCreate, faceToFace, seenState }
      this.connectionStatus = 'connecting';

      this._setupMqtt();
      this._setupUnloadCleanup();
    }

    _setupMqtt() {
      this.mqtt.onStatus = (status, brokerUrl, brokerIndex) => {
        this.connectionStatus = status;
        if (this.cb.onConnectionStatus) {
          this.cb.onConnectionStatus({
            status,
            brokerUrl,
            brokerIndex,
            brokerLabel: BROKER_LABELS[brokerIndex] || '联机节点'
          });
        }
      };

      this.mqtt.onConnect = () => {
        this.mqtt.subscribe(`${NAMESPACE}/lobby/+`);
        this.mqtt.subscribe(`${NAMESPACE}/lobby-ping`);
        this.requestLobbyRefresh();
        if (this.currentRoom) {
          const code = this.currentRoom.roomCode;
          this.mqtt.subscribe(`${NAMESPACE}/room/${code}/state`);
          this.mqtt.subscribe(`${NAMESPACE}/room/${code}/events`);
          if (this.currentRoom.role === 'host') {
            this._publishRoomState();
            if (this.currentRoom.isPublic) this._publishLobbyEntry();
          } else {
            // Re-sync after brief disconnect
            this.sendEvent({ type: 'sync_req' });
          }
        }
      };

      this.mqtt.onMessage = (topic, payload, meta) => {
        this._handleMessage(topic, payload, meta);
      };

      this.lobbyPruneTimer = setInterval(() => this._pruneStaleLobbyRooms(), 6000);
    }

    _setupUnloadCleanup() {
      const cleanup = () => {
        if (!this.currentRoom) return;
        const code = this.currentRoom.roomCode;
        try {
          this.mqtt.publish(`${NAMESPACE}/room/${code}/events`, JSON.stringify({
            type: 'leave',
            senderId: this.playerId,
            senderName: this.playerName
          }), { qos: 0 });
          if (this.currentRoom.role === 'host') {
            this.mqtt.publish(`${NAMESPACE}/lobby/${code}`, '', { retain: true });
            this.mqtt.publish(`${NAMESPACE}/room/${code}/state`, '', { retain: true });
          }
        } catch (_) {}
      };
      window.addEventListener('pagehide', cleanup);
      window.addEventListener('beforeunload', cleanup);
    }

    connect() {
      this.mqtt.connect();
    }

    reconnect() {
      this.mqtt.forceReconnect();
    }

    isConnected() {
      return this.mqtt.connected;
    }

    requestLobbyRefresh() {
      if (!this.mqtt.connected) return;
      this.mqtt.publish(`${NAMESPACE}/lobby-ping`, JSON.stringify({
        type: 'who_is_waiting',
        senderId: this.playerId,
        ts: Date.now()
      }), { qos: 0 });
    }

    setNickname(name) {
      const clean = String(name || '').trim().slice(0, 14);
      if (!clean) return this.playerName;
      this.playerName = clean;
      localStorage.setItem('gomoku_nickname', clean);
      if (this.currentRoom) {
        if (this.currentRoom.role === 'host') {
          this.currentRoom.hostName = clean;
          this._publishRoomState();
          if (this.currentRoom.isPublic) this._publishLobbyEntry();
        } else {
          this.currentRoom.guestName = clean;
        }
        this.sendEvent({ type: 'rename', name: clean });
      }
      return clean;
    }

    generateRoomCode() {
      for (let attempt = 0; attempt < 30; attempt++) {
        const code = String(Math.floor(1000 + Math.random() * 9000));
        if (!this.lobbyRooms.has(code)) return code;
      }
      return String(Math.floor(1000 + Math.random() * 9000));
    }

    getShareUrl(roomCode) {
      const url = new URL(window.location.href);
      url.search = '';
      url.hash = '';
      url.searchParams.set('room', roomCode);
      if (this.mqtt.brokerIndex > 0) {
        url.searchParams.set('b', String(this.mqtt.brokerIndex));
      }
      return url.toString();
    }

    getWaitingRooms() {
      const now = Date.now();
      const list = [];
      for (const room of this.lobbyRooms.values()) {
        if (now - room.updatedAt <= STALE_ROOM_MS && room.isPublic !== false) {
          list.push(room);
        }
      }
      // Waiting rooms first, newest first
      list.sort((a, b) => {
        if (a.status === 'waiting' && b.status !== 'waiting') return -1;
        if (a.status !== 'waiting' && b.status === 'waiting') return 1;
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
      return list;
    }

    _pruneStaleLobbyRooms() {
      const now = Date.now();
      let changed = false;
      for (const [code, room] of this.lobbyRooms.entries()) {
        if (now - room.updatedAt > STALE_ROOM_MS) {
          this.lobbyRooms.delete(code);
          changed = true;
        }
      }
      if (changed && this.cb.onLobbyUpdate) {
        this.cb.onLobbyUpdate(this.getWaitingRooms());
      }
    }

    /**
     * Create a new online room (public lobby or private face-to-face QR/code room).
     */
    createRoom(options = {}) {
      if (!this.mqtt.connected) {
        if (this.cb.onError) this.cb.onError('正在连接联机服务器，请稍候再试');
        return null;
      }
      this.leaveRoom(true);

      const roomCode = (options.roomCode && /^\d{4}$/.test(options.roomCode))
        ? options.roomCode
        : this.generateRoomCode();
      const hostColor = options.hostColor === 2 ? 2 : (options.hostColor === 0 ? (Math.random() < 0.5 ? 1 : 2) : 1);
      const isPublic = options.isPublic !== false;
      const title = String(options.title || '来一局五子棋').trim().slice(0, 22) || '来一局五子棋';
      const now = Date.now();

      this.currentRoom = {
        roomCode,
        role: 'host',
        myColor: hostColor,
        hostId: this.playerId,
        hostName: this.playerName,
        hostColor,
        guestId: null,
        guestName: null,
        title,
        isPublic,
        status: 'waiting',
        createdAt: now,
        updatedAt: now
      };

      this.mqtt.subscribe(`${NAMESPACE}/room/${roomCode}/state`);
      this.mqtt.subscribe(`${NAMESPACE}/room/${roomCode}/events`);

      this._publishRoomState();
      if (isPublic) this._publishLobbyEntry();
      this._startHeartbeat();

      if (this.cb.onRoomChanged) this.cb.onRoomChanged(this.currentRoom);
      return this.currentRoom;
    }

    /**
     * Join an existing 4-digit room (from Lobby click, QR link, or 4-digit input).
     * When `autoCreateIfEmpty` is true (WeChat face-to-face mode), if no room exists for
     * the entered 4 digits after checking briefly, automatically hosts that code so two
     * friends entering the same 4 digits match effortlessly!
     */
    joinRoom(rawCode, options = {}) {
      const code = String(rawCode || '').replace(/\D/g, '').slice(0, 4);
      if (code.length !== 4) {
        if (this.cb.onError) this.cb.onError('请输入完整的 4 位数字房间号');
        return;
      }
      if (!this.mqtt.connected) {
        if (this.cb.onError) this.cb.onError('尚未连接到联机服务器，正在自动重连...');
        this.connect();
        return;
      }

      // Already in this exact room?
      if (this.currentRoom && this.currentRoom.roomCode === code) {
        if (this.cb.onRoomChanged) this.cb.onRoomChanged(this.currentRoom);
        return;
      }

      this.leaveRoom(true);
      this._clearPendingJoin();

      const autoCreateIfEmpty = !!options.autoCreateIfEmpty;
      const joinTimeoutMs = autoCreateIfEmpty ? 1300 : 2800;

      this.pendingJoin = {
        code,
        autoCreateIfEmpty,
        requestSent: false,
        seenFreshRoom: false,
        timer: setTimeout(() => {
          const pj = this.pendingJoin;
          if (!pj || pj.code !== code) return;
          this.pendingJoin = null;

          if (!pj.seenFreshRoom) {
            if (pj.autoCreateIfEmpty) {
              // WeChat face-to-face behavior: become host of this 4-digit room & broadcast face_claim
              this.createRoom({
                roomCode: code,
                isPublic: false,
                title: `面对面房间 ${code}`,
                hostColor: 1
              });
              this.sendEvent({
                type: 'face_claim',
                playerName: this.playerName,
                ts: Date.now()
              });
              if (this.cb.onFaceToFaceWaiting) {
                this.cb.onFaceToFaceWaiting(code);
              }
            } else {
              this.mqtt.unsubscribe(`${NAMESPACE}/room/${code}/state`);
              this.mqtt.unsubscribe(`${NAMESPACE}/room/${code}/events`);
              if (this.cb.onJoinFailed) {
                this.cb.onJoinFailed(code, '未找到该等待中的房间，可能房主已离开或房间号输入有误');
              }
            }
          } else {
            this.mqtt.unsubscribe(`${NAMESPACE}/room/${code}/state`);
            this.mqtt.unsubscribe(`${NAMESPACE}/room/${code}/events`);
            if (this.cb.onJoinFailed) {
              this.cb.onJoinFailed(code, '连接房主超时，对方可能已掉线，请重试或换一个房间');
            }
          }
        }, joinTimeoutMs)
      };

      if (this.cb.onJoining) this.cb.onJoining(code);
      this.mqtt.subscribe(`${NAMESPACE}/room/${code}/state`);
      this.mqtt.subscribe(`${NAMESPACE}/room/${code}/events`);

      // Also proactively ping room events quickly in case broker delays/omits retained state
      setTimeout(() => {
        if (this.pendingJoin && this.pendingJoin.code === code && !this.pendingJoin.requestSent) {
          this.pendingJoin.requestSent = true;
          this.mqtt.publish(`${NAMESPACE}/room/${code}/events`, JSON.stringify({
            type: 'join_req',
            senderId: this.playerId,
            senderName: this.playerName,
            ts: Date.now()
          }), { qos: 1 });
        }
      }, 150);
    }

    _clearPendingJoin() {
      if (this.pendingJoin) {
        clearTimeout(this.pendingJoin.timer);
        this.pendingJoin = null;
      }
    }

    leaveRoom(silent = false) {
      this._clearPendingJoin();
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;

      if (!this.currentRoom) return;
      const room = this.currentRoom;
      const code = room.roomCode;
      this.currentRoom = null;

      if (this.mqtt.connected) {
        this.mqtt.publish(`${NAMESPACE}/room/${code}/events`, JSON.stringify({
          type: 'leave',
          senderId: this.playerId,
          senderName: this.playerName
        }), { qos: 1 });

        if (room.role === 'host') {
          this.mqtt.publish(`${NAMESPACE}/lobby/${code}`, '', { retain: true });
          this.mqtt.publish(`${NAMESPACE}/room/${code}/state`, '', { retain: true });
        }
        this.mqtt.unsubscribe(`${NAMESPACE}/room/${code}/state`);
        this.mqtt.unsubscribe(`${NAMESPACE}/room/${code}/events`);
      }

      if (!silent && this.cb.onRoomChanged) {
        this.cb.onRoomChanged(null);
      }
    }

    _startHeartbeat() {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (!this.currentRoom || !this.mqtt.connected) return;
        this.currentRoom.updatedAt = Date.now();
        if (this.currentRoom.role === 'host') {
          this._publishRoomState();
          if (this.currentRoom.isPublic) this._publishLobbyEntry();
        }
      }, HEARTBEAT_MS);
    }

    _publishLobbyEntry() {
      if (!this.currentRoom || this.currentRoom.role !== 'host' || !this.currentRoom.isPublic) return;
      const r = this.currentRoom;
      const payload = JSON.stringify({
        roomCode: r.roomCode,
        hostId: r.hostId,
        hostName: r.hostName,
        hostColor: r.hostColor,
        title: r.title,
        status: r.status,
        isPublic: true,
        createdAt: r.createdAt,
        updatedAt: Date.now()
      });
      this.mqtt.publish(`${NAMESPACE}/lobby/${r.roomCode}`, payload, { retain: true, qos: 0 });
    }

    _publishRoomState() {
      if (!this.currentRoom || this.currentRoom.role !== 'host') return;
      const r = this.currentRoom;
      const payload = JSON.stringify({
        roomCode: r.roomCode,
        hostId: r.hostId,
        hostName: r.hostName,
        hostColor: r.hostColor,
        guestId: r.guestId,
        guestName: r.guestName,
        title: r.title,
        isPublic: r.isPublic,
        status: r.status,
        createdAt: r.createdAt,
        updatedAt: Date.now()
      });
      this.mqtt.publish(`${NAMESPACE}/room/${r.roomCode}/state`, payload, { retain: true, qos: 1 });
    }

    sendEvent(evt) {
      if (!this.currentRoom || !this.mqtt.connected) return false;
      const payload = JSON.stringify({
        ...evt,
        senderId: this.playerId,
        senderName: this.playerName,
        ts: Date.now()
      });
      return this.mqtt.publish(`${NAMESPACE}/room/${this.currentRoom.roomCode}/events`, payload, { qos: 1 });
    }

    sendMove(row, col, color, moveNum) {
      return this.sendEvent({ type: 'move', row, col, color, moveNum });
    }

    sendUndoRequest() {
      return this.sendEvent({ type: 'undo_req' });
    }

    sendUndoResponse(accepted, steps = 1) {
      return this.sendEvent({ type: 'undo_res', accepted, steps });
    }

    sendRematchRequest() {
      return this.sendEvent({ type: 'rematch_req' });
    }

    sendRematchAccept(swapColors = true) {
      if (this.currentRoom && swapColors) {
        this.currentRoom.hostColor = this.currentRoom.hostColor === 1 ? 2 : 1;
        this.currentRoom.myColor = this.currentRoom.myColor === 1 ? 2 : 1;
        if (this.currentRoom.role === 'host') {
          this._publishRoomState();
          if (this.currentRoom.isPublic) this._publishLobbyEntry();
        }
      }
      return this.sendEvent({
        type: 'rematch_ack',
        hostColor: this.currentRoom ? this.currentRoom.hostColor : 1
      });
    }

    sendSurrender() {
      return this.sendEvent({
        type: 'surrender',
        loserColor: this.currentRoom ? this.currentRoom.myColor : 1
      });
    }

    sendChat(text) {
      const clean = String(text || '').trim().slice(0, 60);
      if (!clean) return false;
      return this.sendEvent({ type: 'chat', text: clean });
    }

    _handleMessage(topic, payload) {
      // 0. Instant lobby discovery ping
      if (topic === `${NAMESPACE}/lobby-ping`) {
        if (this.currentRoom && this.currentRoom.role === 'host' && this.currentRoom.isPublic) {
          try {
            const ping = JSON.parse(payload);
            if (ping.senderId !== this.playerId) {
              this._publishLobbyEntry();
            }
          } catch (_) {}
        }
        return;
      }

      // 1. Lobby message
      const lobbyPrefix = `${NAMESPACE}/lobby/`;
      if (topic.startsWith(lobbyPrefix)) {
        const roomCode = topic.slice(lobbyPrefix.length);
        if (!payload) {
          if (this.lobbyRooms.delete(roomCode) && this.cb.onLobbyUpdate) {
            this.cb.onLobbyUpdate(this.getWaitingRooms());
          }
          return;
        }
        try {
          const data = JSON.parse(payload);
          if (Date.now() - (data.updatedAt || 0) <= STALE_ROOM_MS) {
            this.lobbyRooms.set(roomCode, data);
          } else {
            this.lobbyRooms.delete(roomCode);
          }
          if (this.cb.onLobbyUpdate) this.cb.onLobbyUpdate(this.getWaitingRooms());
        } catch (_) {}
        return;
      }

      // 2. Room state message
      const roomPrefix = `${NAMESPACE}/room/`;
      if (!topic.startsWith(roomPrefix)) return;
      const parts = topic.slice(roomPrefix.length).split('/');
      const roomCode = parts[0];
      const sub = parts[1];

      if (sub === 'state') {
        if (!payload) return;
        let state;
        try { state = JSON.parse(payload); } catch (_) { return; }

        // Handle pending join lookup
        if (this.pendingJoin && this.pendingJoin.code === roomCode) {
          const isFresh = Date.now() - (state.updatedAt || 0) <= STALE_ROOM_MS;
          if (!isFresh) return;

          this.pendingJoin.seenFreshRoom = true;
          if (state.hostId === this.playerId) return;

          if (state.status !== 'waiting' && state.guestId !== this.playerId) {
            this._clearPendingJoin();
            this.mqtt.unsubscribe(`${NAMESPACE}/room/${roomCode}/state`);
            this.mqtt.unsubscribe(`${NAMESPACE}/room/${roomCode}/events`);
            if (this.cb.onJoinFailed) {
              this.cb.onJoinFailed(roomCode, `房间 ${roomCode} 已满员正在对局中`);
            }
            return;
          }

          if (!this.pendingJoin.requestSent) {
            this.pendingJoin.requestSent = true;
            this.mqtt.publish(`${NAMESPACE}/room/${roomCode}/events`, JSON.stringify({
              type: 'join_req',
              senderId: this.playerId,
              senderName: this.playerName,
              ts: Date.now()
            }), { qos: 1 });
          }
        }
        return;
      }

      if (sub === 'events') {
        if (!payload) return;
        let evt;
        try { evt = JSON.parse(payload); } catch (_) { return; }
        if (evt.senderId === this.playerId) return; // Ignore own echo
        this._handleRoomEvent(roomCode, evt);
      }
    }

    _handleRoomEvent(roomCode, evt) {
      // Guest awaiting join_ack / join_reject
      if (this.pendingJoin && this.pendingJoin.code === roomCode) {
        if (evt.type === 'join_ack' && evt.targetId === this.playerId) {
          this._clearPendingJoin();
          const guestColor = evt.hostColor === 1 ? 2 : 1;
          this.currentRoom = {
            roomCode,
            role: 'guest',
            myColor: guestColor,
            hostId: evt.hostId,
            hostName: evt.hostName,
            hostColor: evt.hostColor,
            guestId: this.playerId,
            guestName: this.playerName,
            title: evt.title || `房间 ${roomCode}`,
            isPublic: !!evt.isPublic,
            status: 'playing',
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          if (this.cb.onMatchStart) {
            this.cb.onMatchStart(this.currentRoom, evt.moves || []);
          }
          return;
        }
        if (evt.type === 'join_reject' && evt.targetId === this.playerId) {
          this._clearPendingJoin();
          this.mqtt.unsubscribe(`${NAMESPACE}/room/${roomCode}/state`);
          this.mqtt.unsubscribe(`${NAMESPACE}/room/${roomCode}/events`);
          if (this.cb.onJoinFailed) {
            this.cb.onJoinFailed(roomCode, evt.reason || '无法加入该房间');
          }
          return;
        }
      }

      // Active room events
      if (!this.currentRoom || this.currentRoom.roomCode !== roomCode) return;

      // Simultaneous WeChat face-to-face entry tie-breaker
      if (evt.type === 'face_claim' && this.currentRoom.role === 'host' && this.currentRoom.status === 'waiting') {
        if (this.playerId < evt.senderId) {
          // We remain host and accept the other peer as guest!
          this._acceptGuest(evt.senderId, evt.senderName);
        } else {
          // Yield to lower playerId and request to join as guest
          clearInterval(this.heartbeatTimer);
          this.currentRoom = null;
          this.joinRoom(roomCode, { autoCreateIfEmpty: false });
        }
        return;
      }

      if (evt.type === 'join_req' && this.currentRoom.role === 'host') {
        if (this.currentRoom.status === 'waiting' || this.currentRoom.guestId === evt.senderId) {
          this._acceptGuest(evt.senderId, evt.senderName);
        } else {
          this.sendEvent({
            type: 'join_reject',
            targetId: evt.senderId,
            reason: `房间 ${roomCode} 已满员`
          });
        }
        return;
      }

      if (evt.type === 'sync_req' && this.currentRoom.role === 'host') {
        const moves = this.cb.getMoves ? this.cb.getMoves() : [];
        this.sendEvent({
          type: 'sync_res',
          targetId: evt.senderId,
          moves,
          hostColor: this.currentRoom.hostColor,
          hostName: this.currentRoom.hostName
        });
        return;
      }

      if (evt.type === 'sync_res' && evt.targetId === this.playerId) {
        if (this.cb.onSync) this.cb.onSync(evt);
        return;
      }

      if (evt.type === 'rename') {
        if (this.currentRoom.role === 'host') this.currentRoom.guestName = evt.name;
        else this.currentRoom.hostName = evt.name;
        if (this.cb.onRoomChanged) this.cb.onRoomChanged(this.currentRoom);
        return;
      }

      if (evt.type === 'rematch_ack') {
        this.currentRoom.hostColor = evt.hostColor;
        this.currentRoom.myColor = this.currentRoom.role === 'host'
          ? evt.hostColor
          : (evt.hostColor === 1 ? 2 : 1);
        if (this.currentRoom.role === 'host') {
          this._publishRoomState();
          if (this.currentRoom.isPublic) this._publishLobbyEntry();
        }
      }

      if (evt.type === 'leave') {
        if (this.currentRoom.role === 'host') {
          this.currentRoom.guestId = null;
          this.currentRoom.guestName = null;
          this.currentRoom.status = 'waiting';
          this._publishRoomState();
          if (this.currentRoom.isPublic) this._publishLobbyEntry();
        }
      }

      if (this.cb.onRoomEvent) {
        this.cb.onRoomEvent(evt, this.currentRoom);
      }
    }

    _acceptGuest(guestId, guestName) {
      if (!this.currentRoom) return;
      const alreadyPlayingWithGuest =
        this.currentRoom.status === 'playing' && this.currentRoom.guestId === guestId;

      this.currentRoom.guestId = guestId;
      this.currentRoom.guestName = guestName || '在线棋友';
      this.currentRoom.status = 'playing';
      this._publishRoomState();
      if (this.currentRoom.isPublic) this._publishLobbyEntry();

      const moves = this.cb.getMoves ? this.cb.getMoves() : [];
      this.sendEvent({
        type: 'join_ack',
        targetId: guestId,
        hostId: this.playerId,
        hostName: this.playerName,
        hostColor: this.currentRoom.hostColor,
        title: this.currentRoom.title,
        isPublic: this.currentRoom.isPublic,
        moves
      });

      if (!alreadyPlayingWithGuest && this.cb.onMatchStart) {
        this.cb.onMatchStart(this.currentRoom, moves);
      }
    }
  }

  global.MultiplayerManager = MultiplayerManager;
})(window);
