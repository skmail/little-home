import * as THREE from 'three';
import { standardMaterial } from '../../../look/material';
import { takeSculpt } from '../../sculptBake';
import type { ProceduralTextureSet } from '../../textures';
import type { Sculpt } from '../shared';
import { addGrandfatherEyesAndSpectacles, enhanceGrandfatherHeadMaterial } from './face';
import { createGrandfatherFabricMaterials } from './cloth';
import { addGrandfatherBootsAndBelt, buildTailoredTrousersGroup } from './legs';
import { addSeatedGrandfatherUpperBodyAndScarf } from './upperBody';

/**
 * Handcrafted storybook miniature grandfather relaxing in a bentwood Windsor rocking chair!
 * 100% continuous organic 3D SDF Surface-Nets sculpting (ZERO primitive spheres or disjointed joints!):
 *   1. High-res Head SDF ([38×42×38]): carved orbital sockets, warm eyes, grandfather nose, rosy cheeks,
 *      ears, bushy silver brows, sweeping walrus mustache & grooved wispy beard.
 *   2. Draped Tweed Flat Cap SDF ([32×20×34]): organic curved newsboy crown + stitched peak visor.
 *   3. Seamless Upper Body SDF ([44×44×40]): smoothly smin-blended sloping shoulders, wool cardigan
 *      with woven cloth folds, linen V-neck, draped knit scarf, curved sleeves & sculpted fingers
 *      resting naturally on the armrest (left) and cradling a carved briar smoking pipe (right).
 *   4. Seamless Lower Body SDF ([36×36×36]): relaxed asymmetrical bent tweed legs & leather boots.
 */
interface VillagerRig {
  group: THREE.Group;
  headGroup: THREE.Group;
  upperLids: THREE.Object3D[];
  pipeEmberMat: THREE.MeshStandardMaterial;
  /** The glowing tobacco in the pipe bowl: pipe smoke starts here. */
  pipeEmber: THREE.Mesh;
}

export function buildSeatedGrandfather(
  _textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  sculpt: Sculpt
): VillagerRig {
  const g = new THREE.Group();
  g.name = 'seatedVillager';

  const fab = createGrandfatherFabricMaterials(track);
  const sculptedHeadMat = enhanceGrandfatherHeadMaterial(
    track(new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.01,
    }))
  );
  const matBrass = track(standardMaterial('grandfather.brass'));
  const matPipe = track(new THREE.MeshStandardMaterial({ color: 0x3b1f12, roughness: 0.40, metalness: 0.05 }));
  const matPipeEmber = track(new THREE.MeshStandardMaterial({
    color: 0x552208,
    emissive: new THREE.Color(0xff5a18),
    emissiveIntensity: 1.4,
    roughness: 0.8,
  }));

  // 1. Tailored Herringbone Tweed Seated Trousers (with crisp pressed creases & folded turn-up cuffs!) + Cobbled Boots!
  const trousersGroup = buildTailoredTrousersGroup(fab, track, true);
  g.add(trousersGroup);
  addGrandfatherBootsAndBelt(
    g,
    fab,
    matBrass,
    track,
    true,
    [
      { x: -0.053, y: 0.070, z: 0.136, yaw: -0.05 },
      { x:  0.049, y: 0.068, z: 0.123, yaw:  0.06 },
    ],
    false
  );

  // 2. Proper Humanoid Lofted Cardigan Torso, Set-In Sleeves, Plush 3D Wrapped Scarf, Articulated Hands & Briarwood Pipe!
  const pipeEmber = addSeatedGrandfatherUpperBodyAndScarf(g, fab, matPipe, matPipeEmber, track);

  // 3. Sculpted High-Res Head SDF + Sculpted Tweed Flat Cap SDF + Brass Reading Spectacles (adult humanoid scale 0.84!)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.412, -0.036);
  headGroup.scale.setScalar(0.84);

  const headMesh = new THREE.Mesh(track(sculpt({ type: 'grandfatherHead' })), sculptedHeadMat);
  headMesh.name = 'villagerHeadSDF';
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  const capMesh = new THREE.Mesh(track(sculpt({ type: 'grandfatherCap' })), fab.capTweedMat);
  capMesh.name = 'villagerCapSDF';
  capMesh.position.set(0, 0.090, 0.004);
  capMesh.rotation.set(-0.14, 0.06, -0.05);
  capMesh.castShadow = true;
  capMesh.receiveShadow = true;
  headGroup.add(capMesh);

  // Glossy painted storybook eyes, warm blinking eyelids & brass reading spectacles!
  const upperLids = addGrandfatherEyesAndSpectacles(headGroup, matBrass, track);

  g.add(headGroup);

  return { group: g, headGroup, upperLids, pipeEmberMat: matPipeEmber, pipeEmber };
}

/**
 * Builds our iconic handcrafted Grandfather seated as the Steam Locomotive Engineer!
 * Shares his exact sculpted bearded face, brass reading spectacles, tweed flat cap, crimson knit scarf
 * & glowing briar pipe (tucked merrily in the corner of his mouth so both hands can drive the train!).
 */
export function buildTrainEngineerGrandfather(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): VillagerRig {
  const g = new THREE.Group();
  g.name = 'trainEngineerGrandfather';

  const fab = createGrandfatherFabricMaterials(track);
  const woolBump = track(textures.rockBump.clone());
  woolBump.wrapS = THREE.RepeatWrapping;
  woolBump.wrapT = THREE.RepeatWrapping;
  woolBump.repeat.set(5, 5);
  woolBump.needsUpdate = true;

  const sculptedClothMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: woolBump,
    bumpScale: 0.008,
    roughness: 0.88,
    metalness: 0.01,
  }));
  const sculptedHeadMat = enhanceGrandfatherHeadMaterial(
    track(new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.01,
    }))
  );
  const matBrass = track(standardMaterial('engineer.brass'));
  const matPipe = track(new THREE.MeshStandardMaterial({ color: 0x3b1f12, roughness: 0.40, metalness: 0.05 }));
  const matPipeEmber = track(new THREE.MeshStandardMaterial({
    color: 0x552208,
    emissive: new THREE.Color(0xff5a18),
    emissiveIntensity: 1.5,
    roughness: 0.8,
  }));

  // 1. Seated herringbone tweed trousers & cobbled boots planted on the locomotive cab deck
  const lowerMesh = new THREE.Mesh(track(takeSculpt({ type: 'engineerLowerBody' })), fab.tweedMat);
  lowerMesh.name = 'engineerLowerBodySDF';
  lowerMesh.castShadow = false;
  lowerMesh.receiveShadow = true;
  g.add(lowerMesh);
  addGrandfatherBootsAndBelt(g, fab, matBrass, track, false);

  // 2. Driving-pose cardigan upper body (outer arm on open windowsill, inner hand gripping brass throttle!)
  const upperMesh = new THREE.Mesh(track(takeSculpt({ type: 'engineerUpperBody' })), sculptedClothMat);
  upperMesh.name = 'engineerUpperBodySDF';
  upperMesh.castShadow = false;
  upperMesh.receiveShadow = true;
  g.add(upperMesh);

  // 3. Iconic High-Res Sculpted Bearded Head + Tweed Flat Cap + Brass Spectacles + Briar Pipe in Mouth!
  const headGroup = new THREE.Group();
  headGroup.position.set(0.006, 0.400, -0.032);

  const headMesh = new THREE.Mesh(track(takeSculpt({ type: 'grandfatherHead' })), sculptedHeadMat);
  headMesh.name = 'engineerHeadSDF';
  headMesh.castShadow = false;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  const capMesh = new THREE.Mesh(track(takeSculpt({ type: 'grandfatherCap' })), fab.capTweedMat);
  capMesh.name = 'engineerCapSDF';
  capMesh.position.set(0, 0.090, 0.004);
  capMesh.rotation.set(-0.12, 0.06, -0.04);
  headGroup.add(capMesh);

  // Glossy painted storybook eyes, warm eyelids & brass reading spectacles!
  const upperLids = addGrandfatherEyesAndSpectacles(headGroup, matBrass, track);

  // Carved briarwood smoking pipe held jauntily in the corner of his smiling bearded mouth!
  const pipeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.010, 0.036, 0.046),
    new THREE.Vector3(0.022, 0.030, 0.066),
    new THREE.Vector3(0.032, 0.024, 0.086),
    new THREE.Vector3(0.035, 0.030, 0.095),
  ]);
  const pipeStem = new THREE.Mesh(track(new THREE.TubeGeometry(pipeCurve, 10, 0.0028, 6, false)), matPipe);
  headGroup.add(pipeStem);
  const bowlProfile = [
    new THREE.Vector2(0.001, -0.0095),
    new THREE.Vector2(0.0068, -0.0085),
    new THREE.Vector2(0.0092, -0.002),
    new THREE.Vector2(0.0088,  0.0095),
    new THREE.Vector2(0.0062,  0.0095),
    new THREE.Vector2(0.0060,  0.005),
    new THREE.Vector2(0.001,   0.005),
  ];
  const pipeBowl = new THREE.Mesh(track(new THREE.LatheGeometry(bowlProfile, 12)), matPipe);
  pipeBowl.position.set(0.035, 0.039, 0.096);
  pipeBowl.rotation.set(0.14, 0, -0.10);
  headGroup.add(pipeBowl);
  const emberGeo = track(new THREE.CircleGeometry(0.0058, 10));
  emberGeo.rotateX(-Math.PI / 2 + 0.14);
  const pipeEmber = new THREE.Mesh(emberGeo, matPipeEmber);
  pipeEmber.position.set(0.035, 0.046, 0.097);
  headGroup.add(pipeEmber);

  g.add(headGroup);

  return { group: g, headGroup, upperLids, pipeEmberMat: matPipeEmber, pipeEmber };
}
