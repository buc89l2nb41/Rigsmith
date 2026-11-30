// 검사기를 웹 워커에서 돌립니다(빠른 검사 몇 초 동안 화면이 멈추지 않게).
import { checkDesign, formatReport } from '../core/checks/index.ts';

self.onmessage = (e: MessageEvent<{ design: unknown; level: 'fast' | 'full' }>) => {
  try {
    const r = checkDesign(e.data.design, e.data.level);
    (self as unknown as Worker).postMessage({ ok: true, passed: r.ok, items: r.items, reasons: r.reasons, seconds: r.seconds, text: formatReport(r) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
