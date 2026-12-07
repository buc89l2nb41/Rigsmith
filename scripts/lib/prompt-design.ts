// 프롬프트 → 설계 JSON: 이 PC에 로그인된 Claude Code(Claude 데스크톱 앱에 들어 있는 것)를 불러 설계를 쓰게 하고,
// 검사기(빠른 검사)가 통과시킬 때까지 반려 이유를 돌려주며 최대 4번 쓰게 합니다.
//  - 유료 API 키를 쓰지 않습니다: Claude Code의 로그인(구독)만 씁니다. ANTHROPIC_API_KEY는 넘기지 않습니다.
//  - Claude Code에는 도구·MCP·세션 저장을 모두 끄고, 설계 형식만 담은 짧은 시스템 프롬프트를 줍니다(파일을 읽거나 고치지 않음).
// 참고 그림(최대 3장)을 함께 보내면 그림의 비율·모양·색을 설계에 옮기게 합니다.
// 화면(npm run dev)의 "프롬프트로 만들기"와 명령줄이 씁니다.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDesign } from '../../src/core/checks/index.ts';
import { type Design, defaultDesign, designSchemaText, parseDesign, serializeDesign } from '../../src/core/design.ts';
import { designMeasures } from '../../src/core/measure.ts';

/** Claude Code 실행 파일: RIGSMITH_CLAUDE → ~/.local/bin → Claude 데스크톱 앱 안 → PATH */
export function findClaude(): string | null {
  const env = process.env.RIGSMITH_CLAUDE;
  if (env && existsSync(env)) return env;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
  const cands = [join(home, '.local', 'bin', exe)];
  const root = join(process.env.APPDATA ?? '', 'Claude', 'claude-code');
  if (existsSync(root)) {
    const vers = readdirSync(root).filter((d) => /^\d+\.\d+\.\d+$/.test(d)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const v of vers) for (const sub of readdirSync(join(root, v))) { const p = join(root, v, sub, exe); if (existsSync(p) && statSync(p).isFile()) cands.push(p); }
  }
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) cands.push(join(dir, exe));
  return cands.find((p) => p && existsSync(p)) ?? null;
}

const SYSTEM = () => [
  '당신은 Rigsmith 설계 JSON을 쓰는 도우미입니다. 사용자의 설명(한국어 또는 영어)을 읽고, 그 생물·캐릭터를 나타내는 설계 JSON 하나를 씁니다.',
  '',
  '답은 ```json 코드 블록 하나만 씁니다. 블록 밖에는 아무것도 쓰지 않습니다.',
  '',
  '고르는 방법',
  '- 사람이나 사람 모양 캐릭터는 template "humanoid", 뱀·지렁이·촉수 하나는 "chain", 문어·불가사리는 "radial", 곤충·거미·게·네발 짐승은 "legs", 물고기는 "spineWave", 나무·산호·뿔 덩어리는 "branch"를 씁니다.',
  '- 틀에 없는 부위(꼬리, 귀, 뿔, 더듬이, 머리카락 다발, 날개 같은 막대)는 plants로 심습니다. 부모 본 이름은 아래 본 이름 목록에서 고릅니다.',
  '- 겉모습의 특징(둥근 몸, 큰 머리, 긴 다리 등)은 body 값으로 나타냅니다. 값은 반드시 범위 안에 둡니다.',
  '- 틀 부품만으로 모양이 모자라면 parts로 도형을 더하거나 크기를 바꿀 수 있습니다. 필요할 때만 씁니다.',
  '- 등껍질·통통한 몸통·배처럼 앞뒤로 폭과 높이가 바뀌는 덩어리는 parts에 shape "profile"(윤곽 껍질)을 쓰고, 그 자리에 있던 틀 부품(예: legs의 Body_0, Abdomen_0)은 remove로 뺍니다. 딱지날개 사이 줄은 seam, 앞가슴과 날개 경계는 rings로 홈을 팝니다. abdomen을 0으로 두면 Abdomen_0은 처음부터 없으니 remove하지 않습니다. 부위마다 무늬가 다르면(예: 매끈한 앞가슴과 줄무늬 딱지날개) 윤곽 껍질을 둘로 나눠 이어 붙입니다. 이때 profile y가 클수록 본 끝점 쪽(legs Body는 머리 쪽)인 것을 확인합니다.',
  '- legs 틀은 앞다리·뒷다리 길이(frontLegScale, backLegScale), 앞다리 굵기(frontLegThick), 발 부채꼴(legSweep), 앞다리 이빨(frontTeeth)로 다리 모양을 쌍마다 다르게 할 수 있습니다. 쌍 하나만 다르게 하려면 세부 값 pair{N}Length·pair{N}Thick·pair{N}Teeth 등을 씁니다.',
  '- 장난감·만화풍 딱정벌레처럼 껍질이 큰 곤충은 다리를 짧고 굵게 합니다: legLength는 몸통 길이의 0.5~0.7배, legRadius는 legLength의 0.08~0.12배, rideHeight 0.3~0.45, footReach 0.4~0.55. 무릎이 껍질 위로 솟으면 거미처럼 보입니다. 옆에서 볼 때 무릎은 껍질 가장자리 높이 아래여야 합니다.',
  '- 다리 관절 자리를 정확히 맞춰야 하면 legs body에 legRig 1과 rigBody·rigHead·pair{N}HipX… 값을 씁니다. 발이 공 위에 올라가는 같은 동작은 motions의 gait·feet로 만듭니다.',
  '- 날개·지느러미·귀·잎처럼 납작한 부위는 plants에 width(반폭)와 twist를 줍니다. 막대로 두지 않습니다.',
  '- 눈·뿔·볼처럼 좌우 한 쌍인 부품은 parts에 한쪽만 적고 mirror: true를 줍니다.',
  '- 점박이·줄무늬·띠·홈 색은 해당 부품에 pattern으로 둘째 색을 줍니다(예: 무당벌레 점은 spots, 딱지날개 사이 어두운 줄은 groove).',
  '- 설명에 특별한 동작(공 굴리기, 날갯짓, 앞발 비비기, 꼬리 흔들기 등)이 있으면 motions로 클립을 만듭니다. 좌우가 함께 움직이면 key에 mirror: true를 줍니다.',
  '- 참고 그림이 있으면 값을 쓰기 전에 몸통 앞뒤 길이를 1로 놓고 몸통 폭·높이, 머리 크기, 눈 지름, 다리 굵기, 엉덩이에서 발끝까지 옆 거리, 바닥에서 몸 아래까지 높이를 어림하고, 그 비율에 맞춰 값을 정합니다. 그림이 과장한 부위(큰 눈, 굵은 앞다리)는 과장한 대로 따릅니다.',
  '- 참고 그림이 매끈한 장난감·게임 모델처럼 보이면 style "lowpolyPieces"에 부품마다 facets를 줍니다(큰 껍질 24~48, 다리 마디 8, 눈 16, 작은 돌기 6~8). 틀 부품도 id로 facets만 바꿀 수 있습니다.',
  '- 끝이 둥글게 닫히는 덩어리는 profile curve "loft"로 첫·끝 점 반폭을 0으로 두고 그 바로 안쪽(0.004~0.01m)에 점을 하나 더 둡니다. center 0.35~0.45면 위가 둥글고 아래가 납작한 단면입니다.',
  '  예(통통한 물고기 몸, 본 Spine_1 기준): {"id":"Belly","bone":"Spine_1","shape":"profile","facets":32,"rows":14,"profile":{"curve":"loft","points":[[-0.12,0,0.02,0.02],[-0.115,0.03,0.05,0.04],[-0.06,0.05,0.08,0.06],[0.04,0.045,0.07,0.05],[0.1,0.02,0.03,0.025],[0.11,0,0.012,0.012]],"squareness":0.1,"center":0.45}}',
  '- 만화풍 큰 눈은 흰자 ellipsoid + 눈동자(흰자 지름의 0.6~0.7배, 흰자 앞으로 반지름의 절반쯤) + 반짝이는 작은 흰 점을 mirror로 둡니다.',
  '- 색은 설명에 맞춰 palette에 "#rrggbb"로 적습니다.',
  '- name은 설명을 나타내는 영문 이름(PascalCase, 40자 이하)입니다.',
  '- style은 사용자가 각진·로우폴리를 말하거나 참고 그림이 매끈한 장난감·게임 모델이면 "lowpolyPieces", 아니면 "clay"입니다. "generated"는 쓰지 않습니다.',
  '- notes에 무엇을 어떻게 나타냈는지 한국어 한두 문장으로 적습니다.',
  '- 너무 가는 부위, 서로 닿는 다리·팔, 몸에서 떨어진 부품은 검사기가 반려합니다. 무리한 극단값은 피합니다.',
  '',
  designSchemaText(),
  '',
  '예시(사람형 기본값)',
  '```json',
  serializeDesign(defaultDesign('Example')).trim(),
  '```',
].join('\n');

export interface PromptEvent { type: 'attempt' | 'rejected' | 'done' | 'error'; n?: number; diffs?: string[]; reasons?: string[]; design?: Design; designJson?: string; seconds?: number; message?: string; attempts?: { seconds: number; ok: boolean; reasons: string[] }[] }

/** Claude Code를 한 번 부릅니다. 답 글을 돌려줍니다. */
/** 참고 그림(설계를 쓸 때 함께 보냄) */
export interface RefImage { mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; base64: string }
export const REF_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function askClaude(exe: string, system: string, user: string, images: RefImage[], signal?: AbortSignal): Promise<string> {
  return new Promise((res, rej) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // 로그인(구독)만 씁니다
    // 그림이 있으면 stream-json으로 그림과 글을 한 메시지에 담아 보냅니다.
    const stream = images.length > 0;
    const args = ['-p', '--output-format', stream ? 'stream-json' : 'json', ...(stream ? ['--input-format', 'stream-json', '--verbose'] : []), '--system-prompt', system, '--tools', '', '--strict-mcp-config', '--no-session-persistence'];
    const p = spawn(exe, args, { env, windowsHide: true, cwd: process.env.TEMP ?? process.cwd() });
    let out = '', err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    const onAbort = () => { p.kill(); rej(new Error('취소했습니다.')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.on('error', (e) => rej(e));
    // 취소로 Claude Code를 끈 뒤 남은 입력을 쓰다 나는 오류(EOF·EPIPE)가 개발 서버를 멈추지 않게 받습니다.
    p.stdin.on('error', (e) => { if (!signal?.aborted) rej(e); });
    p.on('exit', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      try {
        // stream-json이면 마지막 result 줄을 씁니다.
        const line = stream ? out.split('\n').reverse().find((l) => l.includes('"type":"result"')) ?? '' : out;
        const j = JSON.parse(line);
        if (j.is_error) return rej(new Error(/login|auth/i.test(String(j.result)) ? `Claude Code 로그인이 필요합니다. 터미널에서 "${exe}" auth login` : String(j.result).slice(0, 300)));
        res(String(j.result ?? ''));
      } catch {
        rej(new Error(`Claude Code가 답하지 못했습니다(종료 코드 ${code}). ${(err || out).slice(0, 300)}`));
      }
    });
    if (stream) {
      const content = [...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.base64 } })), { type: 'text', text: user }];
      p.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
    } else p.stdin.end(user);
  });
}

/** 초안·반려 이유를 .gen/prompt-log에 남깁니다(로컬 전용, git 제외). 실패 원인을 나중에 볼 수 있게 합니다. */
function logDraft(kind: string, n: number, text: string, reasons: string[]) {
  try {
    const dir = join(process.cwd(), '.gen', 'prompt-log');
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(join(dir, `${stamp}-${kind}-${n}.txt`), `${reasons.map((r) => `반려: ${r}`).join('\n') || '통과'}\n\n${text}`);
  } catch { /* 기록 실패는 무시합니다 */ }
}

/** 답 글에서 JSON 객체 하나를 꺼냅니다. */
function extractJson(text: string): unknown {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (m ? m[1] : text).trim();
  const a = body.indexOf('{'), b = body.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('답에 JSON이 없습니다.');
  return JSON.parse(body.slice(a, b + 1));
}

/** 프롬프트 → 검사기를 통과한 설계. 이벤트로 진행을 알립니다. */
export async function designFromPrompt(prompt: string, opt: { maxAttempts?: number; signal?: AbortSignal; onEvent?: (e: PromptEvent) => void; images?: RefImage[] } = {}): Promise<PromptEvent> {
  const t0 = performance.now();
  const emit = (e: PromptEvent) => { opt.onEvent?.(e); return e; };
  const exe = findClaude();
  if (!exe) return emit({ type: 'error', message: '이 PC에서 Claude Code를 찾지 못했습니다. Claude 데스크톱 앱을 설치하거나 RIGSMITH_CLAUDE에 claude.exe 경로를 넣어 주세요.' });
  const system = SYSTEM();
  const attempts: { seconds: number; ok: boolean; reasons: string[] }[] = [];
  let last = '';
  let reasons: string[] = [];
  const max = opt.maxAttempts ?? 4;
  for (let n = 1; n <= max; n++) {
    emit({ type: 'attempt', n });
    const ta = performance.now();
    const images = opt.images ?? [];
    const refNote = images.length ? `\n\n참고 그림 ${images.length}장을 함께 보냅니다. 그림 속 생물의 몸 비율, 부위 모양, 색을 설계에 옮기세요. 글 설명과 다르면 글을 따릅니다.` : '';
    const user = n === 1
      ? `설명: ${prompt || '(글 설명 없음, 그림을 보고 만드세요)'}${refNote}`
      : `설명: ${prompt || '(글 설명 없음, 그림을 보고 만드세요)'}${refNote}\n\n이전 초안이 검사기에서 반려됐습니다. 이유를 보고 고친 설계 JSON 전체를 다시 쓰세요.\n반려 이유:\n${reasons.map((r) => `- ${r}`).join('\n')}\n\n이전 초안:\n\`\`\`json\n${last}\n\`\`\``;
    let text: string;
    try { text = await askClaude(exe, system, user, images, opt.signal); } catch (e) { return emit({ type: 'error', message: e instanceof Error ? e.message : String(e), attempts }); }
    let raw: unknown;
    try { raw = extractJson(text); } catch (e) {
      reasons = [`답을 JSON으로 읽지 못했습니다: ${e instanceof Error ? e.message : e}. JSON 코드 블록 하나만 쓰세요.`];
      last = text.slice(0, 4000);
      attempts.push({ seconds: (performance.now() - ta) / 1000, ok: false, reasons });
      emit({ type: 'rejected', n, reasons });
      continue;
    }
    last = JSON.stringify(raw, null, 2);
    const r = checkDesign(raw, 'fast');
    logDraft('write', n, text, r.reasons);
    attempts.push({ seconds: (performance.now() - ta) / 1000, ok: r.ok, reasons: r.reasons });
    if (r.ok && r.design) {
      const p = parseDesign(raw);
      return emit({ type: 'done', design: p.design!, designJson: serializeDesign(p.design!), attempts, seconds: (performance.now() - t0) / 1000 });
    }
    reasons = r.reasons.length ? r.reasons : ['검사기가 반려했습니다.'];
    emit({ type: 'rejected', n, reasons });
  }
  return emit({ type: 'error', message: `검사를 통과하는 설계를 ${max}번 안에 만들지 못했습니다. 마지막 반려 이유: ${reasons.join(' / ')}`, attempts });
}

/** 다시 보고 고치기에 쓰는 지금 설계 그림(위·옆·3/4) */
export interface RenderView { label: string; image: RefImage }

/** 답 글에서 "차이" 목록(코드 블록 앞의 "- " 줄)을 꺼냅니다. */
function extractDiffs(text: string): string[] {
  const head = text.split('```')[0];
  return head.split('\n').map((l) => l.trim()).filter((l) => /^[-*•]\s+/.test(l)).map((l) => l.replace(/^[-*•]\s+/, '')).slice(0, 8);
}

/**
 * 다시 보고 고치기: 지금 설계를 그린 그림을 참고 그림·설명과 함께 보내 차이를 적고 설계를 고치게 합니다.
 * 고친 설계도 검사기를 통과해야 하며, 반려되면 이유를 보고 최대 4번까지 씁니다.
 */
/**
 * 다시 보고 고치기. 지금 설계와 그 설계를 그린 그림을 설명·참고 그림에 견주어 고칩니다.
 * opt.request가 있으면 사용자가 결과를 보고 적은 고칠 점(예: "눈을 더 크게, 등에 세로 줄")을 먼저 반영합니다.
 */
export async function refineDesign(prompt: string, designJson: string, renders: RenderView[], opt: { maxAttempts?: number; signal?: AbortSignal; onEvent?: (e: PromptEvent) => void; images?: RefImage[]; request?: string } = {}): Promise<PromptEvent> {
  const t0 = performance.now();
  const emit = (e: PromptEvent) => { opt.onEvent?.(e); return e; };
  const exe = findClaude();
  if (!exe) return emit({ type: 'error', message: '이 PC에서 Claude Code를 찾지 못했습니다.' });
  const refs = opt.images ?? [];
  const images = [...refs, ...renders.map((r) => r.image)];
  const order = [
    ...refs.map((_, i) => `${i + 1}번 그림: 사용자가 준 참고 그림`),
    ...renders.map((r, i) => `${refs.length + i + 1}번 그림: 지금 설계를 Rigsmith로 그린 것(${r.label})`),
  ].join('\n');
  let measures: string[] = [];
  try { const pd = parseDesign(designJson); if (pd.design) measures = designMeasures(pd.design); } catch { measures = []; }
  const base = [
    `설명: ${prompt || '(글 설명 없음, 참고 그림을 보고 만드세요)'}`,
    '',
    '함께 보낸 그림',
    order,
    '',
    ...(opt.request ? [
      '사용자가 지금 결과를 보고 고쳐 달라고 한 점',
      opt.request,
      '',
      '- 위 요청을 가장 먼저, 빠짐없이 반영합니다. 요청이 설명·참고 그림과 다르면 요청을 따릅니다.',
      '- 요청에 없는 곳은 그림과 크게 다를 때만 고칩니다.',
      '- 요청을 지금 도구로 그대로 만들 수 없으면 가장 가까운 방법을 쓰고, 그 사실을 고친 곳 줄에 적습니다.',
    ] : []),
    '지금 설계를 그린 그림을 ' + (refs.length ? '참고 그림과 설명에' : '설명에') + ' 견주어 보고, 모양이 다른 곳을 고칩니다.',
    ...(refs.length ? ['- 먼저 참고 그림에서 몸통(껍질) 앞뒤 길이를 1로 놓고 몸통 폭·높이, 머리 길이·폭, 눈 지름, 다리마다 엉덩이에서 발끝까지 옆 거리, 바닥에서 몸 아래까지 높이를 어림합니다. 아래 "지금 설계를 잰 값"을 같은 기준으로 바꿔 견주고, 차이가 큰 것부터 고칩니다.'] : []),
    '- 코드 블록 앞에 다른 곳을 "- "로 시작하는 줄로 3~6개 적습니다(몸 비율, 부위 크기·위치·개수, 다리 길이·방향, 색 순서로 중요한 것부터). 참고 비율과 지금 비율 숫자를 함께 적습니다(예: "- 몸통 폭/길이 0.55 → 0.75: 껍질 반폭 키움"). 한 줄은 60자 안팎입니다.',
    '- 그다음 고친 설계 JSON 전체를 ```json 코드 블록 하나로 씁니다. 블록 뒤에는 아무것도 쓰지 않습니다.',
    '- "동작 …" 그림이 있으면 그 동작이 설명대로 보이는지 봅니다: 몸이 너무 기울거나 땅(그림 아래 바닥)에 파묻히지 않는지, 디딜 발이 땅에 닿는지, 든 발이 설명한 자리에 있는지. 다르면 그 동작의 keys·gait·feet를 고칩니다.',
    '- 이미 잘 맞는 곳은 바꾸지 않습니다. 틀(template)은 꼭 필요할 때만 바꿉니다.',
    '- 이 단계에서는 시스템 프롬프트의 "블록 밖에는 아무것도 쓰지 않습니다"보다 이 안내를 따릅니다.',
    '',
    ...(measures.length ? ['지금 설계를 잰 값(로우폴리 부품별 겉면 기준, cm, 앞 +Z, 왼쪽 +X, 바닥 y = 0)', ...measures.map((m) => `- ${m}`), ''] : []),
    '지금 설계',
    '```json',
    designJson.trim(),
    '```',
  ].join('\n');
  const system = SYSTEM();
  const attempts: { seconds: number; ok: boolean; reasons: string[] }[] = [];
  let last = '';
  let reasons: string[] = [];
  let diffs: string[] = [];
  const max = opt.maxAttempts ?? 4;
  for (let n = 1; n <= max; n++) {
    emit({ type: 'attempt', n });
    const ta = performance.now();
    const user = n === 1 ? base : `${base}\n\n고친 초안이 검사기에서 반려됐습니다. 이유를 보고 고친 설계 JSON 전체를 다시 쓰세요.\n반려 이유:\n${reasons.map((r) => `- ${r}`).join('\n')}\n\n반려된 초안:\n\`\`\`json\n${last}\n\`\`\``;
    let text: string;
    try { text = await askClaude(exe, system, user, images, opt.signal); } catch (e) { return emit({ type: 'error', message: e instanceof Error ? e.message : String(e), attempts }); }
    if (n === 1 || !diffs.length) diffs = extractDiffs(text);
    let raw: unknown;
    try { raw = extractJson(text); } catch (e) {
      reasons = [`답을 JSON으로 읽지 못했습니다: ${e instanceof Error ? e.message : e}. JSON 코드 블록 하나를 쓰세요.`];
      last = text.slice(0, 4000);
      attempts.push({ seconds: (performance.now() - ta) / 1000, ok: false, reasons });
      emit({ type: 'rejected', n, reasons });
      continue;
    }
    last = JSON.stringify(raw, null, 2);
    const r = checkDesign(raw, 'fast');
    logDraft('refine', n, text, r.reasons);
    attempts.push({ seconds: (performance.now() - ta) / 1000, ok: r.ok, reasons: r.reasons });
    if (r.ok && r.design) {
      const p = parseDesign(raw);
      return emit({ type: 'done', design: p.design!, designJson: serializeDesign(p.design!), diffs, attempts, seconds: (performance.now() - t0) / 1000 });
    }
    reasons = r.reasons.length ? r.reasons : ['검사기가 반려했습니다.'];
    emit({ type: 'rejected', n, reasons });
  }
  return emit({ type: 'error', message: `고친 설계가 ${max}번 안에 검사를 통과하지 못했습니다. 앞 설계를 그대로 둡니다. 마지막 반려 이유: ${reasons.join(' / ')}`, diffs, attempts });
}
