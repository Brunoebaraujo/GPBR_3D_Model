import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Group, Object3D, Quaternion, Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { initialLab, type Lab } from '../utils/mb6Assembly';
import { loadSpectatorPeer, newRoomCode, roomPeerId, normalizeRoomCode, ROOM_CODE_LENGTH, type SpectatorConnection } from '../utils/spectatorPeer';
import { AssemblyEnvironment } from './AssemblyEnvironment';
import { Crate } from './MB6Parts';
import { FillingSimulation } from './FillingSimulation';

type Vec = [number, number, number];
type Quat = [number, number, number, number];
type Transform = { p: Vec; q: Quat; visible: boolean };
export type FillSample = { travel: number; volume: number; screw: number; hoseRetracted: boolean };
type Snapshot = { version: 1; lab: Lab; head: Transform; hands: Transform[]; parts: Record<string, Transform>; fill?: FillSample };
const noop = () => {};
const worldP = new Vector3(), worldQ = new Quaternion();
function transform(o: Object3D, world = false): Transform {
  return { p: (world ? o.getWorldPosition(worldP) : o.position).toArray(), q: (world ? o.getWorldQuaternion(worldQ) : o.quaternion).toArray(), visible: o.visible };
}
function partKey(o: Object3D): string | undefined {
  if (!o.userData) return undefined;
  if (typeof o.userData.xrBoxId === 'number') return 'box:' + o.userData.xrBoxId;
  const wall = o.userData.xrWall;
  if (wall) return 'wall:' + wall.boxId + ':' + wall.index;
  if (typeof o.userData.spectatorPart === 'string') return o.userData.spectatorPart;
  if (o.name === 'mb6-filling-hand-cap') return o.name;
  return undefined;
}
function validTransform(value: unknown): value is Transform {
  if (!value || typeof value !== 'object') return false;
  const t = value as Transform;
  return Array.isArray(t.p) && t.p.length === 3 && t.p.every(Number.isFinite)
    && Array.isArray(t.q) && t.q.length === 4 && t.q.every(Number.isFinite) && typeof t.visible === 'boolean';
}
function validSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object') return false;
  const s = value as Snapshot;
  return s.version === 1 && !!s.lab && Array.isArray(s.lab.boxes) && s.lab.boxes.length >= 1 && s.lab.boxes.length <= 2
    && s.lab.boxes.every(b => !!b && Number.isInteger(b.id) && b.pose && Object.values(b.pose).every(Number.isFinite)
      && [b.walls,b.locks,b.bolts,b.leverRaised].every(a => Array.isArray(a) && a.length === 4 && a.every(v => typeof v === 'boolean')))
    && validTransform(s.head) && Array.isArray(s.hands) && s.hands.length === 2 && s.hands.every(validTransform)
    && !!s.parts && typeof s.parts === 'object' && Object.keys(s.parts).length < 40 && Object.values(s.parts).every(validTransform)
    && (!s.fill || [s.fill.travel,s.fill.volume,s.fill.screw].every(Number.isFinite));
}
// eslint-disable-next-line react-refresh/only-export-components -- co-located host hook for the spectator feature
export function useSpectatorHost(enabled: boolean) {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const connections = useRef(new Set<SpectatorConnection>());
  useEffect(() => {
    if (!enabled) { setCode(''); setStatus(''); return; }
    let cancelled = false;
    let cleanup = noop;
    const room = newRoomCode();
    setCode(room); setStatus('Preparando transmissão…');
    void loadSpectatorPeer().then(Peer => {
      if (cancelled) return;
      const peer = new Peer(roomPeerId(room));
      cleanup = () => { connections.current.forEach(c => c.close()); connections.current.clear(); peer.destroy(); };
      peer.on('open', () => { if (!cancelled) setStatus('Pronto · compartilhe o código com o notebook'); });
      peer.on('connection', conn => {
        if (cancelled || connections.current.size >= 4) { conn.close(); return; }
        connections.current.add(conn);
        conn.on('open', () => { if (!cancelled) setStatus('Espectador conectado'); });
        conn.on('close', () => { connections.current.delete(conn); if (!cancelled) setStatus(connections.current.size ? 'Espectador conectado' : 'Aguardando espectador'); });
        conn.on('error', () => { connections.current.delete(conn); conn.close(); });
      });
      peer.on('error', () => { if (!cancelled) setStatus('Falha na conexão · desative e reative a transmissão'); });
      peer.on('disconnected', () => { if (!cancelled) setStatus('Serviço desconectado · reative a transmissão se necessário'); });
    }).catch(() => { if (!cancelled) setStatus('Serviço de pareamento indisponível'); });
    return () => { cancelled = true; cleanup(); };
  }, [enabled]);
  return { code, status, connections };
}
export function SpectatorBroadcast({ lab, enabled, connections }: { lab: Lab; enabled: boolean; connections: MutableRefObject<Set<SpectatorConnection>> }) {
  const { gl, scene } = useThree();
  const elapsed = useRef(0);
  useFrame((_, dt) => {
    if (!enabled || !gl.xr.isPresenting || !connections.current.size) return;
    elapsed.current += dt;
    if (elapsed.current < 1 / 15) return;
    elapsed.current = 0;
    const parts: Record<string, Transform> = {};
    // Decorative warehouse crates also carry XR metadata (IDs 100+).
    // Only transmit objects belonging to the active laboratory.
    const ids = new Set(lab.boxes.map(box => box.id));
    scene.traverse(o => {
      const key = partKey(o);
      if (!key) return;
      const id = key.split(':')[1];
      if (id !== undefined && !ids.has(Number(id))) return;
      parts[key] = transform(o);
    });
    const head = transform(gl.xr.getCamera(), true);
    const hands = [0,1].map(i => {
      const grip = gl.xr.getControllerGrip(i);
      return { ...transform(grip, true), visible: grip.visible && grip.children.some(child => child.visible) };
    });
    const fill = scene.getObjectByName('mb6-filling-nozzle')?.userData?.spectatorFill as FillSample | undefined;
    const packet: Snapshot = { version: 1, lab, head, hands, parts, fill };
    connections.current.forEach(conn => { if (conn.open) { try { conn.send(packet); } catch { conn.close(); } } });
  });
  return null;
}
function Mirror({ packet, head, hands, cameraMode }: { packet: MutableRefObject<Snapshot | null>; head: MutableRefObject<Group | null>; hands: MutableRefObject<(Group | null)[]>; cameraMode: 'free' | 'follow' }) {
  const { scene, gl, camera, controls } = useThree();
  const target = useRef(new Vector3());
  // Render after normal crate animation, so held walls and intermediate poses are authoritative.
  useFrame(() => {
    const s = packet.current;
    if (s) {
      const apply = (o: Object3D, t: Transform) => { o.position.fromArray(t.p); o.quaternion.fromArray(t.q); o.visible = t.visible; };
      if (head.current) apply(head.current, s.head);
      hands.current.forEach((o,i) => { if (o) apply(o,s.hands[i]); });
      scene.traverse(o => { const key = partKey(o); if (key && s.parts[key]) apply(o,s.parts[key]); });
      if (cameraMode === 'follow' && controls) {
        const orbit = controls as OrbitControlsImpl;
        target.current.fromArray(s.head.p);
        target.current.y = Math.max(.8,target.current.y - .55);
        const delta = target.current.clone().sub(orbit.target);
        orbit.target.addScaledVector(delta,.12); camera.position.addScaledVector(delta,.12); orbit.update();
      }
    }
    gl.render(scene,camera);
  }, 1);
  return null;
}
export function SpectatorView({ onExit }: { onExit: () => void }) {
  const [code,setCode] = useState('');
  const [joined,setJoined] = useState('');
  const [status,setStatus] = useState('Digite o código exibido no dispositivo VR.');
  const [lab,setLab] = useState(initialLab);
  const [stats,setStats] = useState({ received: 0, rejected: 0 });
  const [cameraMode,setCameraMode] = useState<'free'|'follow'>('free');
  const [cameraRevision,setCameraRevision] = useState(0);
  const packet = useRef<Snapshot | null>(null);
  const fill = useRef<FillSample | undefined>(undefined);
  const head = useRef<Group>(null);
  const hands = useRef<(Group | null)[]>([]);
  useEffect(() => {
    if (!joined) return;
    let cancelled = false, cleanup = noop, last = 0, signature = '', received = 0, rejected = 0, connectedAt = 0;
    packet.current = null; fill.current = undefined; setLab(initialLab()); setStats({received:0,rejected:0}); setStatus('Conectando…');
    const timer = window.setInterval(() => {
      setStats({received,rejected});
      if (last && Date.now() - last > 3000) setStatus('Sem atualização · aguardando VR');
      else if (!last && connectedAt && Date.now() - connectedAt > 5000) setStatus(rejected ? 'Dados recebidos, mas inválidos' : 'Conectado · nenhum quadro VR recebido');
    },1000);
    void loadSpectatorPeer().then(Peer => {
      if (cancelled) return;
      const peer = new Peer();
      cleanup = () => peer.destroy();
      peer.on('open', () => {
        if (cancelled) return;
        const conn = peer.connect(roomPeerId(joined), { reliable: false, serialization: 'json' });
        conn.on('open', () => { if (!cancelled) { connectedAt = Date.now(); setStatus('Conectado · aguardando jogador entrar em VR'); } });
        conn.on('data', data => {
          if (cancelled) return;
          if (!validSnapshot(data)) { rejected++; return; }
          received++;
          const wasStale = !last || Date.now() - last > 3000;
          last = Date.now(); packet.current = data; fill.current = data.fill;
          const next = JSON.stringify(data.lab);
          if (next !== signature) { signature = next; setLab(data.lab); }
          if (wasStale) setStatus('AO VIVO · somente leitura');
        });
        conn.on('close', () => { if (!cancelled) { last = 0; connectedAt = 0; setStatus('Desconectado · reconecte pelo código'); } });
        conn.on('error', () => { if (!cancelled) setStatus('Falha no canal de dados'); });
      });
      peer.on('error', () => { if (!cancelled) setStatus('Falha de pareamento · confira o código e a rede'); });
      peer.on('disconnected', () => { if (!cancelled) setStatus('Serviço de pareamento desconectado'); });
    }).catch(() => { if (!cancelled) setStatus('Serviço de pareamento indisponível'); });
    return () => { cancelled = true; window.clearInterval(timer); cleanup(); packet.current = null; fill.current = undefined; };
  },[joined]);
  const interaction = { enabled: false, busy: noop, hint: noop };
  return <main className="vr-lab">
    <aside className="vr-panel">
      <p className="vr-eyebrow">LOAD STUDIO · AO VIVO</p><h1>Modo espectador</h1>
      <button onClick={onExit}>Voltar ao Desktop</button>
      <p>Ative a transmissão no dispositivo VR antes de entrar no ambiente e informe aqui o código.</p>
      <label>Código da sessão<input style={{width:'100%'}} value={code} maxLength={ROOM_CODE_LENGTH} onChange={e=>setCode(normalizeRoomCode(e.target.value))} disabled={!!joined}/></label>
      <button className="vr-primary" disabled={!joined && code.length !== ROOM_CODE_LENGTH} onClick={()=>{if(joined){setJoined('');setStatus('Desconectado');}else setJoined(code);}}>{joined?'Desconectar':'Conectar'}</button>
      <p role="status">{status}</p>
      <p>Quadros recebidos: {stats.received} · rejeitados: {stats.rejected}</p>
      <h2>Câmera independente</h2>
      <div className="vr-tools"><button aria-pressed={cameraMode==='free'} onClick={()=>setCameraMode('free')}>Livre</button><button aria-pressed={cameraMode==='follow'} onClick={()=>setCameraMode('follow')}>Seguir jogador</button><button onClick={()=>{setCameraMode('free');setCameraRevision(n=>n+1);}}>Visão geral</button></div>
      <p>Arraste para girar, botão direito para deslocar e roda do mouse para aproximar. Nenhum comando altera a sessão VR.</p>
      <p>{lab.message}</p>
    </aside>
    <section className="vr-stage" aria-label="Espectador 3D"><Canvas key={cameraRevision} camera={{position:[3.4,2.9,5.3],fov:48}}>
      <color attach="background" args={['#101e2a']}/><ambientLight intensity={1.8}/><directionalLight position={[3,7,4]} intensity={3}/>
      <AssemblyEnvironment presenting={false} revision={0}/>
      <OrbitControls makeDefault target={[0,.8,0]} maxPolarAngle={Math.PI/2-.02} minDistance={.5} maxDistance={15}/>
      {lab.boxes.map(b=><Crate key={b.id} box={b} selected={false} tool="assemble" dispatch={noop} onPose={(_,p)=>p} interaction={interaction}/>)}
      <FillingSimulation lab={lab} dispatch={noop} walking={false} spectatorFill={fill}/>
      <group ref={head} visible={false}><mesh><boxGeometry args={[.19,.13,.20]}/><meshStandardMaterial color="#263846"/></mesh><mesh position={[0,0,-.105]}><boxGeometry args={[.20,.10,.025]}/><meshStandardMaterial color="#21a9e0"/></mesh></group>
      {[0,1].map(i=><group key={i} ref={o=>{hands.current[i]=o;}} visible={false}><mesh><capsuleGeometry args={[.045,.08,4,8]}/><meshStandardMaterial color="#e1b48d"/></mesh><mesh position={[0,0,-.07]}><boxGeometry args={[.05,.05,.08]}/><meshStandardMaterial color="#263846"/></mesh></group>)}
      <Mirror packet={packet} head={head} hands={hands} cameraMode={cameraMode}/>
    </Canvas></section>
  </main>;
}
