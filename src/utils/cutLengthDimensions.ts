import * as THREE from "three";
import crimpBySize from "../data/crimpDimensionsBySize.json";
import crimpByFamily from "../data/crimpDimensionsByFamily.json";
import seatDims from "../data/seatDimensions.json";
import type { DimensionLayout, DimensionLine } from "./dimensionUtils";

/**
 * Tip -> cut length and seat -> cut length dimensions, shown for every fitting.
 * Same data and rules as the BMRS configurator (see BMRS-FE/dimension-logic.md):
 *   - the fitting lies along local X; the Crimp (or Socket / PressLock) mesh is at the hose end
 *   - cut  = hose end of the crimp + cutToHoseShowing (mm)
 *   - seat = cut + seat distance (mm)
 *   - tip  = far end of the fitting (filter accessory ignored)
 * Scene units are metres; labels are shown in mm.
 */

export const CUT_BLACK = "#111111";

const MM = 0.001;
const crimpTable = crimpBySize as Record<string, { cutToHoseShowing: number }>;
const familyTable = crimpByFamily as unknown as Record<
  string,
  Record<string, { cutToHoseShowing: number }>
>;
const seatTable = seatDims as Record<string, number>;

const isFilterAccessory = (name: string) => {
  const n = name.toLowerCase();
  return n === "filternut" || n === "filterscreen";
};

const cutDistanceMm = (modelId: string): number | undefined => {
  const m = modelId.match(/^([A-Z]+)-(\d{2})/);
  if (!m) return undefined;
  const [, family, size] = m;
  return family === "AC"
    ? crimpTable[size]?.cutToHoseShowing
    : familyTable[family]?.[size]?.cutToHoseShowing;
};

/** Model id = a node named like the part (seat sheet key), else the supplied fallback. */
const resolveModelId = (scene: THREE.Object3D, fallback?: string | null) => {
  const names: string[] = [];
  scene.traverse((o) => o.name && names.push(o.name));
  return (
    names.find((n) => n in seatTable) ??
    (fallback && (fallback in seatTable || cutDistanceMm(fallback) !== undefined)
      ? fallback
      : undefined) ??
    names.find((n) => /^[A-Z]{2,4}-\d{2}/.test(n))
  );
};

export function buildCutLengthLayouts(
  scene: THREE.Object3D,
  fallbackId?: string | null,
  firstRowClearance = 0
): DimensionLayout[] {
  scene.updateMatrixWorld(true);

  const meshes: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !isFilterAccessory(o.name)) meshes.push(o as THREE.Mesh);
  });
  const crimp =
    meshes.find((m) => /^Crimp[._]?\d*$/.test(m.name)) ??
    meshes.find((m) => /^(Socket|PressLock)[._]?\d*$/.test(m.name));
  if (!crimp) return [];

  const modelId = resolveModelId(scene, fallbackId);
  if (!modelId) return [];
  const cutMm = cutDistanceMm(modelId);
  if (cutMm === undefined) return [];
  const seatMm = seatTable[modelId];

  const boxOf = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o);
  const crimpBox = boxOf(crimp);
  const all = new THREE.Box3();
  const others = new THREE.Box3();
  for (const m of meshes) {
    const b = boxOf(m);
    all.union(b);
    if (m !== crimp) others.union(b);
  }
  const crimpCenter = crimpBox.getCenter(new THREE.Vector3());
  const ref = others.isEmpty() ? all : others;
  const toward = Math.sign(ref.getCenter(new THREE.Vector3()).x - crimpCenter.x) || -1;
  const hoseEndX = toward > 0 ? crimpBox.min.x : crimpBox.max.x;
  const z = all.getCenter(new THREE.Vector3()).z;

  const xCut = hoseEndX + toward * cutMm * MM;
  const xSeat = seatMm !== undefined ? hoseEndX + toward * (cutMm + seatMm) * MM : undefined;
  const xTip = toward > 0 ? all.max.x : all.min.x;

  // Height of the fitting surface at x, so extension lines start on the part.
  const ray = new THREE.Raycaster();
  const surfaceY = (x: number) => {
    for (const n of [0, 0.0005, -0.0005, 0.001, -0.001]) {
      ray.set(new THREE.Vector3(x + n, all.max.y + 0.05, z), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObjects(meshes, false)[0];
      if (hit) return hit.point.y;
    }
    return all.max.y;
  };

  const size = all.getSize(new THREE.Vector3());
  const unit = Math.max(size.x, size.y, size.z);
  const margin = unit * 0.12;
  const rowGap = margin * 0.7;
  const arrowLen = margin * 0.4;
  const dashSize = margin * 0.1;
  const gapSize = margin * 0.08;
  const side = new THREE.Vector3(0, 1, 0);
  const P = (x: number, y: number) => new THREE.Vector3(x, y, z);

  const row = (
    id: string,
    label: string,
    x1: number,
    x2: number,
    y: number,
    color: string
  ): DimensionLayout => {
    const [a, b] = x1 <= x2 ? [x1, x2] : [x2, x1];
    const ext = margin * 0.25;
    const extLine = (x: number): DimensionLine => ({
      points: [P(x, surfaceY(x)), P(x, y + ext)],
      dashed: true,
      color,
    });
    const len = Math.min(arrowLen, (b - a) * 0.3);
    const tri = (tip: THREE.Vector3, dir: number): [THREE.Vector3, THREE.Vector3, THREE.Vector3] => {
      const base = tip.clone().addScaledVector(new THREE.Vector3(1, 0, 0), -dir * len);
      return [tip.clone(), base.clone().addScaledVector(side, len * 0.28), base.clone().addScaledVector(side, -len * 0.28)];
    };
    return {
      id,
      lines: [extLine(x1), extLine(x2), { points: [P(a, y), P(b, y)], dashed: false, color }],
      arrows: [
        { tri: tri(P(a, y), -1), color },
        { tri: tri(P(b, y), 1), color },
      ],
      dots: [],
      labels: [{ position: P((a + b) / 2, y), text: label, align: "above", color }],
      dashSize,
      gapSize,
      dotRadius: 0,
      textU: new THREE.Vector3(1, 0, 0),
      textV: side.clone(),
    };
  };

  const base = all.max.y + margin * 0.5 + firstRowClearance;
  const fmt = (m: number) => (Math.abs(m) * 1000).toFixed(2);
  const layouts: DimensionLayout[] = [];
  let y = base;
  // Shorter span nearest the part, longer one stacked above it.
  if (xSeat !== undefined) {
    layouts.push(row("SeatToCut", `Seat to Cut Length (${fmt(xSeat - xCut)} mm)`, xSeat, xCut, y, CUT_BLACK));
    y += rowGap + margin * 0.5;
  }
  layouts.push(row("TipToCut", `Tip to Cut Length (${fmt(xTip - xCut)} mm)`, xTip, xCut, y, CUT_BLACK));
  return layouts;
}
