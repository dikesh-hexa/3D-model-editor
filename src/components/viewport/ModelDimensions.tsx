import { useMemo } from "react";
import * as THREE from "three";
import { Line, Text } from "@react-three/drei";
import {
  buildDimensionLayouts,
  type DimensionLayout,
  type DimensionLabel,
  getFixedDimensions,
  EXCLUDE_FROM_BOUNDS,
  DIM_BLACK,
} from "../../utils/dimensionUtils";
import { buildCutLengthLayouts } from "../../utils/cutLengthDimensions";

const noRaycast = () => null;

function Arrow({ tri, color }: { tri: THREE.Vector3[]; color: string }) {
  const geometry = useMemo(() => new THREE.BufferGeometry().setFromPoints(tri), [tri]);
  return (
    <mesh geometry={geometry} renderOrder={999} raycast={noRaycast}>
      <meshBasicMaterial color={color} side={THREE.DoubleSide} depthTest={false} toneMapped={false} />
    </mesh>
  );
}

/**
 * Label text lies in the dimension plane, so it turns with the model exactly
 * like the lines and arrows do.
 */
function DimensionText({ layout, label }: { layout: DimensionLayout; label: DimensionLabel }) {
  const u = layout.textU ?? new THREE.Vector3(1, 0, 0);
  const v = layout.textV ?? new THREE.Vector3(0, 1, 0);
  const fontSize = layout.dashSize * 2.8;
  const quaternion = useMemo(() => {
    const n = new THREE.Vector3().crossVectors(u, v).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, n));
  }, [u, v]);
  const position = useMemo(() => {
    const p = label.position.clone();
    const off = fontSize * 0.4;
    if (label.align === "left") p.addScaledVector(u, off);
    else if (label.align === "right") p.addScaledVector(u, -off);
    else if (label.align === "above") p.addScaledVector(v, off * 0.6);
    return p;
  }, [label, u, v, fontSize]);
  return (
    <Text
      position={position}
      quaternion={quaternion}
      fontSize={fontSize}
      color={label.color}
      anchorX={label.align === "left" ? "left" : label.align === "right" ? "right" : "center"}
      anchorY={label.align === "above" ? "bottom" : "middle"}
      renderOrder={1000}
      material-depthTest={false}
      material-toneMapped={false}
      raycast={noRaycast}
    >
      {label.text}
    </Text>
  );
}

/**
 * Draws the dimension overlay from the Dim_* empties of a "Manually Modelled"
 * GLB. Render it inside the model group.
 */
export function ModelDimensions({
  scene,
  modelName,
  modelId,
}: {
  scene: THREE.Object3D;
  modelName?: string | null;
  modelId?: string | null;
}) {
  const layouts = useMemo(() => {
    const fixed = getFixedDimensions(modelName);
    const manual = buildDimensionLayouts(scene, fixed);
    if (fixed.tee) return manual;
    // Keep the cut-length rows clear of the A/B/C dimensions on manual models
    const size = new THREE.Box3().setFromObject(scene).getSize(new THREE.Vector3());
    const clearance = manual.length ? Math.max(size.x, size.y, size.z) * 0.23 : 0;
    return [...manual, ...buildCutLengthLayouts(scene, modelId ?? modelName, clearance)];
  }, [scene, modelName, modelId]);
  if (layouts.length === 0) return null;

  return (
    <group userData={{ [EXCLUDE_FROM_BOUNDS]: true }}>
      {layouts.map((l) => (
        <group key={l.id}>
          {l.lines.map((ln, i) => (
            <Line
              key={i}
              points={ln.points}
              color={ln.color}
              lineWidth={ln.dashed ? 1.25 : 1.5}
              dashed={ln.dashed}
              dashSize={l.dashSize}
              gapSize={l.gapSize}
              depthTest={false}
              transparent
              toneMapped={false}
              renderOrder={999}
              raycast={noRaycast}
            />
          ))}
          {l.arrows.map((a, i) => (
            <Arrow key={i} tri={a.tri} color={a.color} />
          ))}
          {l.dots.map((d, i) => (
            <mesh key={i} position={d} renderOrder={999} raycast={noRaycast}>
              <sphereGeometry args={[l.dotRadius, 12, 12]} />
              <meshBasicMaterial color={DIM_BLACK} depthTest={false} toneMapped={false} />
            </mesh>
          ))}
          {l.labels.map((lb, i) => (
            <DimensionText key={i} layout={l} label={lb} />
          ))}
        </group>
      ))}
    </group>
  );
}
