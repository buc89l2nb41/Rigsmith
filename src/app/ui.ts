// 화면 틀: 패널 탭, 패널 접기, 단축키, 알림. 설계·렌더 상태는 건드리지 않고 버튼을 대신 누르기만 합니다.

const TAB_KEY = 'rigsmith.tab';
const PANEL_KEY = 'rigsmith.panelHidden';
const THEME_KEY = 'rigsmith.theme';

function setTheme(light: boolean) {
  document.body.classList.toggle('light', light);
  document.documentElement.style.colorScheme = light ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, light ? 'light' : 'dark'); } catch { /* 저장 못 해도 됩니다 */ }
}

/** 패널 탭을 바꿉니다(make | shape | rig | file). */
export function showTab(name: string) {
  const tabs = document.querySelectorAll<HTMLButtonElement>('#panel .tabs button');
  if (![...tabs].some((b) => b.dataset.tab === name)) return;
  tabs.forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  document.querySelectorAll<HTMLElement>('#panel [data-pane]').forEach((p) => p.classList.toggle('on', p.dataset.pane === name));
  try { localStorage.setItem(TAB_KEY, name); } catch { /* 저장 못 해도 됩니다 */ }
}

function setPanelHidden(hidden: boolean) {
  document.body.classList.toggle('panel-hidden', hidden);
  try { localStorage.setItem(PANEL_KEY, hidden ? '1' : '0'); } catch { /* 저장 못 해도 됩니다 */ }
}

let toastTimer = 0;
/** 위 가운데에 잠깐 알림을 띄웁니다. */
export function toast(text: string, kind: 'ok' | 'bad' | 'info' = 'info', ms = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = text;
  el.className = `show ${kind === 'info' ? '' : kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.className = kind === 'info' ? '' : kind; }, ms);
}

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
const click = (sel: string) => document.querySelector<HTMLButtonElement>(sel)?.click();

export function initUi() {
  document.querySelectorAll<HTMLButtonElement>('#panel .tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab!)));
  let saved = 'make';
  try { saved = localStorage.getItem(TAB_KEY) ?? 'make'; if (localStorage.getItem(PANEL_KEY) === '1') setPanelHidden(true); } catch { /* 기본값 */ }
  showTab(saved);
  try { if (localStorage.getItem(THEME_KEY) === 'light') setTheme(true); } catch { /* 기본 어두운 테마 */ }
  document.getElementById('themeBtn')?.addEventListener('click', () => setTheme(!document.body.classList.contains('light')));
  document.getElementById('panelToggle')?.addEventListener('click', () => setPanelHidden(!document.body.classList.contains('panel-hidden')));

  // 설명·고칠 점 칸에서 Ctrl+Enter로 바로 보냅니다.
  const submit = (area: string, btn: string) => document.getElementById(area)?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); click(btn); }
  });
  submit('promptText', '#promptBtn');
  submit('fixText', '#fixBtn');

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    const k = e.key.toLowerCase();
    const tab = ({ 1: 'make', 2: 'shape', 3: 'rig', 4: 'file' } as Record<string, string>)[k];
    if (tab) { setPanelHidden(false); showTab(tab); return; }
    if (k === '[') { setPanelHidden(!document.body.classList.contains('panel-hidden')); return; }
    const style = ({ q: 'clay', w: 'lowpolyPieces', e: 'lowpolyJoined' } as Record<string, string>)[k];
    if (style) { click(`#styleSeg button[data-style="${style}"]`); return; }
    if (k === 'r') { const next = document.querySelector('#mode button.on')?.getAttribute('data-mode') === 'surface' ? 'weight' : 'surface'; click(`#mode button[data-mode="${next}"]`); return; }
    if (k === 't') { setTheme(!document.body.classList.contains('light')); return; }
    if (k === 'b') { const cb = document.getElementById('skel') as HTMLInputElement | null; if (cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change', { bubbles: true })); } }
  });
}
