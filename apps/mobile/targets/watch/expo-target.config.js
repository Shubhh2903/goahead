module.exports = () => ({
  type: "watch",
  name: "OpenBotWatch",
  displayName: "GoAhead",
  bundleIdentifier: ".watchkitapp",
  deploymentTarget: "10.0",
  icon: "../../assets/icons/app-icon.png",
  frameworks: ["WatchConnectivity", "WidgetKit", "AVFoundation"],
  entitlements: {
    "com.apple.security.application-groups": ["group.com.multicodegenius.goahead.mobile"],
    "keychain-access-groups": ["$(AppIdentifierPrefix)com.multicodegenius.goahead.mobile.watch"],
  },
  colors: {
    $accent: "#FFFFFF",
  },
});
