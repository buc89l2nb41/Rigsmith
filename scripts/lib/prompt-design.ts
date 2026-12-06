// 프롬프트 → 설계 JSON: 이 PC에 로그인된 Claude Code(Claude 데스크톱 앱에 들어 있는 것)를 불러 설계를 쓰게 하고,
// 검사기(빠른 검사)가 통과시킬 때까지 반려 이유를 돌려주며 최대 4번 쓰게 합니다.
//  - 유료 API 키를 쓰지 않습니다: Claude Code의 로그인(구독)만 씁니다. ANTHROPIC_API_KEY는 넘기지 않습니다.
//  - Claude Code에는 도구·MCP·세션 저장을 모두 끄고, 설계 형식만 담은 짧은 시스템 프롬프트를 줍니다(파일을 읽거나 고치지 않음).
// 참고 그림(최대 3장)을 함께 보내면 그림의 비율·모양·색을 설계에 옮기게 합니다.
// 화면(npm run dev)의 "프롬프트로 만들기"와 명령줄이 씁니다.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkDesign } from '../../src/core/checks/index.ts';
import { type Design, defaultDesign, designSchemaText, parseDesign, serializeDesign } from '../../src/core/design.ts';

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
  '- 틀 부품만으로 모양이 모자라면 parts로 도형을 더하거나 크기를 바꿀 수 있습니다(예: 딱정벌레의 둥근 등껍질). 필요할 때만 씁니다.',
  '- 색은 설명에 맞춰 palette에 "#rrggbb"로 적습니다.',
  '- name은 설명을 나타내는 영문 이름(PascalCase, 40자 이하)입니다.',
  '- style은 사용자가 각진·로우폴리를 말하면 "lowpolyPieces", 아니면 "clay"입니다. "generated"는 쓰지 않습니다.',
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

export interface PromptEvent { type: 'attempt' | 'rejected' | 'done' | 'error'; n?: number; reasons?: string[]; design?: Design; designJson?: string; seconds?: number; message?: string; attempts?: { seconds: number; ok: boolean; reasons: string[] }[] }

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
