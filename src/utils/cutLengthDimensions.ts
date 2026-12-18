import * as THREE from "three";
import crimpBySize from "../data/crimpDimensionsBySize.json";
import crimpByFamily from "../data/crimpDimensionsByFamily.json";
import seatBDims from "../data/seatBDimensions.json";
import type { DimensionLayout, DimensionLine } from "./dimensionUtils";

/**
 * Tip -> cut length and seat -> cut length dimensions, shown for every fitting.
 * Same data and rules as the BMRS configurator (BMRS-FE/src/utils/fittingDimensionPoints.ts):
 *   - the fitting lies along local X; the Crimp (or Socket / PressLock) mesh is at the hose end
 *   - cut  = hose end of the crimp + cutToHoseShowing (mm)
 *   - B    = hose showing -> seat (mm), from seatBDimensions.json
 *   - seat-to-cut = B - cutToHoseShowing; no seat when B is missing or not past the cut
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
const seatBTable = seatBDims as Record<string, number | string>;

// Sheet names ending in X (e.g. "AC-10-08-GX") stand for any one final character.
const seatBWildcards = Object.entries(seatBTable)
  .filter(([id, v]) => typeof v === "number" && id.endsWith("X"))
  .map(([id, v]) => ({
    b: v as number,
    re: new RegExp(`^${id.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[0-9A-Z]$`),
  }));

/** Dimension B in mm (hose showing -> seat), if the sheet gives one. */
const dimensionBMm = (modelId: string): number | undefined => {
  const exact = seatBTable[modelId];
  if (typeof exact === "number") return exact;
  return seatBWildcards.find(({ re }) => re.test(modelId))?.b;
};

/** Seat-to-cut in mm: B - cutToHoseShowing, only when B lies past the cut. */
export const seatToCutMm = (modelId: string, cutMm: number): number | undefined => {
  const bMm = dimensionBMm(modelId);
  return bMm !== undefined && bMm > cutMm ? bMm - cutMm : undefined;
};

const inSeatSheet = (name: string) => dimensionBMm(name) !== undefined;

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
    names.find(inSeatSheet) ??
    (fallback && (inSeatSheet(fallback) || cutDistanceMm(fallback) !== undefined)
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
  const seatMm = seatToCutMm(modelId, cutMm);

  const boxOf = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o);
  const crimpBox = boxOf(crimp);
  const all = new THREE.Box3();
  const others = new THREE.Box3();
  const meshBoxes: THREE.Box3[] = [];
  for (const m of meshes) {
    const b = boxOf(m);
    meshBoxes.push(b);
    all.union(b);
    if (m !== crimp) others.union(b);
  }
  const crimpCenter = crimpBox.getCenter(new THREE.Vector3());
  const ref = others.isEmpty() ? all : others;
  const toward = Math.sign(ref.getCenter(new THREE.Vector3()).x - crimpCenter.x) || -1;
  const hoseEndX = toward > 0 ? crimpBox.min.x : crimpBox.max.x;
  const z = all.getCenter(new THREE.Vector3()).z;

  const xCut = hoseEndX + toward * cutMm * MM;
  const xTip = toward > 0 ? all.max.x : all.min.x;
  // Special case: when the sheet's B puts the seat past the tip, it would sit
  // in empty space beyond the fitting (minX / maxX), so clamp it to the tip.
  // Every other seat keeps its sheet value.
  const xSeatRaw = seatMm !== undefined ? hoseEndX + toward * (cutMm + seatMm) * MM : undefined;
  const xSeat =
    xSeatRaw !== undefined && (xSeatRaw - xTip) * toward > 0 ? xTip : xSeatRaw;

  // Height of the fitting surface at x, so extension lines start on the part.
  const ray = new THREE.Raycaster();
  const surfaceY = (x: number) => {
    for (const n of [0, 0.0005, -0.0005, 0.001, -0.001]) {
      ray.set(new THREE.Vector3(x + n, all.max.y + 0.05, z), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObjects(meshes, false)[0];
      if (hit) return hit.point.y;
    }
    // Fallback 1: highest vertex within a ±1.5 mm slice around x (world space)
    const v = new THREE.Vector3();
    let bestY = -Infinity;
    for (const m of meshes) {
      const pos = m.geometry?.attributes?.position;
      if (!pos) continue;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
        if (Math.abs(v.x - x) <= 0.0015 && v.y > bestY) bestY = v.y;
      }
    }
    if (bestY !== -Infinity) return bestY;
    // Fallback 2: top of any mesh bounding box spanning x
    let topY = -Infinity;
    for (const b of meshBoxes) {
      if (x >= b.min.x - 0.0015 && x <= b.max.x + 0.0015) topY = Math.max(topY, b.max.y);
    }
    return topY !== -Infinity ? topY : crimpBox.max.y;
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
    layouts.push(row("SeatToCut", `${fmt(xSeat - xCut)} mm (SCM)`, xSeat, xCut, y, CUT_BLACK));
    y += rowGap + margin * 0.5;
  }
  layouts.push(row("TipToCut", `${fmt(xTip - xCut)} mm (TCM)`, xTip, xCut, y, CUT_BLACK));
  return layouts;
}
