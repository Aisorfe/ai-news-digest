const { withEntitlementsPlist } = require('expo/config-plugins');

// Expo Notifications is used only for notifications scheduled on the device.
// Local notifications do not need an APNs entitlement or a paid Apple team.
module.exports = (config) =>
  withEntitlementsPlist(config, (config) => {
    delete config.modResults['aps-environment'];
    return config;
  });
