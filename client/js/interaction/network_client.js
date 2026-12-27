/**
 * WebSocket networking client with auto-reconnect and RTT ping measurement.
 */
export class NetworkClient {
  constructor() {
    this.ws = null;
    this.listeners = new Map();
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.reconnectDelayMs = 1500;
    this.intentionalClose = false;
    this.rttMs = null;
    this.status = 'connecting';
  }

  /**
   * Register a listener for a message type or internal event.
   * @param {string} type
   * @param {(payload: any) => void} fn
   * @returns {() => void} unsubscribe callback
   */
  on(type, fn) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    const set = this.listeners.get(type);
    set.add(fn);
    return () => set.delete(fn);
  }

  /**
   * Emit an event to registered listeners.
   * @param {string} type
   * @param {any} payload
   */
  emit(type, payload) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[NetworkClient] Listener error for "${type}":`, err);
      }
    }
  }

  /**
   * Open the WebSocket connection to /ws.
   */
  connect() {
    this.intentionalClose = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    this._setStatus(this.ws ? 'reconnecting' : 'connecting');

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.reconnectDelayMs = 1500;
      this._setStatus('connected');
      this._startPingLoop();
      this.emit('open', null);
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        console.warn('[NetworkClient] Invalid JSON frame:', err);
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'pong' && typeof msg.ts === 'number') {
        this.rttMs = Math.max(0, Date.now() - msg.ts);
        this.emit('latency', this.rttMs);
      }

      this.emit(msg.type, msg);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this._stopPingLoop();
      this.emit('close', null);
      if (!this.intentionalClose) {
        this._setStatus('reconnecting');
        this._scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // Close handler will follow and schedule reconnect.
    });
  }

  /**
   * Send a typed JSON payload if the socket is open.
   * @param {object} obj
   * @returns {boolean}
   */
  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  /**
   * Close the WebSocket cleanly without reconnecting.
   */
  disconnect() {
    this.intentionalClose = true;
    this._stopPingLoop();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  _setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.emit('connection_change', status);
  }

  _startPingLoop() {
    this._stopPingLoop();
    const sendPing = () => {
      this.send({ type: 'ping', ts: Date.now() });
    };
    sendPing();
    this.pingTimer = window.setInterval(sendPing, 2000);
  }

  _stopPingLoop() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(4000, this.reconnectDelayMs + 500);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
