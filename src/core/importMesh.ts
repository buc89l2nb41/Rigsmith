// 생성 GLB → 원본 메시 + 틀 매개변수. 화면(importWorker)과 명령줄(generated-pipeline)이 같은 함수를 씁니다.
//  사람형: 키를 맞춰 다시 뽑고 팔 길이·목/상체 길이를 맞춥니다(fitHumanoid).
//  비사람형: 방향을 맞추고, 가장 긴 쪽을 size(없으면 지금 틀 몸 크기)에 맞춰 다시 뽑은 뒤 틀마다 잽니다(fitTemplates.ts).
import type { Colors, Params, TemplateId } from './creature.ts';
import { type Facing, facingDegrees, fitTemplate, proxyExtent, rotateY, thinUntilClean } from './fitTemplates.ts';
import { SOLIDIFY_DEFAULTS, type RawMesh, type Texture, fitHumanoid, solidify, sourceStats, weldWithColors } from './generated.ts';
import { type HumanoidParams, humanoidHeight } from './humanoid.ts';
import type { Mesh } from './mesh.ts';

export interface ImportMeshOptions {
  template: TemplateId;
  base: Params;
  colors: Colors;
  /** 표면 구멍 메우기 칸 수 */
  close?: number;
  /** 사람형: 키(m). 없으면 base 키 */
  height?: number;
  /** 비사람형: 가장 긴 쪽 길이(m). 없으면 지금 틀 몸 크기 */
  size?: number;
  /** 비사람형: 앞 방향. auto면 긴 쪽을 앞뒤로, 물고기·뱀은 굵은 끝을 앞으로 */
  facing?: Facing;
  /** 다시 뽑기 격자(m). 없으면 크기에 맞춰 정합니다 */
  cell?: number;
}

export interface ImportMeshResult {
  mesh: Mesh;
  colors: Float32Array;
  rawTriangles: number;
  params: Params;
  stats: ReturnType<typeof sourceStats>;
  /** 원본 GLB extras에 적을 값 */
  meta: { heightM?: number; sizeM?: number; cellM: number; facingDeg?: number; turnDeg?: number };
  /** 사람이 읽는 맞춤 결과 */
  report: string[];
  /** 사람형 맞춤 값(예전 화면·명령줄 출력과 같은 모양) */
  humanoid?: ReturnType<typeof fitHumanoid>['report'];
}

export function importMesh(raw: RawMesh, tex: Texture | null, o: ImportMeshOptions): ImportMeshResult {
  const welded = weldWithColors(raw, tex);
  const close = o.close ?? SOLIDIFY_DEFAULTS.close;
  if (o.template === 'humanoid') {
    const hb = o.base as unknown as HumanoidParams;
    const height = o.height ?? humanoidHeight(hb);
    const cell = o.cell ?? SOLIDIFY_DEFAULTS.cell;
    const solid = solidify(welded, { ...SOLIDIFY_DEFAULTS, height, cell, close });
    const fit = fitHumanoid(solid.mesh, hb, o.colors);
    return {
      mesh: solid.mesh, colors: solid.colors, rawTriangles: solid.rawTriangles, params: fit.params as unknown as Params, stats: sourceStats(solid.mesh),
      meta: { heightM: height, cellM: cell },
      report: [`손끝 반폭 ${(fit.report.meshTipX * 100).toFixed(1)}cm · 팔 높이 ${(fit.report.meshArmY * 100).toFixed(1)}cm`],
      humanoid: fit.report,
    };
  }
  const deg = facingDegrees(welded.positions, o.template, o.base, o.facing ?? 'auto');
  const turned = { ...welded, positions: rotateY(welded.positions, deg) };
  const size = o.size ?? proxyExtent(o.template, o.base, o.colors);
  // 격자: 가장 긴 쪽을 약 440칸으로(사람 1.75m에서 4mm와 같은 비율), 2~8mm
  const cell = o.cell ?? Math.min(0.008, Math.max(0.002, size / 440));
  const solid = solidify(turned, { ...SOLIDIFY_DEFAULTS, height: size, size, cell, close });
  const fit = fitTemplate(solid.mesh, o.template, o.base, o.colors);
  // 대리 몸에서 이웃 부위로 웨이트가 새면 굵기를 줄입니다(겉모습은 원본 메시 그대로).
  const thin = thinUntilClean(o.template, fit.params, o.colors);
  if (thin.steps) fit.report.push(`대리 몸 새는 점 ${thin.before} → ${thin.after}(굵기 ${thin.steps}번 줄임)`);
  return {
    mesh: solid.mesh, colors: solid.colors, rawTriangles: solid.rawTriangles, params: thin.params, stats: sourceStats(solid.mesh),
    meta: { sizeM: size, cellM: cell, facingDeg: deg, turnDeg: fit.turnDeg },
    report: [`가장 긴 쪽 ${(size * 100).toFixed(1)}cm · 앞 방향 ${deg}° 돌림`, ...fit.report],
  };
}
