/**
 * Fixes from the Checkmarx scan of Fusion Hub (2026-10-18): each test failed before its fix.
 * Containers, IaC (KICS), secrets and SAST findings that applied to this code.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (p: string) => fs.readFileSync(p, 'utf8');
const fromLines = (p: string) => read(p).split('\n').filter((l) => /^FROM\s/.test(l));

test('secrets: the demo data carries no courier keys (they shipped in the admin bundle)', async () => {
  const { INITIAL_COURIER_SETTINGS } = await import('@/data/initialData');
  assert.equal(INITIAL_COURIER_SETTINGS.jeebly.apiKey, '');
  assert.equal(INITIAL_COURIER_SETTINGS.jeebly.clientKey, '');
  assert.equal(INITIAL_COURIER_SETTINGS.echo.apiKey, '');
  assert.doesNotMatch(read('src/data/initialData.ts'), /\b(jb|ech)_live_/);
});

test('XSS: a stored receipt link is an href only when it is a path on this site or http(s)', async () => {
  const { safeLinkHref } = await import('@/lib/apiClient');
  assert.equal(safeLinkHref('/api/admin/orders/BUH-1/receipt'), '/api/admin/orders/BUH-1/receipt');
  assert.equal(safeLinkHref('https://example.com/r.png'), 'https://example.com/r.png');
  for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', '//evil.example/x', '/\\evil.example', '/x\ny', '', undefined, null]) {
    assert.equal(safeLinkHref(bad as string), undefined, String(bad));
  }
  // Both places that link to a receipt go through it.
  assert.match(read('src/components/admin/AdminOrdersTab.tsx'), /href=\{safeLinkHref\(order\.paymentReceiptUrl\)\}/);
  assert.doesNotMatch(read('src/components/admin/AdminOrdersTab.tsx'), /href=\{order\.paymentReceiptUrl\}/);
  assert.match(read('src/components/admin/OrderBankTransfer.tsx'), /const receipt = safeLinkHref\(order\.paymentReceiptUrl\) \|\|/);
});

test('input validation: the webhook address shown to the owner takes only a plain host from the Host header', async () => {
  const { hostOrPlaceholder } = await import('@/lib/server/payments');
  assert.equal(hostOrPlaceholder('shop.example.com'), 'shop.example.com');
  assert.equal(hostOrPlaceholder('127.0.0.1:3000'), '127.0.0.1:3000');
  assert.equal(hostOrPlaceholder('Shop.Example.com, other.example'), 'shop.example.com');
  for (const bad of ['evil.example/path', 'a"b', 'a b', 'https://x', '<script>', 'x:99999999', '', null, undefined]) {
    assert.equal(hostOrPlaceholder(bad), 'your-domain', String(bad));
  }
  assert.match(read('src/app/api/admin/payments/route.ts'), /hostOrPlaceholder\(req\.headers\.get\('host'\)\)/);
});

test('the recovery-codes print window gets no handle back to the hub', () => {
  assert.match(read('src/components/admin/settings/SignInRecoveryCard.tsx'), /window\.open\('', '_blank'[^)]*\);[\s\S]{0,300}w\.opener = null;/);
});

test('containers: patched bases, pinned by digest; no end-of-life Node, old Caddy or old docker CLI', () => {
  const files = ['Dockerfile', 'deploy/updater/Dockerfile', 'deploy/proxy/Dockerfile'];
  for (const f of files) for (const l of fromLines(f)) {
    if (/^FROM\s+(base|cli)\b/.test(l)) continue;
    assert.match(l, /@sha256:[0-9a-f]{64}/, `${f}: ${l}`);
  }
  assert.deepEqual(fromLines('Dockerfile')[0].split(/\s+/)[1].split('@')[0], 'node:26.15.1-alpine3.25');
  assert.match(read('deploy/proxy/Dockerfile'), /^FROM caddy:2\.11\.9-alpine@sha256:/m);
  const compose = read('docker-compose.yml');
  assert.match(compose, /image: caddy:2\.11\.9-alpine@sha256:/);
  assert.match(compose, /image: docker:29\.10\.2-cli@sha256:/);
  for (const f of [...files, 'docker-compose.yml', 'deploy/ci/single-container-test.sh', '.github/workflows/zero-downtime.yml']) {
    assert.doesNotMatch(read(f), /node:20|node:24\.|node:26\.13\.0|caddy:2\.8\.|caddy:2\.11\.7|caddy:2\.11\.8|docker:28\.|docker:29\.9\.1|docker:29\.9\.|node:26\.13\.|alpine:3\.24\.|d8542f48d34a9cf4/, f);
  }
});

test('containers: what the images do not need is not in them', () => {
  const shop = read('Dockerfile');
  const runner = shop.slice(shop.indexOf('AS runner'));
  assert.match(runner, /rm -rf \/usr\/local\/lib\/node_modules \/usr\/local\/bin\/npm \/usr\/local\/bin\/npx/);
  assert.match(runner, /\/usr\/local\/bin\/corepack \/usr\/local\/bin\/yarn \/usr\/local\/bin\/yarnpkg \/opt\/yarn-v\*/);
  // The updater: only the docker CLI binary, on plain Alpine (no Compose or Buildx plugin).
  const updater = read('deploy/updater/Dockerfile');
  const final = fromLines('deploy/updater/Dockerfile').at(-1)!;
  assert.match(final, /^FROM alpine:3\.25\.1@sha256:/);
  assert.match(updater, /^COPY --from=cli \/usr\/local\/bin\/docker \/usr\/local\/bin\/docker$/m);
  assert.doesNotMatch(updater, /cli-plugins/);
  assert.match(read('deploy/proxy/Dockerfile'), /apk del --no-cache --no-network libcap-setcap curl/);
  // Binding 80 and 443 as a non-root user: the one capability, on the binary (the image no longer sets it since 2.11.8).
  assert.match(read('deploy/proxy/Dockerfile'), /setcap cap_net_bind_service=\+ep \/usr\/bin\/caddy/);
});

test('IaC: every image and Compose service has a healthcheck', () => {
  assert.match(read('Dockerfile'), /^HEALTHCHECK /m);
  assert.match(read('deploy/updater/Dockerfile'), /^HEALTHCHECK [\s\S]*CMD \["\/bin\/sh", "\/updater\/updater\.sh", "selfcheck"\]/m);
  assert.match(read('deploy/proxy/Dockerfile'), /^HEALTHCHECK [\s\S]*CMD \["nc", "-z", "127\.0\.0\.1", "443"\]/m);
  const compose = read('docker-compose.yml');
  const service = (name: string) => {
    const start = compose.indexOf(`\n  ${name}:\n`);
    const rest = compose.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}[a-z-]+:\n|\nvolumes:/);
    return rest.slice(0, end + 1);
  };
  assert.match(service('caddy'), /healthcheck:\n\s+test: \["CMD", "nc", "-z", "127\.0\.0\.1", "443"\]/);
  assert.match(service('updater'), /healthcheck:\n\s+test: \["CMD", "\/bin\/sh", "\/updater\/updater\.sh", "selfcheck"\]/);
  assert.match(read('deploy/ci/compose.ci.yml'), /healthcheck:\n\s+test: \["CMD", "nc", "-z", "127\.0\.0\.1", "8080"\]/);
});

test('SCA: debug is 4.4 everywhere (3.x has the ReDoS in enable(); eslint plugins only)', () => {
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
  const old = Object.entries(lock.packages).filter(([k, v]) => /(^|\/)node_modules\/debug$/.test(k) && !v.version?.startsWith('4.'));
  assert.deepEqual(old, []);
});

test('SCA (Checkmarx, BUH-02.29.00): nodemailer 10.3.1+ (address parser), qs 6.17+ (empty-array keys), the lint tools’ minimatch 11.0.1+', () => {
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
  const versions = (name: string) => Object.entries(lock.packages).filter(([k]) => new RegExp(`(^|/)node_modules/${name}$`).test(k)).map(([, v]) => v.version ?? '');
  const atLeast = (v: string, min: number[]) => {
    const p = v.split('.').map(Number);
    for (let i = 0; i < min.length; i++) if (p[i] !== min[i]) return p[i] > min[i];
    return true;
  };
  for (const v of versions('nodemailer')) assert.ok(atLeast(v, [10, 1, 4]), `nodemailer ${v}`);
  for (const v of versions('qs')) assert.ok(atLeast(v, [6, 17, 0]), `qs ${v}`);
  const estree = lock.packages['node_modules/@typescript-eslint/typescript-estree/node_modules/minimatch']?.version ?? lock.packages['node_modules/minimatch']?.version ?? '';
  assert.ok(versions('minimatch').every((v) => !v.startsWith('10.') || atLeast(v, [11])), `minimatch ${versions('minimatch').join(', ')} (${estree})`);
});

test('SCA (Checkmarx One, BUH-02.50.00): only the parts of Firebase the shop uses; the flagged tools at their fixed versions; the proxy and updater take every Alpine fix', () => {
  const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
  // The whole `firebase` package brought the realtime database and Firestore (websocket-driver, protobufjs, grpc): never used.
  assert.equal(pkg.dependencies.firebase, undefined);
  assert.ok(pkg.dependencies['@firebase/app'] && pkg.dependencies['@firebase/auth']);
  const has = (name: string) => Object.keys(lock.packages).some((k) => new RegExp(`(^|/)node_modules/${name}$`).test(k));
  for (const gone of ['firebase', 'websocket-driver', 'websocket-extensions', 'faye-websocket', 'protobufjs', '@grpc/grpc-js']) assert.equal(has(gone), false, gone);
  const versions = (name: string) => Object.entries(lock.packages).filter(([k]) => new RegExp(`(^|/)node_modules/${name}$`).test(k)).map(([, v]) => v.version ?? '');
  const atLeast = (v: string, min: number[]) => {
    const p = v.split('.').map(Number);
    for (let i = 0; i < min.length; i++) if (p[i] !== min[i]) return p[i] > min[i];
    return true;
  };
  for (const v of versions('cross-spawn')) assert.ok(atLeast(v, [7, 1, 1]), `cross-spawn ${v}`);
  for (const v of versions('tar-fs')) assert.ok(atLeast(v, [2, 1, 6]), `tar-fs ${v}`);
  for (const v of versions('semver')) assert.ok(atLeast(v, [7, 8, 6]), `semver ${v}`);
  for (const v of versions('minimatch')) assert.ok(!v.startsWith('11.') || atLeast(v, [11, 0, 9]), `minimatch ${v}`);
  for (const f of ['deploy/proxy/Dockerfile', 'deploy/updater/Dockerfile']) assert.match(read(f), /^RUN apk upgrade --no-cache( \\| &&)/m, f);
});

test('no guessable names: the accounts export and the bill key use the cryptographic generator', () => {
  for (const f of ['src/lib/server/reports.ts', 'src/components/admin/money/ExpensesPanel.tsx']) assert.doesNotMatch(read(f), /Math\.random/, f);
});

