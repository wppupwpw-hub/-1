// حراسة التطبيق الأصلي: الإعدادات متسقة، والحزمة المُولَّدة محدّثة، ومفتاح التوقيع والـ workflow موجودان.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { buildSync } from 'esbuild';

const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');

test('capacitor.config.json: الرابط https، والتنقل مقيّد بنفس المضيف، وwww موجود', () => {
  const c = JSON.parse(read('capacitor.config.json'));
  const url = new URL(c.server.url);
  assert.equal(url.protocol, 'https:');
  assert.ok(c.server.allowNavigation.includes(url.hostname));
  assert.equal(c.server.cleartext, false);
  assert.match(c.appId, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
  assert.ok(existsSync(new URL(`${c.webDir}/index.html`, root)));
});

test('lib/ble-native.bundle.js محدّثة ومطابقة لما يبنيه esbuild من المصدر', () => {
  const built = buildSync({ entryPoints: ['lib/ble-native.js'], bundle: true, format: 'iife', minify: true, target: 'es2020', write: false }).outputFiles[0].text;
  assert.equal(read('lib/ble-native.bundle.js'), built, 'شغّل: npm run build:native-ble');
  assert.match(built, /StationNativeBle/);
  assert.match(built, /BluetoothLe/);
});

test('الـ workflow: JDK 21، مفتاح ثابت، assembleDebug، ونشر في Releases', () => {
  const y = read('.github/workflows/android.yml');
  assert.match(y, /java-version: 21/);
  assert.match(y, /native\/debug\.keystore/);
  assert.match(y, /assembleDebug/);
  assert.match(y, /gh release create android-latest/);
  assert.match(y, /contents: write/);
  assert.ok(existsSync(new URL('native/debug.keystore', root)));
});

test('الأيقونات المصدرية موجودة، وmanifest الأندرويد لا يُرفع (يُولَّد)', () => {
  for (const f of ['icon-only.png', 'icon-foreground.png', 'icon-background.png']) assert.ok(existsSync(new URL(`assets/${f}`, root)), f);
  assert.match(read('.gitignore'), /^android\/$/m);
});

test('Vercel لا يثبّت حزم التطوير (Capacitor/jsdom) عند نشر الموقع', () => {
  assert.equal(JSON.parse(read('vercel.json')).installCommand, 'npm install --omit=dev');
});
