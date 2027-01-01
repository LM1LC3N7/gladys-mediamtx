// -----------------------------------------------------------------------------
// Gladys devices (pure).
//
//   server  `ext:<selector>:server:main`: streams live and offline, readers,
//           rates. One server per integration: its id survives a new address.
//   stream  `ext:<selector>:stream:<encodeURIComponent(path name)>`: live,
//           readers, rates. The path name IS the identity: a path renamed in
//           MediaMTX is a new stream for Gladys.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { FEATURES, SERVER_ID, SERVER_TYPE, STREAM_TYPE } from './constants.js';
import { validName } from './mediamtx.js';

const readOnly = (extra) => ({
  read_only: true,
  has_feedback: false,
  keep_history: true,
  ...extra,
});
const counter = (name) =>
  readOnly({ name, category: C.COUNTER_SENSOR, type: T.SENSOR.INTEGER, min: 0, max: 100_000 });
const rate = (name) =>
  readOnly({
    name,
    category: C.DATARATE,
    type: T.DATARATE.RATE,
    unit: U.KILOBITS_PER_SECOND,
    min: 0,
    max: 100_000_000,
  });
// Read only, never a switch: a "turn everything off" takes every switch.
const binary = (name) =>
  readOnly({ name, category: C.UNKNOWN, type: T.SENSOR.BINARY, min: 0, max: 1 });

export const serverIds = (gladys) => gladys.externalIds(SERVER_TYPE, SERVER_ID);
export const streamIds = (gladys, name) =>
  gladys.externalIds(STREAM_TYPE, encodeURIComponent(name));

const device = (ids, name, model, features) => ({
  name,
  external_id: ids.device,
  model,
  should_poll: false,
  features: features.map(([key, f]) => ({ ...f, external_id: ids.feature(key) })),
});

export const buildServerDevice = (gladys) =>
  device(serverIds(gladys), 'MediaMTX', 'MediaMTX server', [
    [FEATURES.STREAMS_LIVE, counter('Streams live')],
    [FEATURES.STREAMS_OFFLINE, counter('Streams offline')],
    [FEATURES.READERS, counter('Viewers')],
    [FEATURES.RATE_IN, rate('Received')],
    [FEATURES.RATE_OUT, rate('Sent')],
  ]);

export const buildStreamDevice = (gladys, name) =>
  device(streamIds(gladys, name), name, 'MediaMTX stream', [
    [FEATURES.LIVE, binary('Live')],
    [FEATURES.READERS, counter('Viewers')],
    [FEATURES.RATE_IN, rate('Received')],
    [FEATURES.RATE_OUT, rate('Sent')],
  ]);

/** The path name of a stream device of this integration, or null. */
export function streamNameOf(gladys, externalId) {
  const prefix = gladys.externalId(`${STREAM_TYPE}:`);
  if (typeof externalId !== 'string' || !externalId.startsWith(prefix)) return null;
  try {
    const name = decodeURIComponent(externalId.slice(prefix.length));
    return validName(name) && streamIds(gladys, name).device === externalId ? name : null;
  } catch {
    return null;
  }
}

/** The devices created in Gladys: { server: external id | null, streams: [{ name, externalId, label }] }. */
export function createdDevices(gladys) {
  const streams = [];
  let server = null;
  for (const d of gladys.devices ?? []) {
    const externalId = d?.external_id;
    if (externalId === serverIds(gladys).device) server = externalId;
    const name = streamNameOf(gladys, externalId);
    if (name !== null) streams.push({ name, externalId, label: d.name || name });
  }
  return { server, streams };
}
