// Small typed adapter for the pinned PeerJS browser distribution.
// Signaling uses PeerJS Cloud; scene data travels on the WebRTC data channel.
export interface SpectatorConnection {
  open: boolean;
  send(data: unknown): void;
  close(): void;
  on(event: 'open' | 'close', cb: () => void): void;
  on(event: 'data' | 'error', cb: (data: unknown) => void): void;
}
export interface SpectatorPeer {
  connect(id: string, options: { reliable: boolean; serialization: 'json' }): SpectatorConnection;
  destroy(): void;
  on(event: 'open', cb: (id: string) => void): void;
  on(event: 'connection', cb: (connection: SpectatorConnection) => void): void;
  on(event: 'error', cb: (error: unknown) => void): void;
  on(event: 'disconnected', cb: () => void): void;
}
type PeerConstructor = new (id?: string) => SpectatorPeer;
let loading: Promise<PeerConstructor> | undefined;
export function loadSpectatorPeer(): Promise<PeerConstructor> {
  if (loading) return loading;
  loading = new Promise<PeerConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
    script.async = true;
    const timeout = window.setTimeout(() => { script.remove(); reject(new Error('Tempo limite do serviço de conexão.')); }, 12000);
    script.onload = () => {
      window.clearTimeout(timeout);
      const ctor = (window as Window & { Peer?: PeerConstructor }).Peer;
      if (ctor) resolve(ctor); else reject(new Error('PeerJS indisponível.'));
    };
    script.onerror = () => { window.clearTimeout(timeout); script.remove(); reject(new Error('Falha ao carregar o serviço de conexão.')); };
    document.head.appendChild(script);
  }).catch(error => { loading = undefined; throw error; });
  return loading;
}
export const ROOM_CODE_LENGTH = 6;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function normalizeRoomCode(code: string): string {
  return code.toUpperCase().split('').filter(c => ROOM_ALPHABET.includes(c)).join('').slice(0, ROOM_CODE_LENGTH);
}
export function newRoomCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH)), b => ROOM_ALPHABET[b & 31]).join('');
}
export const roomPeerId = (code: string) => 'gpbr-mb6-' + code.trim().toLowerCase();
