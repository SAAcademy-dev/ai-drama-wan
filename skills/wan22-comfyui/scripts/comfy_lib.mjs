// comfy_lib.mjs - tts_run.mjs / talk_run.mjs 가 함께 쓰는 ComfyUI HTTP 도우미. Node 18+ 기본 기능만 사용.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const log = (...a) => console.log(`[${new Date().toLocaleTimeString()}]`, ...a);
export const readJson = async (p, fallback) => {
  try { return JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (e) { if (fallback !== undefined) return fallback; throw new Error(`${p} 를 읽을 수 없습니다: ${e.message}`); }
};
export const exists = p => fs.access(p).then(() => true, () => false);

export class Comfy {
  constructor(url) { this.url = url; this.assetMap = null; this.info = null; }

  // ComfyUI Desktop 은 8000 또는 8188, 수동 설치는 8188
  static async connect(url) {
    const cands = url ? [url] : ['http://127.0.0.1:8000', 'http://127.0.0.1:8188'];
    for (const u of cands) {
      const c = new Comfy(u.replace(/\/$/, ''));
      try { await c.api('/system_stats'); return c; } catch { /* next */ }
    }
    throw new Error(`ComfyUI 에 연결할 수 없습니다 (${cands.join(', ')}). ComfyUI 앱을 먼저 켜세요.`);
  }

  async api(pathname, init) {
    const res = await fetch(this.url + pathname, init);
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    if (!res.ok) throw new Error(`${pathname} -> HTTP ${res.status}: ${typeof body === 'string' ? body.slice(0, 400) : JSON.stringify(body).slice(0, 1500)}`);
    return body;
  }

  async objectInfo() { if (!this.info) this.info = await this.api('/object_info'); return this.info; }

  async hasNodes(...names) {
    const info = await this.objectInfo();
    const missing = names.filter(n => !info[n]);
    if (missing.length) throw new Error(`ComfyUI 에 노드가 없습니다: ${missing.join(', ')}. SKILL.md 의 설치 안내를 따르세요.`);
  }

  // 같은 내용이면 같은 이름으로 올려 중복 업로드를 막는다
  async upload(file, subfolder = 'wan_talk') {
    const buf = await fs.readFile(file);
    const h = createHash('sha1').update(buf).digest('hex').slice(0, 10);
    const name = `${path.basename(file, path.extname(file))}-${h}${path.extname(file)}`;
    const fd = new FormData();
    fd.append('image', new Blob([buf]), name);
    fd.append('type', 'input');
    fd.append('subfolder', subfolder);
    fd.append('overwrite', 'true');
    const r = await this.api('/upload/image', { method: 'POST', body: fd });
    return r.subfolder ? `${r.subfolder}/${r.name}` : r.name;
  }

  // 에셋 API 로 올린 모델은 해시 이름으로 저장된다. 원래 이름 -> 저장 이름
  async resolveModelNames(wf) {
    if (!this.assetMap) {
      this.assetMap = {};
      try {
        let offset = 0;
        for (let page = 0; page < 20; page++) {
          const a = await this.api(`/api/assets?limit=500&offset=${offset}`);
          for (const x of a.assets || []) {
            const fn = x.metadata?.filename || x.loader_path;
            if (x.name && fn && x.name !== fn && (x.tags || []).includes('models')) this.assetMap[x.name] = fn;
          }
          if (!a.has_more) break;
          offset += (a.assets || []).length;
        }
      } catch { /* assets API 없는 버전 */ }
    }
    for (const node of Object.values(wf)) {
      for (const [k, v] of Object.entries(node.inputs || {})) {
        if (typeof v === 'string' && this.assetMap[v]) node.inputs[k] = this.assetMap[v];
      }
    }
  }

  async run(wf, { timeoutMin = 90, label = '' } = {}) {
    await this.resolveModelNames(wf);
    const r = await this.api('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: wf, client_id: 'wan22-talk' }) });
    if (r.node_errors && Object.keys(r.node_errors).length) throw new Error(`워크플로 오류: ${JSON.stringify(r.node_errors).slice(0, 1500)}`);
    const limit = Date.now() + timeoutMin * 60_000;
    let last = Date.now();
    while (Date.now() < limit) {
      const h = (await this.api(`/history/${r.prompt_id}`))[r.prompt_id];
      if (h) {
        const st = h.status || {};
        if (st.status_str === 'error') {
          const m = (st.messages || []).find(x => x[0] === 'execution_error')?.[1];
          throw new Error(`ComfyUI 실행 오류${m ? `: ${m.node_type} - ${m.exception_message}` : ''}`);
        }
        if (st.completed || h.outputs) return h;
      }
      if (Date.now() - last > 60_000) { last = Date.now(); log(`  ...${label} 진행 중`); }
      await sleep(3000);
    }
    throw new Error(`${timeoutMin}분 안에 끝나지 않았습니다`);
  }

  outputs(hist, re) {
    const files = [];
    for (const [nodeId, out] of Object.entries(hist.outputs || {})) {
      for (const v of Object.values(out)) if (Array.isArray(v)) for (const f of v) if (f?.filename && f.type !== 'temp') files.push({ nodeId, ...f });
    }
    return re ? files.filter(f => re.test(f.filename)) : files;
  }

  async download(f, dest) {
    const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' });
    const res = await fetch(`${this.url}/view?${q}`);
    if (!res.ok) throw new Error(`/view ${f.filename} -> HTTP ${res.status}`);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
  }

  async free() {
    try { await this.api('/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) }); } catch { /* ignore */ }
  }
}

// FLAC STREAMINFO 에서 길이(초)를 읽는다
export async function flacSeconds(file) {
  const b = await fs.readFile(file);
  if (b.toString('ascii', 0, 4) !== 'fLaC') return null;
  const si = b.subarray(8, 8 + 34);
  const sampleRate = (si[10] << 12) | (si[11] << 4) | (si[12] >> 4);
  const total = ((si[13] & 0x0f) * 2 ** 32) + si.readUInt32BE(14);
  return sampleRate ? total / sampleRate : null;
}

// WAV(PCM) 길이(초)
export async function wavSeconds(file) {
  const b = await fs.readFile(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF') return null;
  let off = 12, byteRate = 0, dataLen = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4), len = b.readUInt32LE(off + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(off + 16);
    if (id === 'data') { dataLen = len; break; }
    off += 8 + len + (len % 2);
  }
  return byteRate ? dataLen / byteRate : null;
}

export async function audioSeconds(file) {
  return (await flacSeconds(file)) ?? (await wavSeconds(file));
}
