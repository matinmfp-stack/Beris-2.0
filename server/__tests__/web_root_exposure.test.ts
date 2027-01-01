import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freePort } from './helpers/liveServer.ts';

const ROOT = process.cwd();
const START_ARGS = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts.start as string)
  .replace(/^node server\.ts/, '')
  .trim()
  .split(/\s+/)
  .filter(Boolean);

let child: ChildProcess | undefined;
let scratch: string;

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-web-'));
});

afterEach(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child!.once('exit', resolve));
    child.kill();
    await exited;
  }
  child = undefined;
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Runs server.ts as a person would on their own computer: no NODE_ENV and no HOST. */
async function start(cwd: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}): Promise<{ base: string; port: number }> {
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    SESSION_SECRET: 'web-root-test-secret-0123456789',
    BERIS_DB_PATH: path.join(scratch, 'data', 'business.db'),
  };
  for (const name of ['NODE_ENV', 'HOST', 'BERIS_SERVE_BUILT_CLIENT', 'VITEST', 'K_SERVICE', 'APP_URL', 'DISABLE_HMR']) delete env[name];
  Object.assign(env, extra);
  let output = '';
  child = spawn(process.execPath, [path.join(ROOT, 'server.ts'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.on('data', (chunk) => { output += String(chunk); });
  child.stderr?.on('data', (chunk) => { output += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 40_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server.ts exited early:\n${output}`);
    const up = await fetch(`${base}/api/health`).then((res) => res.ok, () => false);
    if (up) return { base, port };
    if (Date.now() > deadline) throw new Error(`server.ts did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

describe('what the web address gives away without signing in', () => {
  it('the development server sends the client only, never the data folder or the server code', async () => {
    const secret = `secret-${randomUUID()}`;
    const dataDir = path.join(ROOT, 'data');
    const hadDataDir = fs.existsSync(dataDir);
    fs.mkdirSync(dataDir, { recursive: true });
    const privateFile = path.join(dataDir, `.private-${randomUUID()}`);
    fs.writeFileSync(privateFile, `export default '${secret}';`);
    try {
      const { base } = await start(ROOT);
      const name = path.basename(privateFile);
      const fsPath = privateFile.split(path.sep).join('/').replace(/^\//, '');
      const leaked: string[] = [];
      for (const url of [
        `/data/${name}`,
        `/data/${name}?raw`,
        `/data/${name}?url`,
        `/data/${name}?import&raw`,
        `/%64ata/${name}`,
        `/src/../data/${name}`,
        `/src/%2e%2e/data/${name}`,
        `/@fs/${fsPath}`,
        `/@fs/${fsPath}?raw`,
      ]) {
        if ((await (await fetch(base + url)).text()).includes(secret)) leaked.push(url);
      }
      expect(leaked).toEqual([]);

      const serverCode = await (await fetch(`${base}/server/auth.ts`)).text();
      expect(serverCode).not.toContain('verifyPassword');

      // The client itself must still open.
      const page = await fetch(base, { headers: { Accept: 'text/html' } });
      expect(await page.text()).toContain('/src/main.tsx');
      const entry = await fetch(`${base}/src/main.tsx`);
      expect(entry.status).toBe(200);
      expect(await entry.text()).toContain('createRoot');
    } finally {
      fs.rmSync(privateFile, { force: true });
      if (!hadDataDir) fs.rmdirSync(dataDir);
    }
  }, 60_000);

  const outside = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  it.skipIf(!outside)('answers this computer only until HOST says otherwise', async () => {
    const { port } = await start(ROOT);
    const reachable = await fetch(`http://${outside}:${port}/api/health`).then(() => true, () => false);
    expect(reachable).toBe(false);
  }, 60_000);

  it.skipIf(!outside).each([
    ['Cloud Run', { K_SERVICE: 'beris' }],
    ['AI Studio, by its address', { APP_URL: 'https://example.run.app' }],
    ['AI Studio, by its editing mode', { DISABLE_HMR: 'true' }],
  ])('answers from outside the container on %s', async (_name, extra) => {
    const { port } = await start(ROOT, [], extra);
    expect((await fetch(`http://${outside}:${port}/api/health`)).status).toBe(200);
  }, 60_000);

  it('HOST still decides, and the placeholder address of .env.example opens nothing', async () => {
    const closed = await start(ROOT, [], { K_SERVICE: 'beris', HOST: '127.0.0.1' });
    expect(closed.port).toBeGreaterThan(0);
    if (outside) expect(await fetch(`http://${outside}:${closed.port}/api/health`).then(() => true, () => false)).toBe(false);
    child?.kill();
    const placeholder = await start(ROOT, [], { APP_URL: 'MY_APP_URL' });
    if (outside) expect(await fetch(`http://${outside}:${placeholder.port}/api/health`).then(() => true, () => false)).toBe(false);
  }, 60_000);

  it('npm start sends the built client, not the project folder', async () => {
    fs.mkdirSync(path.join(scratch, 'dist'));
    fs.writeFileSync(path.join(scratch, 'dist', 'index.html'), 'built client');
    fs.mkdirSync(path.join(scratch, 'data'));
    fs.writeFileSync(path.join(scratch, 'data', 'note.txt'), 'private text');
    const { base } = await start(scratch, START_ARGS);
    expect(await (await fetch(base)).text()).toBe('built client');
    expect(await (await fetch(`${base}/data/note.txt`)).text()).not.toContain('private text');
  }, 60_000);
});
