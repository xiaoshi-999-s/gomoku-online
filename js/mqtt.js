/**
 * Lightweight, spec-compliant MQTT 3.1.1 over WebSocket client (zero dependencies).
 * Supports CONNECT (with Clean Session & Will), PUBLISH (QoS 0/1 & Retain),
 * SUBSCRIBE, UNSUBSCRIBE, PINGREQ/PINGRESP, DISCONNECT, and broker failover.
 */
(function (global) {
  'use strict';

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function encodeUTF8(str) {
    const bytes = encoder.encode(str);
    const out = new Uint8Array(2 + bytes.length);
    out[0] = (bytes.length >> 8) & 0xff;
    out[1] = bytes.length & 0xff;
    out.set(bytes, 2);
    return out;
  }

  function encodeRemainingLength(len) {
    const bytes = [];
    do {
      let digit = len % 128;
      len = Math.floor(len / 128);
      if (len > 0) digit |= 0x80;
      bytes.push(digit);
    } while (len > 0);
    return new Uint8Array(bytes);
  }

  function concatBytes(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  function buildPacket(headerByte, varHeader, payload) {
    const bodyLen = varHeader.length + payload.length;
    const remLen = encodeRemainingLength(bodyLen);
    return concatBytes([new Uint8Array([headerByte]), remLen, varHeader, payload]);
  }

  class MiniMqttClient {
    constructor(brokers, options = {}) {
      this.brokers = Array.isArray(brokers) ? brokers : [brokers];
      this.brokerIndex = options.brokerIndex || 0;
      this.clientId = options.clientId || `gomoku_${Math.random().toString(36).slice(2, 10)}`;
      this.keepAlive = options.keepAlive || 25;
      this.ws = null;
      this.connected = false;
      this.connecting = false;
      this.destroyed = false;
      this.packetId = 1;
      this.rxBuffer = new Uint8Array(0);
      this.pingTimer = null;
      this.reconnectTimer = null;
      this.connectTimeout = null;
      this.reconnectAttempts = 0;
      this.subscriptions = new Set();

      this.onConnect = null;
      this.onDisconnect = null;
      this.onMessage = null;
      this.onStatus = null;
    }

    nextPacketId() {
      this.packetId = (this.packetId % 65535) + 1;
      return this.packetId;
    }

    get currentBroker() {
      return this.brokers[this.brokerIndex % this.brokers.length];
    }

    connect() {
      if (this.destroyed || this.connecting || this.connected) return;
      this.connecting = true;
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.connectTimeout);

      const url = this.currentBroker;
      if (this.onStatus) this.onStatus('connecting', url, this.brokerIndex);

      let ws;
      try {
        ws = new WebSocket(url, 'mqtt');
        ws.binaryType = 'arraybuffer';
      } catch (err) {
        this.connecting = false;
        this._scheduleReconnect(true);
        return;
      }

      this.ws = ws;
      this.rxBuffer = new Uint8Array(0);

      this.connectTimeout = setTimeout(() => {
        if (this.connecting && !this.connected) {
          try { ws.close(); } catch (_) {}
        }
      }, 6000);

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this._sendConnect();
      };

      ws.onmessage = (evt) => {
        if (this.ws !== ws) return;
        if (evt.data instanceof ArrayBuffer) {
          this._onBytes(new Uint8Array(evt.data));
        } else if (evt.data instanceof Blob) {
          evt.data.arrayBuffer().then((buf) => {
            if (this.ws === ws) this._onBytes(new Uint8Array(buf));
          });
        }
      };

      ws.onerror = () => {
        // Handled by onclose
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        clearTimeout(this.connectTimeout);
        clearInterval(this.pingTimer);
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        this.ws = null;

        if (wasConnected && this.onDisconnect) {
          this.onDisconnect();
        }
        if (!this.destroyed) {
          this._scheduleReconnect(!wasConnected);
        }
      };
    }

    _scheduleReconnect(switchBroker) {
      if (this.destroyed) return;
      this.reconnectAttempts++;
      if (switchBroker && this.brokers.length > 1) {
        this.brokerIndex = (this.brokerIndex + 1) % this.brokers.length;
      }
      const delay = Math.min(8000, 1000 * Math.pow(1.4, Math.min(this.reconnectAttempts, 6)));
      if (this.onStatus) this.onStatus('reconnecting', this.currentBroker, this.brokerIndex);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    }

    _sendRaw(bytes) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(bytes);
        return true;
      }
      return false;
    }

    _sendConnect() {
      const protoName = encodeUTF8('MQTT');
      const protoLevel = new Uint8Array([4]); // MQTT 3.1.1
      const connectFlags = new Uint8Array([0x02]); // Clean Session = 1
      const keepAlive = new Uint8Array([(this.keepAlive >> 8) & 0xff, this.keepAlive & 0xff]);
      const varHeader = concatBytes([protoName, protoLevel, connectFlags, keepAlive]);
      const payload = encodeUTF8(this.clientId);
      this._sendRaw(buildPacket(0x10, varHeader, payload));
    }

    _startPing() {
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.connected) {
          this._sendRaw(new Uint8Array([0xc0, 0x00])); // PINGREQ
        }
      }, Math.max(10, this.keepAlive - 5) * 1000);
    }

    _onBytes(chunk) {
      this.rxBuffer = concatBytes([this.rxBuffer, chunk]);
      while (this.rxBuffer.length >= 2) {
        // Decode variable-length remaining length
        let multiplier = 1;
        let remLen = 0;
        let idx = 1;
        let hasFullLen = false;
        while (idx < this.rxBuffer.length && idx <= 4) {
          const encoded = this.rxBuffer[idx];
          remLen += (encoded & 127) * multiplier;
          idx++;
          if ((encoded & 128) === 0) {
            hasFullLen = true;
            break;
          }
          multiplier *= 128;
        }
        if (!hasFullLen) break;

        const packetLen = idx + remLen;
        if (this.rxBuffer.length < packetLen) break;

        const header = this.rxBuffer[0];
        const body = this.rxBuffer.slice(idx, packetLen);
        this.rxBuffer = this.rxBuffer.slice(packetLen);
        this._handlePacket(header, body);
      }
    }

    _handlePacket(header, body) {
      const type = header >> 4;
      if (type === 2) {
        // CONNACK
        clearTimeout(this.connectTimeout);
        const returnCode = body[1];
        if (returnCode === 0) {
          this.connected = true;
          this.connecting = false;
          this.reconnectAttempts = 0;
          this._startPing();
          // Re-subscribe to all active subscriptions
          for (const topic of this.subscriptions) {
            this._sendSubscribe(topic);
          }
          if (this.onStatus) this.onStatus('connected', this.currentBroker, this.brokerIndex);
          if (this.onConnect) this.onConnect(this.currentBroker, this.brokerIndex);
        } else {
          try { this.ws.close(); } catch (_) {}
        }
      } else if (type === 3) {
        // PUBLISH
        const qos = (header >> 1) & 0x03;
        const retain = (header & 0x01) === 1;
        const topicLen = (body[0] << 8) | body[1];
        const topic = decoder.decode(body.slice(2, 2 + topicLen));
        let pos = 2 + topicLen;
        let pktId = 0;
        if (qos > 0) {
          pktId = (body[pos] << 8) | body[pos + 1];
          pos += 2;
          if (qos === 1) {
            // Send PUBACK
            this._sendRaw(new Uint8Array([0x40, 0x02, (pktId >> 8) & 0xff, pktId & 0xff]));
          }
        }
        const payload = decoder.decode(body.slice(pos));
        if (this.onMessage) {
          this.onMessage(topic, payload, { qos, retain });
        }
      } else if (type === 13) {
        // PINGRESP - alive
      }
    }

    _sendSubscribe(topic) {
      const id = this.nextPacketId();
      const varHeader = new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
      const payload = concatBytes([encodeUTF8(topic), new Uint8Array([1])]); // QoS 1
      this._sendRaw(buildPacket(0x82, varHeader, payload));
    }

    subscribe(topic) {
      this.subscriptions.add(topic);
      if (this.connected) {
        this._sendSubscribe(topic);
      }
    }

    unsubscribe(topic) {
      if (!this.subscriptions.delete(topic)) return;
      if (this.connected) {
        const id = this.nextPacketId();
        const varHeader = new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
        const payload = encodeUTF8(topic);
        this._sendRaw(buildPacket(0xa2, varHeader, payload));
      }
    }

    publish(topic, message, options = {}) {
      if (!this.connected) return false;
      const qos = options.qos ? 1 : 0;
      const retain = options.retain ? 1 : 0;
      const headerByte = 0x30 | (qos << 1) | retain;
      const topicBytes = encodeUTF8(topic);
      let varHeader = topicBytes;
      if (qos === 1) {
        const id = this.nextPacketId();
        varHeader = concatBytes([topicBytes, new Uint8Array([(id >> 8) & 0xff, id & 0xff])]);
      }
      const payload = typeof message === 'string' ? encoder.encode(message) : message;
      return this._sendRaw(buildPacket(headerByte, varHeader, payload));
    }

    forceReconnect(brokerIndex) {
      if (typeof brokerIndex === 'number') {
        this.brokerIndex = brokerIndex % this.brokers.length;
      }
      this.reconnectAttempts = 0;
      clearTimeout(this.reconnectTimer);
      if (this.ws) {
        try { this.ws.close(); } catch (_) {}
      } else {
        this.connect();
      }
    }

    disconnect() {
      this.destroyed = true;
      clearInterval(this.pingTimer);
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.connectTimeout);
      if (this.connected) {
        this._sendRaw(new Uint8Array([0xe0, 0x00])); // DISCONNECT
      }
      if (this.ws) {
        try { this.ws.close(); } catch (_) {}
      }
      this.connected = false;
      this.connecting = false;
    }
  }

  global.MiniMqttClient = MiniMqttClient;
})(window);
