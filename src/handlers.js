// -----------------------------------------------------------------------------
// The SDK handlers, wired to the app. Shared by index.js and the tests, so the
// tests run the exact wiring of the container.
// -----------------------------------------------------------------------------

import { ACTIONS, WIDGET_STREAMS } from './constants.js';

export function registerHandlers(gladys, app, logger) {
  gladys.onScanRequest(() => app.scan());
  gladys.onDeviceCreated((device) => app.deviceCreated(device));
  gladys.onDeviceUpdated((device) => app.deviceUpdated(device));
  gladys.onDeviceDeleted((device) => app.deviceDeleted(device));

  gladys.onWidgetGet(WIDGET_STREAMS, () => app.widget());

  gladys.onAction(ACTIONS.TEST, () => app.testConnection());

  // Configuration saved by the user: a refused account is tried again.
  gladys.onConfigUpdated((config) => app.configUpdated(config));

  // Connection lifecycle (also after every reconnection to Gladys). A failed
  // getConfig() is tried again, spaced, without end (src/app.js).
  gladys.on('connected', async () => {
    try {
      await app.connectedWith(() => gladys.getConfig());
    } catch (err) {
      logger?.error('MediaMTX: start failed', err);
    }
  });
}
