import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, DoubleSide, MathUtils, Vector3, type Group } from 'three';
import { MB6, type Action, type Lab } from '../utils/mb6Assembly';
import { MB6_CONTAINER } from '../data/skus';
import { WAREHOUSE } from '../utils/assemblyWarehouse';
import { PanelText, TouchButton } from './TouchButton';
import type { FillSample } from './SpectatorView';

const interior = MB6_CONTAINER.internalDimensions;
const floor = MB6.h - interior.height / 1000;
const mouth = MB6.h - .015;
const fillPort = mouth - .10;
const parked = mouth + .32;
const nozzleHeight = .14;
const sides = 64;
const rings = 8;

export type FillingGrab = {
  move: (position: Vector3) => void;
  release: () => void;
};

function linerGeometry() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(sides * rings * 3), 3));
  const indices = [];
  for (let ring = 0; ring < rings - 1; ring++) {
    for (let i = 0; i < sides; i++) {
      const a = ring * sides + i;
      const b = ring * sides + (i + 1) % sides;
      indices.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  geometry.setIndex(indices);
  return geometry;
}

function shapeLiner(geometry: BufferGeometry, fill: number, film: boolean) {
  const y = MathUtils.lerp(floor + .035, mouth - .20, fill);
  const width = MathUtils.lerp(.32, interior.width / 2000 - .011, fill);
  const depth = MathUtils.lerp(.34, interior.depth / 2000 - .011, fill);
  const shoulder = film ? MathUtils.lerp(floor + .06, y + .01, fill) : y;
  const profile = [
    [0, floor], [.88, floor], [1, floor + (y - floor) * .23],
    [1, shoulder - .008], [.94, shoulder], [.54, shoulder + (film ? .04 * fill : .006)],
    [film ? .054 / width : .12, film ? mouth - .125 : y + .012],
    [0, film ? mouth - .125 : y + .012],
  ];
  const positions = geometry.getAttribute('position');
  const exponent = MathUtils.lerp(.72, .20, fill);
  for (let i = 0; i < sides; i++) {
    const angle = i * Math.PI * 2 / sides;
    const c = Math.cos(angle), s = Math.sin(angle);
    const x = Math.sign(c) * Math.abs(c) ** exponent;
    const z = Math.sign(s) * Math.abs(s) ** exponent;
    for (let ring = 0; ring < rings; ring++) {
      const [radius, height] = profile[ring];
      const wrinkle = film && ring > 0 && ring < 7 ? Math.sin(angle * 13 + ring * 1.2) * .008 * (1 - .7 * fill) : 0;
      positions.setXYZ(ring * sides + i, x * radius * (width + wrinkle), height + wrinkle, z * radius * (depth + wrinkle));
    }
  }
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
}

const ignoreRay = () => undefined;

function Cap() {
  return <>
    <mesh><cylinderGeometry args={[.053,.056,.027,32]}/><meshStandardMaterial color="#e3ebed" roughness={.38}/></mesh>
    {Array.from({ length: 24 }, (_, i) => {
      const angle = i * Math.PI / 12;
      return <mesh key={i} position={[Math.sin(angle)*.054,0,Math.cos(angle)*.054]} rotation={[0,angle,0]}>
        <boxGeometry args={[.004,.022,.003]}/><meshStandardMaterial color="#c1d2d9"/>
      </mesh>;
    })}
  </>;
}

export function FillingSimulation({ lab, dispatch, walking, spectatorFill }: { lab: Lab; dispatch: (action: Action) => void; walking: boolean; spectatorFill?: MutableRefObject<FillSample | undefined> }) {
  const { gl, camera } = useThree();
  const stage = lab.filling;
  const { x, z } = lab.boxes[0].pose;
  const [hoseRetracted, setHoseRetracted] = useState(false);
  const nozzle = useRef<Group>(null);
  const cap = useRef<Group>(null);
  const capOffset = useMemo(() => new Vector3(), []);
  const cable = useRef<Group>(null);
  const travel = useRef(WAREHOUSE.height - .25);
  const volume = useRef(0);
  const requested = useRef(false);
  const pendingAdvance = useRef(false);
  const currentStage = useRef(stage);
  currentStage.current = stage;
  const lastShape = useRef(-1);
  const film = useMemo(() => { const g = linerGeometry(); shapeLiner(g, 0, true); return g; }, []);
  const puree = useMemo(() => { const g = linerGeometry(); shapeLiner(g, 0, false); return g; }, []);
  useEffect(() => () => { film.dispose(); puree.dispose(); }, [film, puree]);
  useEffect(() => { requested.current = false; pendingAdvance.current = false; screw.current = -1; setHoseRetracted(false); }, [stage]);

  const advance = () => {
    if (currentStage.current !== stage || requested.current) return;
    requested.current = true;
    if (gl.xr.isPresenting) pendingAdvance.current = true;
    else dispatch({ type: 'advance-filling' });
  };
  const screw = useRef(-1);
  const screwCap = useRef<Group>(null);
  const grabNozzle = (start: Vector3): FillingGrab => ({
    move: position => {
      if (currentStage.current !== stage) return;
      const dy = position.y - start.y;
      if (stage === 'connect') {
        travel.current = MathUtils.clamp(parked + dy, fillPort + .038, parked + .10);
        if (travel.current <= fillPort + .058) advance();
      } else if (stage === 'full') {
        travel.current = MathUtils.clamp(fillPort + .038 + dy, fillPort + .038, parked);
        if (travel.current >= fillPort + .22) advance();
      }
    },
    release: () => {
      if (currentStage.current === stage && !requested.current) travel.current = stage === 'connect' ? parked : fillPort + .038;
    },
  });
  const startScrew = () => { if (!spectatorFill && stage === 'cap' && hoseRetracted && screw.current < 0 && !requested.current) screw.current = 0; };
  const canGrab = stage === 'connect' || stage === 'full';
  const visible = !!stage && stage !== 'assembly';

  useFrame((_, delta) => {
    if (!visible) { travel.current = WAREHOUSE.height - .25; volume.current = 0; lastShape.current = -1; return; }
    if (spectatorFill) {
      const sample = spectatorFill.current;
      if (!sample) return;
      travel.current = sample.travel; volume.current = sample.volume;
      if (nozzle.current) nozzle.current.position.y = sample.travel;
      if (cable.current) {
        cable.current.position.y = sample.travel + nozzleHeight - .015;
        cable.current.scale.y = Math.max(.02, WAREHOUSE.height - cable.current.position.y);
      }
      if (screwCap.current) {
        screwCap.current.visible = sample.screw >= 0;
        screwCap.current.position.y = .034 + .085 * (1 - Math.max(0,sample.screw));
        screwCap.current.rotation.y = Math.max(0,sample.screw) * Math.PI * 4;
      }
      if (lastShape.current !== sample.volume) {
        shapeLiner(film, sample.volume, true); shapeLiner(puree, sample.volume, false); lastShape.current = sample.volume;
      }
      if (hoseRetracted !== sample.hoseRetracted) setHoseRetracted(sample.hoseRetracted);
      return;
    }
    if (pendingAdvance.current) {
      pendingAdvance.current = false;
      // Commit outside the XR animation callback; avoid mutating scene during input traversal.
      queueMicrotask(() => { if (currentStage.current === stage) dispatch({ type: 'advance-filling' }); });
    }
    const dt = Math.min(delta, .05);
    if (stage === 'lowering') {
      travel.current = Math.max(parked, travel.current - dt * 3);
      if (travel.current === parked) advance();
    }
    if (stage === 'filling') {
      travel.current = fillPort + .038;
      volume.current = Math.min(1, volume.current + dt / 7);
      if (volume.current === 1) advance();
    }
    if (stage === 'cap' && !gl.xr.isPresenting && cap.current) {
      cap.current.visible = true;
      cap.current.position.copy(camera.localToWorld(capOffset.set(.27, -.20, -.7)));
      cap.current.quaternion.copy(camera.quaternion);
    }
    if (stage === 'cap') {
      travel.current = Math.min(parked, travel.current + dt * 3);
      if (travel.current >= parked - .001 && !hoseRetracted) setHoseRetracted(true);
    }
    if (stage === 'cap' && screw.current >= 0 && screwCap.current) {
      screw.current = Math.min(1, screw.current + dt / .8);
      screwCap.current.visible = true;
      screwCap.current.position.y = .034 + .085 * (1 - screw.current);
      screwCap.current.rotation.y = screw.current * Math.PI * 4;
      if (cap.current) { cap.current.visible = false; cap.current.userData.screwing = true; }
      if (screw.current === 1) advance();
    }
    if (stage === 'sealed') travel.current = Math.min(WAREHOUSE.height - .25, travel.current + dt * 3);
    if (nozzle.current) {
      nozzle.current.position.y = travel.current;
      // R3F replaces userData as the nozzle switches from grab to filling.
      // Keep metadata defined even when the nozzle is no longer interactive.
      const data = nozzle.current.userData ?? (nozzle.current.userData = {});
      data.spectatorFill = { travel: travel.current, volume: volume.current, screw: screw.current, hoseRetracted };
    }
    if (cable.current) {
      cable.current.position.y = travel.current + nozzleHeight - .015;
      cable.current.scale.y = Math.max(.02, WAREHOUSE.height - cable.current.position.y);
    }
    if (lastShape.current < 0 || volume.current === 1 && lastShape.current !== 1 || volume.current - lastShape.current >= 1 / 140) {
      shapeLiner(film, volume.current, true);
      shapeLiner(puree, volume.current, false);
      lastShape.current = volume.current;
    }
  });

  return <>
    <group position={[1.45,0,2.35]} rotation={[0,-Math.PI / 3,0]}>
      <mesh position={[0,.045,0]}><boxGeometry args={[.74,.09,.52]}/><meshStandardMaterial color="#142532" metalness={.45}/></mesh>
      <mesh position={[0,.56,-.07]}><boxGeometry args={[.28,1.05,.27]}/><meshStandardMaterial color="#294656" metalness={.45}/></mesh>
      <group position={[0,1.14,0]} rotation={[-.24,0,0]}>
        <mesh position={[0,0,-.065]}><boxGeometry args={[.76,.44,.13]}/><meshStandardMaterial color="#203947" metalness={.45}/></mesh>
        <PanelText text="ENVASE MB6" width={.65} height={.08} position={[0,.125,.006]}/>
        <TouchButton walkable text={stage === 'sealed' ? 'SIMULAR NOVAMENTE' : 'SIMULAR ENVASE'} width={.64} position={[0,-.04,.04]}
          disabled={!!spectatorFill || (!!stage && stage !== 'sealed')} onPress={() => dispatch({ type:'start-filling' })}/>
      </group>
    </group>
    {stage && <group position={[x,1.75,z-.8]}>
      <PanelText text={lab.message} width={1.55} height={.13}/>
    </group>}
    {visible && <group position={[x,0,z]}>
      <mesh geometry={film} frustumCulled={false} raycast={ignoreRay} renderOrder={2}>
        <meshStandardMaterial color="#e1eef3" transparent opacity={.31} roughness={.24} metalness={.08} depthWrite={false} side={DoubleSide}/>
      </mesh>
      <mesh visible={stage !== 'lowering' && stage !== 'connect'} geometry={puree} frustumCulled={false} raycast={ignoreRay}>
        <meshStandardMaterial color="#ab2517" roughness={.43} side={DoubleSide}/>
      </mesh>
      <group name="mb6-filling-port" position={[0,fillPort,0]} userData={stage === 'cap' && hoseRetracted ? {
        activate: startScrew,
        desktopGesture: { hint:'Mire no bocal e solte o botão esquerdo para colocar a tampa.', hover:()=>undefined, finish:advance },
      } : {}} onClick={event => {
        if (stage !== 'cap' || !hoseRetracted || walking || gl.xr.isPresenting) return;
        event.stopPropagation();
        advance();
      }}>
        {stage === 'cap' && hoseRetracted && <mesh position={[0,.02,0]}><sphereGeometry args={[.12,16,12]}/><meshBasicMaterial visible={false}/></mesh>}
        <mesh position={[0,-.016,0]}><cylinderGeometry args={[.068,.074,.02,36]}/><meshStandardMaterial color="#007fcc" roughness={.33}/></mesh>
        <mesh><cylinderGeometry args={[.045,.05,.04,36,1,true]}/><meshStandardMaterial color="#008bdc" side={DoubleSide}/></mesh>
        <mesh rotation={[-Math.PI/2,0,0]} position={[0,.021,0]}><ringGeometry args={[.034,.045,36]}/><meshStandardMaterial color="#45adfc" side={DoubleSide}/></mesh>
        {stage === 'cap' && <group ref={screwCap} visible={false} position={[0,.119,0]}><Cap/></group>}
        {stage === 'sealed' && <group position={[0,.034,0]}><Cap/></group>}
      </group>
      <group ref={cable}>
        <mesh position={[0,.5,0]} raycast={ignoreRay}><cylinderGeometry args={[.028,.028,1,20]}/><meshStandardMaterial color="#34414a" roughness={.49} metalness={.45}/></mesh>
      </group>
      <group name="mb6-filling-nozzle" ref={nozzle} position={[0,WAREHOUSE.height-.25,0]} userData={canGrab ? {
        xrFillingGrab: grabNozzle,
        desktopGesture: {
          hint:stage === 'connect' ? 'Segure o terminal e mova o mouse para baixo.' : 'Segure o terminal e mova o mouse para cima.',
          hover:()=>undefined,
          finish:(_dx: number, dy: number) => { if (stage === 'connect' ? dy > 12 : dy < -12) advance(); },
        },
      } : {}} onClick={event => {
        if (!canGrab || walking || gl.xr.isPresenting) return;
        event.stopPropagation();
        advance();
      }}>
        <mesh position={[0,.07,0]}><cylinderGeometry args={[.034,.032,nozzleHeight,32]}/><meshStandardMaterial color="#8a9ca4" metalness={.68} roughness={.26}/></mesh>
        {[.013,.041,.075,.108,.135].map(y => <mesh key={y} position={[0,y,0]} rotation={[Math.PI/2,0,0]}>
          <torusGeometry args={[.034,.006,8,24]}/><meshStandardMaterial color="#c6d3dd" metalness={.52} roughness={.28}/>
        </mesh>)}
      </group>
    </group>}
    {stage === 'cap' && hoseRetracted && <group name="mb6-filling-hand-cap" ref={cap} visible={false} userData={{ xrIgnoreRay: true }}><Cap/></group>}
  </>;
}
