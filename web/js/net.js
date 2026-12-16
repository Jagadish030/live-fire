/* Connections. The device that creates the room (a phone or the TV) is the HOST: it runs the
   match engine and every other device connects to it.
   Real play: PeerJS (WebRTC data channel, reliable + ordered JSON).
   Test mode (?local): BroadcastChannel between tabs of one browser, same API, no network.
   The host's own player uses an in-page loopback, so the host phone plays like any other phone. */
import { PEER_PREFIX } from './rules.js';

const PEER_OPTS = { debug: 0, config: { iceServers: [
  { urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }] } };

class Link {
  constructor(pid, sendFn, closeFn) { this.pid = pid; this._send = sendFn; this._close = closeFn; this.open = true; this.onmsg = null; this.onclose = null; }
  send(m) { if (this.open) { try { this._send(m); } catch (e) { /* channel closing */ } } }
  close() { if (this._close) try { this._close(); } catch (e) { /* already closed */ } }
  _ended() { if (!this.open) return; this.open = false; this.onclose && this.onclose(); }
}

/* ------------------------------------------------------------------ host */
export function createHost({ code, local, onLink, onStatus }) {
  return local ? localHost(code, onLink, onStatus) : peerHost(code, onLink, onStatus);
}

function peerHost(code, onLink, onStatus) {
  let peer = null, gen = 0, tries = 0, dead = false;
  const status = (s) => onStatus && onStatus(s);
  function make() {
    const my = ++gen; const live = () => my === gen && !dead;
    try { peer && peer.destroy(); } catch (e) { /* ignore */ }
    status('connecting');
    peer = new window.Peer(PEER_PREFIX + code, PEER_OPTS);
    peer.on('open', () => { if (!live()) return; tries = 0; status('ready'); });
    peer.on('error', (e) => {
      if (!live()) return;
      if (e.type === 'unavailable-id') { tries++; status(tries > 4 ? 'taken' : 'connecting'); setTimeout(() => live() && make(), 3000); }
      else if (['network', 'server-error', 'socket-error', 'socket-closed', 'disconnected'].includes(e.type)) {
        status('offline'); setTimeout(() => { if (!live()) return; try { if (peer.destroyed) make(); else peer.reconnect(); } catch (x) { make(); } }, 2500);
      }
    });
    peer.on('disconnected', () => setTimeout(() => { if (!live()) return; try { if (!peer.destroyed) peer.reconnect(); } catch (e) { make(); } }, 1500));
    peer.on('connection', (c) => {
      const pid = c.metadata && typeof c.metadata.pid === 'string' ? c.metadata.pid.slice(0, 40) : null;
      if (!pid) { try { c.close(); } catch (e) { /* ignore */ } return; }
      c.on('open', () => {
        const L = new Link(pid, (m) => c.send(m), () => c.close());
        c.on('data', (d) => { if (L.onmsg && d && typeof d === 'object') L.onmsg(d); });
        c.on('close', () => L._ended());
        c.on('error', () => {});
        onLink(L);
      });
    });
  }
  make();
  return { destroy() { dead = true; try { peer && peer.destroy(); } catch (e) { /* ignore */ } } };
}

function localHost(code, onLink, onStatus) {
  const bc = new BroadcastChannel('lf-local-' + code);
  const links = new Map();
  bc.onmessage = (ev) => {
    const m = ev.data; if (!m || !m.pid || m.to) return;
    let L = links.get(m.pid);
    if (m.k === 'open') {
      if (L) L._ended();
      L = new Link(m.pid, (d) => bc.postMessage({ to: m.pid, k: 'msg', d }), () => bc.postMessage({ to: m.pid, k: 'close' }));
      links.set(m.pid, L); onLink(L);
      bc.postMessage({ to: m.pid, k: 'opened' });
    } else if (!L) { if (m.k !== 'close') bc.postMessage({ to: m.pid, k: 'close' }); }
    else if (m.k === 'msg') { L.onmsg && L.onmsg(m.d); }
    else if (m.k === 'close') { links.delete(m.pid); L._ended(); }
  };
  setTimeout(() => { onStatus && onStatus('ready'); bc.postMessage({ k: 'host-up', pid: '*' }); }, 50);
  return { destroy() { bc.close(); } };
}

/** The host's own player: a client and a host link joined back to back in this page. */
export function loopback(pid) {
  let client = null;
  const L = new Link(pid, (m) => queueMicrotask(() => client && client._recv(structuredClone(m))), () => {});
  client = {
    open: true, onMsg: null, _recv(m) { this.onMsg && this.onMsg(m); },
    send(m) { const c = structuredClone(m); queueMicrotask(() => L.onmsg && L.onmsg(c)); },
    poke() {}, close() {},
  };
  return { link: L, client };
}

/* --------------------------------------------------------------- clients */
export function createClient({ code, pid, local, onOpen, onMsg, onClose, onStatus }) {
  return local ? localClient(code, pid, onOpen, onMsg, onClose, onStatus) : peerClient(code, pid, onOpen, onMsg, onClose, onStatus);
}

function peerClient(code, pid, onOpen, onMsg, onClose, onStatus) {
  let peer = null, ch = null, isOpen = false, closed = false, timer = 0, retryT = 0;
  const status = (s) => onStatus && onStatus(s);
  function dial() {
    if (closed) return;
    status('dialing');
    try { ch && ch.close(); } catch (e) { /* ignore */ }
    ch = peer.connect(PEER_PREFIX + code, { label: 'lf', reliable: true, serialization: 'json', metadata: { pid } });
    const my = ch;
    clearTimeout(timer);
    timer = setTimeout(() => { if (!isOpen && my === ch && !closed) { status('slow'); retry(); } }, 9000);
    ch.on('open', () => { if (my !== ch) return; clearTimeout(timer); isOpen = true; status('open'); onOpen && onOpen(); });
    ch.on('data', (d) => { if (my === ch && d && typeof d === 'object') onMsg && onMsg(d); });
    ch.on('close', () => { if (my !== ch) return; const was = isOpen; isOpen = false; if (was) onClose && onClose(); retry(); });
    ch.on('error', () => {});
  }
  function retry() { if (closed) return; clearTimeout(retryT); retryT = setTimeout(() => { if (closed) return; if (!peer || peer.destroyed) start(); else if (peer.disconnected) { try { peer.reconnect(); } catch (e) { start(); } } else dial(); }, 1600); }
  function start() {
    try { peer && peer.destroy(); } catch (e) { /* ignore */ }
    status('connecting');
    peer = new window.Peer(PEER_OPTS);
    peer.on('open', dial);
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable') { status('notfound'); retry(); }
      else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) { status('offline'); retry(); }
    });
    peer.on('disconnected', () => { if (!closed) setTimeout(() => { try { if (!peer.destroyed) peer.reconnect(); } catch (e) { start(); } }, 1200); });
  }
  start();
  return {
    send(m) { if (isOpen) try { ch.send(m); } catch (e) { /* ignore */ } },
    get open() { return isOpen; },
    poke() { if (!isOpen) retry(); },
    close() { closed = true; isOpen = false; clearTimeout(retryT); clearTimeout(timer); try { peer && peer.destroy(); } catch (e) { /* ignore */ } },
  };
}

function localClient(code, pid, onOpen, onMsg, onClose, onStatus) {
  const bc = new BroadcastChannel('lf-local-' + code);
  let isOpen = false, closed = false, t = 0;
  const hello = () => { if (!closed && !isOpen) { bc.postMessage({ pid, k: 'open' }); t = setTimeout(hello, 1200); } };
  bc.onmessage = (ev) => {
    const m = ev.data; if (!m) return;
    if (m.k === 'host-up') { if (isOpen) { isOpen = false; onClose && onClose(); } clearTimeout(t); hello(); return; }
    if (m.to !== pid) return;
    if (m.k === 'opened') { clearTimeout(t); if (!isOpen) { isOpen = true; onStatus && onStatus('open'); onOpen && onOpen(); } }
    else if (m.k === 'msg') onMsg && onMsg(m.d);
    else if (m.k === 'close') { const was = isOpen; isOpen = false; if (was) onClose && onClose(); clearTimeout(t); t = setTimeout(hello, 1000); }
  };
  onStatus && onStatus('connecting');
  hello();
  addEventListener('pagehide', () => bc.postMessage({ pid, k: 'close' }));
  return {
    send(d) { if (isOpen) bc.postMessage({ pid, k: 'msg', d }); },
    get open() { return isOpen; },
    poke() {},
    close() { closed = true; bc.postMessage({ pid, k: 'close' }); bc.close(); },
  };
}

export function makeCode(chars, n = 4) { let s = ''; const b = new Uint8Array(n); crypto.getRandomValues(b); for (const x of b) s += chars[x % chars.length]; return s; }
