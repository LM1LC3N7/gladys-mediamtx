// -----------------------------------------------------------------------------
// The "streams" dashboard widget (pure): the streams added to Gladys, the ones
// without video first. When MediaMTX cannot be read, no old state is shown.
// -----------------------------------------------------------------------------

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';
import { CLASSES, LIMITS } from './constants.js';
import { T } from './i18n.js';

const ORDER = [
  CLASSES.OFFLINE,
  CLASSES.REMOVED,
  CLASSES.UNSURE,
  CLASSES.UNKNOWN,
  CLASSES.LIVE,
  CLASSES.STANDBY,
];
const COLORS = {
  [CLASSES.LIVE]: WIDGET_COLORS.SUCCESS,
  [CLASSES.STANDBY]: WIDGET_COLORS.INFO,
  [CLASSES.OFFLINE]: WIDGET_COLORS.DANGER,
  [CLASSES.REMOVED]: WIDGET_COLORS.DANGER,
  [CLASSES.UNSURE]: WIDGET_COLORS.WARNING,
  [CLASSES.UNKNOWN]: WIDGET_COLORS.NEUTRAL,
};
const TTL_SECONDS = 60;

const message = (text) => ({
  ttl_seconds: TTL_SECONDS,
  components: [{ type: 'text', variant: 'body', text }],
});

/**
 * @param {'unknown' | 'ok' | 'down'} reach
 * @param {Array<{ label: string, class: string, readers: number | null, rateIn: number | null }>} streams
 */
export function streamsWidget(reach, streams) {
  if (reach === 'down') return message(T.widget.down);
  if (streams.length === 0) return message(T.widget.empty);
  if (reach !== 'ok') return message(T.widget.waiting);
  const sorted = [...streams].sort(
    (a, b) =>
      ORDER.indexOf(a.class) - ORDER.indexOf(b.class) || a.label.localeCompare(b.label, 'en'),
  );
  const shown = sorted.slice(
    0,
    sorted.length > LIMITS.WIDGET_ROWS ? LIMITS.WIDGET_ROWS - 1 : sorted.length,
  );
  const items = shown.map((s) => ({
    label: s.label.slice(0, 40),
    value:
      s.class === CLASSES.LIVE ? T.widget.liveRow(s.readers, s.rateIn) : T.widget.classes[s.class],
    color: COLORS[s.class],
  }));
  if (sorted.length > shown.length) {
    items.push({
      label: '…',
      value: T.widget.more(sorted.length - shown.length),
      color: WIDGET_COLORS.NEUTRAL,
    });
  }
  const live = streams.filter((s) => s.class === CLASSES.LIVE).length;
  const offline = streams.filter((s) =>
    [CLASSES.OFFLINE, CLASSES.REMOVED].includes(s.class),
  ).length;
  const tiles = [
    { type: 'value', label: T.widget.live, value: live, icon: 'video' },
    {
      type: 'value',
      label: T.widget.offline,
      value: offline,
      icon: 'video-off',
      ...(offline > 0 ? { color: WIDGET_COLORS.DANGER } : {}),
    },
  ];
  // Unknown viewers of one stream: no total.
  if (streams.every((s) => s.readers !== null)) {
    tiles.push({
      type: 'value',
      label: T.widget.viewers,
      value: streams.reduce((sum, s) => sum + s.readers, 0),
      icon: 'eye',
    });
  }
  return { ttl_seconds: TTL_SECONDS, components: [...tiles, { type: 'status', items }] };
}
