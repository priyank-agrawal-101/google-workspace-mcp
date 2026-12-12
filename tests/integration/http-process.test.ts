import { expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

it('runs the production HTTP entrypoint after stdin closes and shuts down on SIGTERM', async () => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address(); const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const dir = await mkdtemp(join(tmpdir(), 'mcp-http-process-'));
  const key = randomBytes(32).toString('base64');
  const child = spawn(process.execPath, ['--import', 'tsx', resolve('src/index.ts')], { stdio: ['pipe', 'pipe', 'pipe'], env: {
    PATH: process.env.PATH, NODE_ENV: 'production', ENV_FILE: resolve('tests/nonexistent-env-file'),
    MCP_TRANSPORT: 'streamable-http', CREDENTIAL_STORE: 'encrypted-file', CREDENTIAL_ENCRYPTION_KEY: key,
    APP_DATA_DIR: dir, MCP_PUBLIC_URL: 'https://railway.test/mcp', MCP_AUTH_ISSUER: 'https://issuer.invalid/',
    MCP_AUTH_ALLOWED_CLIENT_IDS: 'backend', MCP_HOST: '127.0.0.1', PORT: String(port), MCP_SHUTDOWN_TIMEOUT_MS: '1000',
  } });
  let stdout = '', stderr = ''; child.stdout.on('data', x => { stdout += String(x); }); child.stderr.on('data', x => { stderr += String(x); });
  const exit = once(child, 'exit');
  const health = () => new Promise<number | undefined>((resolve, reject) => {
    const req = request(`http://127.0.0.1:${port}/readyz`, { headers: { Host: 'railway.test' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if (await health() === 200) { ready = true; break; } } catch { /* Wait for startup. */ } await new Promise(r => setTimeout(r, 25)); }
    expect(ready).toBe(true); child.stdin.end();
    await new Promise(r => setTimeout(r, 50)); expect(await health()).toBe(200);
    child.kill('SIGTERM'); expect((await exit)[0]).toBe(0);
    expect(stdout).toBe(''); expect(stderr).not.toContain(key);
  } finally { child.kill('SIGKILL'); await rm(dir, { recursive: true, force: true }); }
});
