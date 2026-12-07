# Rigsmith GLB 약속 (contract 1)

Rigsmith가 내는 GLB를 다른 프로그램(물리 게임 Morphysics 등)이 읽을 때 기대해도 되는 것입니다.
두 프로젝트는 이 파일 형식으로만 이어지고, 서로의 코드를 쓰지 않습니다.

- 정한 날: 2026-11-30 (3단계 끝)
- 이 약속을 바꾸면 `contract` 숫자를 올립니다. 항목을 더하는 것은 숫자를 올리지 않습니다.

## 1. 좌표와 단위

| 항목 | 값 |
|---|---|
| 길이 | 미터 |
| 위 | +Y |
| 앞 | +Z (사람형·다리·사슬 뱀·물고기의 머리 쪽) |
| 왼쪽 | +X (캐릭터 기준) |
| 바닥 | y = 0. 땅에 서는 생물은 바인드 자세에서 발·몸 아래가 y = 0에 닿습니다 |

## 2. 파일 구성 (glTF 2.0 표준)

- 메시 1개, 프리미티브 1개: `POSITION`, `NORMAL`, `COLOR_0`(선형 rgb), `JOINTS_0`, `WEIGHTS_0`, 인덱스
  - 정점당 본 4개 이하, 웨이트 합 1(오차 1e-5 이하). 웨이트가 모두 0인 정점은 없습니다.
- 스킨 1개: 모든 본이 joints에 들어 있고, 역 바인드 행렬이 있습니다.
- 본 노드: 부모가 자식보다 앞에 옵니다. 뿌리 본은 하나입니다(`extras.rigsmith.rootBone`).
- 애니메이션: 틀마다 구운 반복 클립(아래 4절). 회전 채널은 모든 본, 이동 채널은 뿌리 본과 IK 타깃 본(사람형)만.
- 같은 설계 JSON이면 바이트까지 같은 파일이 나옵니다.

## 3. extras (`scene.extras.rigsmith`)

| 키 | 뜻 |
|---|---|
| `version`, `contract` | 형식 판(지금 1, 1) |
| `template` | `humanoid` · `chain` · `radial` · `legs` · `spineWave` · `branch` |
| `style` | `clay` · `lowpolyPieces` · `lowpolyJoined` |
| `bindPose` | 사람형 `T`, 나머지 `rest`(쉬는 자세) |
| `params` | 틀 매개변수(설계 JSON의 body와 같음) |
| `rootBone` | 뿌리 본 이름 |
| `heightM`, `sizeM` | 바닥 위 높이, [가로 x, 높이 y, 앞뒤 z] (m) |
| `massKg` | 메시 부피 × 1000kg/m³(물과 같은 밀도로 가정) |
| `volumeM3` | 메시 부피. 부품별 방식은 겹친 조각 부피의 합이라 실제보다 큽니다 |
| `centerOfMass` | 바인드 자세의 질량 중심(m, 메시 부피 중심) |
| `boneMassKg` | 본 이름 → 질량(kg). 본에 붙은 도형 부피 비율로 massKg를 나눈 값입니다. 겹친 부분을 따로 세므로 대략값입니다 |
| `floats` | true면 물에 떠 있는 생물(물고기). 땅에 닿는 점이 없습니다 |
| `groundContacts` | 땅에 닿는 본 이름 목록. 사람형은 발·발가락, 나머지는 바인드 자세에서 가장 낮은 본 끝점과 1cm(또는 높이의 5%) 안에 있는 본입니다 |
| `motion.clips` | 구운 클립: 이름, mode, 주기(초), fps |
| `motion.plants` | 심은 사슬: 이름, 부모 본, 본 목록, 움직임 규칙(sway·spin) |
| `motion.helpers` | 관절 보조 본(사람형): 본, 따라 도는 본, 비율 |

본 노드 extras(`nodes[i].extras.rigsmith`)
- 관절 보조 본: `drive: { source, factor }` — source 본 로컬 회전의 factor만큼만 돕니다.
- 심은 사슬 첫 본: `plant`, `motion`

## 4. 틀별 본 이름과 클립

| 틀 | 뿌리 | 본 이름 | 클립 |
|---|---|---|---|
| humanoid | Root | 표준 사람형 이름(Hips, Spine, …, 손가락 마디) + 보조 본 | Walk 1.1초, Breathe 4초 |
| chain | Head(뱀) 또는 Seg_1(촉수) | Head, Seg_1..N | 뱀 Slither 1.4초·Idle 4초, 촉수 Sway 3초·Idle 4초 |
| radial | Body | Body, Mantle, Arm{i}_{k} | Crawl 2초, Idle 4초 |
| legs | Body | Body, Head, Abdomen, Leg{L\|R}{쌍}_{마디} (쌍 1이 앞) | Walk 1초, Idle 3초 |
| spineWave | Head | Head, Spine_1..N, TailFin, FinL, FinR | Swim 1초, Idle 3초 |
| branch | Trunk | Trunk, B1, B1_2, B1_2_3 … | Sway 4초, Flap 1.2초 |

- 클립은 모두 제자리 동작입니다(뿌리가 앞으로 나아가지 않음). 이동은 불러오는 쪽이 뿌리를 옮겨서 합니다.
- 클립의 처음과 끝 자세가 같아 이음매 없이 반복됩니다.

## 5. 불러오는 쪽이 알아 둘 것

- 물리에서 짐으로 쓸 때: `massKg`, `centerOfMass`, `boneMassKg`로 질량을 나눌 수 있습니다. 움직이는 짐이면 클립 프레임마다 본 위치로 질량 중심을 다시 구하면 됩니다.
- 반응하는 움직임(공에 맞음, 땅 모양에 맞춘 걸음)은 클립에 없습니다. `template`·`params`·`motion`을 보고 불러오는 쪽이 다시 계산해야 합니다.
- 한계: 질량은 물 밀도 가정이고, 본별 질량은 겹친 도형을 따로 센 대략값입니다.
