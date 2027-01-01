// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here. The version is
// never pinned (the Release workflow bumps it): only its shape and agreement.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEFAULT_CONFIG } from '../src/config.js';
import { ACTIONS, POLL_INTERVAL, REASONS, TRIGGERS, WIDGET_STREAMS } from '../src/constants.js';
import { buildServerDevice, buildStreamDevice } from '../src/devices.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const handlers = read('src/handlers.js');

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, entry] of node.entries()) yield* texts(entry, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

const devices = (gladys) => [
  buildServerDevice(gladys),
  buildStreamDevice(gladys, 'house/front-door'),
];

test('the store basics; one version everywhere (semver, never pinned)', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.gladys_version, '>=5.1.0');
  assert.ok(manifest.name.length <= 30);
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.name, 'gladys-mediamtx');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-mediamtx:${manifest.version}`);
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.deepEqual(manifest.transports, ['local']);
  assert.equal(manifest.countries, undefined, 'the whole world');
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    const docs = read(`docs/${lang}.md`);
    assert.ok(docs.length >= 300, `docs/${lang}.md is too short for the store`);
    assert.match(
      docs,
      /not\s+affiliated\s+with\s+the\s+MediaMTX|sans\s+lien\s+avec\s+le\s+projet\s+MediaMTX/i,
    );
    assert.match(
      docs,
      /never\s+tested\s+with\s+a\s+real\s+camera|jamais\s+testé\s+avec\s+une\s+vraie\s+caméra/i,
    );
  }
  assert.match(manifest.config_schema[0].description.fr, /Jamais testé avec une vraie caméra/);
  assert.match(manifest.config_schema[0].description.en, /Never tested with a real camera/);
});

test('every text is in English and French', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
});

test('the password: a secret field without default, described as the rules ask', () => {
  const secrets = manifest.config_schema.filter((f) => f.type === 'secret');
  assert.deepEqual(
    secrets.map((f) => f.key),
    ['password'],
  );
  for (const field of secrets) {
    assert.ok(!('default' in field), 'never a default on a secret');
    assert.match(field.description.fr, /Gardé par Gladys dans sa base, jamais réaffiché/);
    assert.match(field.description.en, /Kept by Gladys in its database, never shown again/);
    assert.doesNotMatch(JSON.stringify(field), /chiffr|encrypt|hach|hash/i);
  }
});

test('the configuration matches the code', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    assert.ok(fields[key], `${key} is not in the config_schema`);
    assert.deepEqual(fields[key].default ?? '', value, key);
  }
  for (const field of manifest.config_schema.filter((f) => f.default !== undefined)) {
    assert.ok(field.key in DEFAULT_CONFIG, `${field.key} has no default in the code`);
  }
  assert.equal(fields.url.required, true);
  assert.deepEqual(
    [fields.poll_interval.min, fields.poll_interval.max, fields.poll_interval.default],
    [POLL_INTERVAL.min, POLL_INTERVAL.max, POLL_INTERVAL.default],
  );
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    for (const lang of ['en', 'fr']) {
      assert.ok(section.description[lang].length <= 1000, `${section.key}.${lang}`);
    }
    assert.ok((section.links ?? []).every((l) => l.url.startsWith('https://')));
  }
  assert.ok(!manifest.config_schema.some((f) => f.key.startsWith('gladys_')), 'no gladys_ key');
});

test('the option on the settings of the streams: what is read, and what is lost without it', () => {
  const field = manifest.config_schema.find((f) => f.key === 'detect_on_demand');
  assert.deepEqual([field.type, field.default, field.required], ['boolean', true, false]);
  assert.match(
    field.description.en,
    /password of the camera.*1\.21\.4.*https:\/\/.*does not start/,
  );
  assert.match(
    field.description.fr,
    /mot de passe de la caméra.*1\.21\.4.*https:\/\/.*ne lance pas/,
  );
  const [cut] = manifest.scene_triggers;
  assert.match(cut.description.en, /option unticked, or settings refused/);
  assert.match(cut.description.fr, /option décochée, ou réglages refusés/);
  for (const lang of ['en', 'fr']) {
    const docs = read(`docs/${lang}.md`);
    for (const word of ['1.20.1', '1.21.4', '`runOnDemand`', '/v3/config/paths/get/']) {
      assert.ok(docs.includes(word), `docs/${lang}.md: ${word}`);
    }
  }
});

test('the actions are the ones the code handles', () => {
  assert.deepEqual(manifest.actions.map((a) => a.key).sort(), Object.values(ACTIONS).sort());
  for (const name of Object.keys(ACTIONS)) {
    assert.ok(handlers.includes(`onAction(ACTIONS.${name}`), `ACTIONS.${name} has no handler`);
  }
});

test('triggers and widget: the keys and reasons of the code', () => {
  assert.deepEqual(
    manifest.scene_triggers.map((x) => x.key).sort(),
    Object.values(TRIGGERS).sort(),
  );
  const reason = manifest.scene_triggers[0].fields.find((f) => f.key === 'reason');
  assert.deepEqual(reason.options.map((o) => o.value).sort(), Object.values(REASONS).sort());
  assert.deepEqual(
    manifest.widgets.map((w) => w.key),
    [WIDGET_STREAMS],
  );
  assert.ok(handlers.includes('onWidgetGet(WIDGET_STREAMS'));
});

test('read only: no scene action, no container, no network scan', () => {
  assert.deepEqual(manifest.categories, ['security', 'servers']);
  assert.equal(manifest.keywords, undefined);
  for (const key of ['network_discovery', 'containers', 'scene_actions']) {
    assert.equal(manifest[key], undefined, key);
  }
  for (const device of devices(createFakeGladys())) {
    assert.ok(device.features.every((f) => f.read_only === true));
  }
});

test('the devices: no switch, no option list, every field the core stores', () => {
  for (const device of devices(createFakeGladys())) {
    for (const feature of device.features) {
      assert.notEqual(feature.category, 'switch');
      assert.equal(feature.supported_options, undefined);
      assert.ok(feature.name && feature.name === feature.name.trim());
      for (const key of ['min', 'max', 'read_only', 'has_feedback']) {
        assert.ok(feature[key] !== undefined && feature[key] !== null, feature.external_id);
      }
    }
  }
});

test('units only from the core list, for their category', () => {
  const core = '/home/claude/code/Gladys/server/utils/constants.js';
  if (!existsSync(core)) return;
  const { DEVICE_FEATURE_UNITS_BY_CATEGORY } = createRequire(import.meta.url)(core);
  for (const device of devices(createFakeGladys())) {
    for (const f of device.features.filter((x) => x.unit)) {
      assert.ok(DEVICE_FEATURE_UNITS_BY_CATEGORY[f.category]?.includes(f.unit), f.external_id);
    }
  }
});

test('the Discovery is accepted by the fake Gladys (categories, types, units)', async () => {
  const gladys = createFakeGladys();
  await gladys.connect();
  await gladys.publishDiscoveredDevices(devices(gladys));
  assert.equal(gladys.fake.discoveredDevices.length, 2);
  await gladys.disconnect();
});
