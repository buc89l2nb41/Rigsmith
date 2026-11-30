// MCP 서버를 실제 클라이언트로 띄워 도구를 불러 봅니다(확인용).
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'scripts/mcp/server.ts'] });
const client = new Client({ name: 'rigsmith-test', version: '0.0.1' });
await client.connect(transport);
const tools = await client.listTools();
console.log('도구:', tools.tools.map((t) => t.name).join(', '));
const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

const schema = await client.callTool({ name: 'rigsmith_schema', arguments: {} });
console.log('--- schema 앞부분\n' + text(schema).split('\n').slice(0, 4).join('\n'));

const bad = { name: 'Miner', body: { shoulderWidth: 0.7, legLength: 0.6 }, palette: { shirt: 'red' } };
const r1 = await client.callTool({ name: 'rigsmith_check', arguments: { design: bad } });
console.log('--- 잘못된 설계\n' + text(r1));

const good = { name: 'Miner', body: { shoulderWidth: 0.46, legLength: 0.7, torsoDepth: 0.27, limbThickness: 0.19 }, palette: { shirt: '#c27a3a', pants: '#3d4a5c' } };
const r2 = await client.callTool({ name: 'rigsmith_check', arguments: { design: good } });
console.log('--- 고친 설계\n' + text(r2));

const t0 = Date.now();
const img = await client.callTool({ name: 'rigsmith_render', arguments: { design: good, view: 'three-quarter' } });
const im = (img.content as any[]).find((c) => c.type === 'image');
writeFileSync('bench-out/mcp/miner.png', Buffer.from(im.data, 'base64'));
console.log(`--- 그림 ${Date.now() - t0}ms, ${text(img)}`);

if (process.argv[2] === 'save') {
  const t1 = Date.now();
  const s = await client.callTool({ name: 'rigsmith_save', arguments: { design: good } }, undefined, { timeout: 300000 });
  console.log(`저장 ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  console.log('--- 저장\n' + text(s).split('\n')[0]);
}
await client.callTool({ name: 'rigsmith_note_human', arguments: { name: 'Miner', what: '시험 기록' } });
console.log('--- 기록\n' + text(await client.callTool({ name: 'rigsmith_log', arguments: {} })));
await client.close();
