210 of 211 covered, 50 proven live

# WiZ coverage

This inventory covers WiZ Android app build 302 and the local methods in the WiZ protocol references. “Transport only” means the command and request transport passed a fake test, and the vendor request body still needs a representative capture. Those rows stay outside the covered count. Live proof is counted separately.

WiZ manual pairing reads `/device` over HTTP on TCP port 80. It checks the full
bulb MAC before sending settings and confirms the bulb again after it joins the
home network. The CLI can retry the identity read if the setup connection drops.
WiZ uses UDP port 38899 for local device communication. [Manual pairing
reference](https://github.com/50ck/wiz/blob/main/src/wiz/protocol.py) and
[WiZ network guide](https://assets.wizconnected.com/manuals/WiZ-Network-Configuration-v2-01162024.pdf#page=7).

| Capability | API | Command | Tested with fakes | Proven live |
|---|---|---|---|---|
| Discover WiZ bulbs | Local | `wiz discover` | Yes | Yes |
| Read device identity and system configuration | Local | `wiz get-system-config` | Yes | Yes |
| Read light and fan state | Local | `wiz get-pilot` | Yes | Yes |
| Read one output on a two-output lamp | Local | `wiz get-pilot --head` | Yes | No |
| Change light, color, scene and fan fields | Local | `wiz set-pilot-fields` | Yes | Yes |
| Change power by device name, address or MAC | Local | `wiz on or off` | Yes | Yes |
| Change settings without switching on | Local | `wiz set-state` | Yes | No |
| Read model capabilities | Local | `wiz get-model-config` | Yes | Yes |
| Read user defaults | Local | `wiz get-user-config` | Yes | Yes |
| Read Wi-Fi details | Local | `wiz get-wifi-config` | Yes | Yes |
| Read metered power | Local | `wiz get-power` | Yes | No |
| Set user defaults and ranges | Local | `wiz set-user-config` | Yes | No |
| Set system configuration | Local | `wiz set-system-config` | Yes | No |
| Set model configuration | Local | `wiz set-model-config` | Yes | No |
| Pulse brightness | Local | `wiz pulse` | Yes | No |
| Apply a local effect | Local | `wiz set-effect` | Yes | No |
| Send an ambience frame | Local | `wiz sync-ambience` | Yes | No |
| Restart a bulb | Local | `wiz reboot` | Yes | No |
| Factory reset a bulb | Local | `wiz factory-reset` | Yes | No |
| Read firmware and update status | Local | `wiz firmware status` | Yes | Yes |
| Request a firmware update | Local | `wiz firmware update` | Yes | No |
| Register and cancel a listener | Local | `wiz watch` | Yes | No |
| Receive and acknowledge state updates | Local | `wiz watch` | Yes | No |
| Receive startup report | Local | `wiz watch` | Yes | No |
| Receive firmware progress report | Local | `wiz watch` | Yes | No |
| Receive SpaceSense motion telemetry | Local | `wiz watch` | Yes | No |
| Manually pair or reconnect a bulb over Wi-Fi | Local | `wiz doctor --repair` | Yes | Yes |
| Pair a bulb with Bluetooth | Local | Needs a compatible bulb and an authorized Bluetooth capture | No | No |
| Pair a bulb with Smart Pairing broadcasts | Local | `wiz smart-pair` | Yes | No |
| Sign in with a WiZ access token | Cloud | `wiz login --paste` | Yes | No |
| Sign in with Google | Cloud | `wiz login --google` | Yes | No |
| Renew a WiZ access token | Cloud | `wiz whoami (automatic)` | Yes | Yes |
| List cloud bulbs and their status | Cloud | `wiz bulb list` | Yes | Yes |
| List devices across local and cloud | Cloud | `wiz devices` | Yes | Yes |
| Read a device by name, MAC or address | Cloud | `wiz status` | Yes | Yes |
| Check configuration, account and bulbs | Cloud | `wiz doctor` | Yes | Yes |
| Export the local security key to the credential store | Cloud | `wiz local-key export` | Yes | No |
| List homes in the account | Cloud | `wiz home list` | Yes | Yes |
| List groups in a home | Cloud | `wiz group list` | Yes | Yes |
| List room quick controls | Cloud | `wiz quick-action list` | Yes | Yes |
| List schedules in a home | Cloud | `wiz schedule list` | Yes | Yes |
| List schedule groups in a home | Cloud | `wiz schedule-group list` | Yes | Yes |
| List circadian rhythms in a home | Cloud | `wiz rhythm list` | Yes | Yes |
| updateAccessoryTargets | Cloud | `wiz app call updateAccessoryTargets <accessory> --data @payload.json` | Yes | No |
| updateAccessory | Cloud | `wiz app call updateAccessory <accessory> --data @payload.json` | Yes | No |
| getAccessories | Cloud | `wiz app call getAccessories <home>` | Yes | Yes |
| createAccessory | Cloud | `wiz app call createAccessory --data @payload.json` | Yes | No |
| stopAccessoryPairing | Cloud | `wiz app call stopAccessoryPairing <room> --data @payload.json` | Yes | No |
| startAccessoryPairing | Cloud | `wiz app call startAccessoryPairing <room> --data @payload.json` | Yes | No |
| deleteAccessory | Cloud | `wiz app call deleteAccessory <accessory>` | Yes | No |
| getAccessoryModels | Cloud | `wiz app call getAccessoryModels <models>` | Yes | No |
| deleteActivity | Cloud | `wiz app call deleteActivity <activity>` | Yes | No |
| getActivityDates | Cloud | `wiz app call getActivityDates <home> <type> --data @payload.json` | Yes | No |
| getActivities | Cloud | `wiz app call getActivities <home> <type> --data @payload.json` | Yes | No |
| pilotCamera | Cloud | `wiz app call pilotCamera <camera> --data @payload.json` | Yes | No |
| updateCamera | Cloud | `wiz app call updateCamera <camera> --mac <mac> --data @payload.json` | Yes | No |
| createCameraApPairingCredentials | Cloud | `wiz app call createCameraApPairingCredentials --save-as <name> --data @payload.json` | Yes | No |
| deleteCameraEvent | Cloud | `wiz app call deleteCameraEvent <camera> <event>` | Yes | No |
| queryCameraEventsByCameraIdAndExternalId | Cloud | `wiz app call queryCameraEventsByCameraIdAndExternalId <camera> <event>` | Yes | No |
| getVideoClipUrl | Cloud | `wiz app call getVideoClipUrl <camera> <event> --save-as <name>` | Yes | No |
| getCameraCredentials | Cloud | `wiz app call getCameraCredentials <camera> <type> --save-as <name>` | Yes | No |
| getCamera | Cloud | `wiz app call getCamera <camera> --mac <mac>` | Yes | No |
| formatSdcard | Cloud | `wiz app call formatSdcard <camera>` | Yes | No |
| resetCamera | Cloud | `wiz app call resetCamera <camera> --mac <mac>` | Yes | No |
| deleteCamera | Cloud | `wiz app call deleteCamera <camera> --mac <mac>` | Yes | No |
| pairingToken | Cloud | `wiz app call pairingToken --save-as <name> --data @payload.json` | Yes | No |
| getCamerasByHomeId | Cloud | `wiz app call getCamerasByHomeId <home>` | Yes | Yes |
| getCameraModels | Cloud | `wiz app call getCameraModels <models>` | Yes | No |
| updateCameraSchedule | Cloud | `wiz app call updateCameraSchedule <schedule> --data @payload.json` | Yes | No |
| deleteCameraSchedule | Cloud | `wiz app call deleteCameraSchedule <schedule>` | Yes | No |
| createCameraSchedule | Cloud | `wiz app call createCameraSchedule --data @payload.json` | Yes | No |
| getConnectedAccessoryModels | Cloud | `wiz app call getConnectedAccessoryModels <models>` | Yes | No |
| createConnectedSensor | Cloud | `wiz app call createConnectedSensor --data @payload.json` | Yes | No |
| updateConnectedSensor | Cloud | `wiz app call updateConnectedSensor <sensor> --mac <mac> --data @payload.json` | Yes | No |
| deleteConnectedSensor | Cloud | `wiz app call deleteConnectedSensor <sensor> --mac <mac>` | Yes | No |
| pilotDevice | Cloud | `wiz cloud bulb` | Yes | No |
| pilotEffect | Cloud | `wiz app call pilotEffect <light> --data @payload.json` | Yes | No |
| createDevice | Cloud | `wiz bulb register` | Yes | No |
| deleteDevice | Cloud | `wiz bulb remove` | Yes | No |
| updateDevice | Cloud | `wiz bulb rename or bulb move` | Yes | No |
| updateOTADevice | Cloud | `wiz firmware cloud-request` | Yes | No |
| applyOTAUpdateToDevice | Cloud | `wiz firmware cloud-apply` | Yes | No |
| pulse | Cloud | `wiz app call pulse <light> --data @payload.json` | Yes | No |
| getDeviceModel | Cloud | `wiz app call getDeviceModel <model>` | Yes | Yes |
| getDeviceModels | Cloud | `wiz app call getDeviceModels <models>` | Yes | Yes |
| getHomeEnergyConsumption | Cloud | `wiz app call getHomeEnergyConsumption <home> <period>` | Yes | Yes |
| getLightsEnergyConsumption | Cloud | `wiz app call getLightsEnergyConsumption --data @payload.json` | Yes | No |
| createExtendedLightMode | Cloud | `wiz app call createExtendedLightMode --data @payload.json` | Yes | No |
| updateExtendedLightMode | Cloud | `wiz app call updateExtendedLightMode <mode> --data @payload.json` | Yes | No |
| deleteExtendedLightMode | Cloud | `wiz app call deleteExtendedLightMode <mode>` | Yes | No |
| pilotGroup | Cloud | `wiz cloud group` | Yes | No |
| deleteGroup | Cloud | `wiz group delete` | Yes | No |
| updateGroup | Cloud | `wiz group update` | Yes | No |
| createGroup | Cloud | `wiz group create` | Yes | No |
| updateHome | Cloud | `wiz home update` | Yes | Yes |
| pilotHome | Cloud | `wiz cloud home` | Yes | No |
| getHomeUsers | Cloud | `wiz app call getHomeUsers <home>` | Yes | Yes |
| getHome | Cloud | `wiz app call getHome <home>` | Yes | Yes |
| createHome | Cloud | `wiz home create` | Yes | Yes |
| deleteHome | Cloud | `wiz home delete` | Yes | Yes |
| rotateUdpKey | Cloud | `wiz local-key rotate` | Yes | No |
| getExportHomeStructure | Cloud | `wiz app call getExportHomeStructure <home>` | Yes | No |
| updateHomeUser | Cloud | `wiz app call updateHomeUser <membership> --data @payload.json` | Yes | No |
| deleteHomeUser | Cloud | `wiz app call deleteHomeUser <membership>` | Yes | No |
| alexaToApp | Cloud | `wiz app call alexaToApp --save-as <name> --data @payload.json` | Yes | No |
| appToApp | Cloud | `wiz app call appToApp --save-as <name> --data @payload.json` | Yes | No |
| generateAppToAppUrl | Cloud | `wiz app call generateAppToAppUrl --save-as <name>` | Yes | No |
| appFlip | Cloud | `wiz app call appFlip --save-as <name> --data @payload.json` | Yes | No |
| requestSync | Cloud | `wiz app call requestSync <integration>` | Yes | No |
| refreshToken | Cloud | `wiz app call refreshToken <integration> --save-as <name>` | Yes | No |
| createIntegration | Cloud | `wiz app call createIntegration --save-as <name> --data @payload.json` | Yes | No |
| deleteIntegration | Cloud | `wiz app call deleteIntegration <integration>` | Yes | No |
| getIntegrationsByHomeId | Cloud | `wiz app call getIntegrationsByHomeId <home>` | Yes | Yes |
| useInvitation | Cloud | `wiz app call useInvitation --save-as <name> --data @payload.json` | Yes | No |
| createInvitation | Cloud | `wiz app call createInvitation --save-as <name> --data @payload.json` | Yes | No |
| updateInvitation | Cloud | `wiz app call updateInvitation <invitation> --save-as <name> --data @payload.json` | Yes | No |
| deleteInvitation | Cloud | `wiz app call deleteInvitation <invitation>` | Yes | No |
| startCommissioning | Cloud | `wiz app call startCommissioning --save-as <name> --data @payload.json` | Yes | No |
| generateMatterOnboarding | Cloud | `wiz app call generateMatterOnboarding --save-as <name> --data @payload.json` | Yes | No |
| getMatterDevices | Cloud | `wiz app call getMatterDevices <home>` | Yes | Yes |
| updateMusicSyncArea | Cloud | `wiz app call updateMusicSyncArea <area> --data @payload.json` | Yes | No |
| getAllMusicSyncArea | Cloud | `wiz app call getAllMusicSyncArea <home>` | Yes | Yes |
| createMusicSyncArea | Cloud | `wiz app call createMusicSyncArea --data @payload.json` | Yes | No |
| deleteNfcTag | Cloud | `wiz app call deleteNfcTag <tag>` | Yes | No |
| createNfcTag | Cloud | `wiz app call createNfcTag --data @payload.json` | Yes | No |
| updateNfcTag | Cloud | `wiz app call updateNfcTag <tag> --data @payload.json` | Yes | No |
| getAllNfcTags | Cloud | `wiz app call getAllNfcTags <home>` | Yes | Yes |
| updateNotificationStatus | Cloud | `wiz app call updateNotificationStatus <notification> --data @payload.json` | Yes | No |
| fetchNotifications | Cloud | `wiz app call fetchNotifications <home> --data @payload.json` | Yes | No |
| _getPowerConsumption | Cloud | `wiz app call _getPowerConsumption <home>` | Yes | Yes |
| getLightsPowerConsumption | Cloud | `wiz app call getLightsPowerConsumption --data @payload.json` | Yes | No |
| updatePushNotificationConfiguration | Cloud | `wiz app call updatePushNotificationConfiguration <configuration> --data @payload.json` | Yes | No |
| createPushNotificationConfiguration | Cloud | `wiz app call createPushNotificationConfiguration --data @payload.json` | Yes | No |
| getAllQuickActions | Cloud | `wiz app call getAllQuickActions` | Yes | Yes |
| initializeQuickAction | Cloud | `wiz app call initializeQuickAction --data @payload.json` | Yes | No |
| updateQuickActionDisplayOrder | Cloud | `wiz app call updateQuickActionDisplayOrder <folder> --data @payload.json` | Yes | No |
| deleteQuickAction | Cloud | `wiz app call deleteQuickAction <action>` | Yes | No |
| updateQuickAction | Cloud | `wiz app call updateQuickAction <action> --data @payload.json` | Yes | No |
| createQuickAction | Cloud | `wiz app call createQuickAction --data @payload.json` | Yes | No |
| createQuickActionFolder | Cloud | `wiz app call createQuickActionFolder --data @payload.json` | Yes | No |
| getAllQuickActionFolders | Cloud | `wiz app call getAllQuickActionFolders` | Yes | Yes |
| updateQuickActionFolderDisplayOrder | Cloud | `wiz app call updateQuickActionFolderDisplayOrder <home> --data @payload.json` | Yes | No |
| updateQuickActionFolder | Cloud | `wiz app call updateQuickActionFolder <folder> --data @payload.json` | Yes | No |
| deleteQuickActionFolder | Cloud | `wiz app call deleteQuickActionFolder <folder>` | Yes | No |
| consume | Cloud | `wiz app call consume --save-as <name> --data @payload.json` | Yes | No |
| createRhythm | Cloud | `wiz rhythm create` | Yes | No |
| updateRhythm | Cloud | `wiz rhythm update` | Yes | No |
| deleteRhythm | Cloud | `wiz rhythm delete` | Yes | No |
| updateRoom | Cloud | `wiz room update` | Yes | Yes |
| updateSpaceSenseSetting | Cloud | `wiz app call updateSpaceSenseSetting <room> --data @payload.json` | Yes | No |
| getRooms | Cloud | `wiz app call getRooms <home>` | Yes | Yes |
| pilotRoom | Cloud | `wiz cloud room` | Yes | No |
| createRoom | Cloud | `wiz room create` | Yes | Yes |
| pairingStop | Cloud | `wiz app call pairingStop <room> --data @payload.json` | Yes | No |
| pairingStart | Cloud | `wiz app call pairingStart <room> --data @payload.json` | Yes | No |
| deleteRoom | Cloud | `wiz room delete` | Yes | Yes |
| getSpaceSenseCalibrationResult | Cloud | `wiz app call getSpaceSenseCalibrationResult <room>` | Yes | No |
| requestSpaceSenseCalibration | Cloud | `wiz app call requestSpaceSenseCalibration <room> --data @payload.json` | Yes | No |
| createSpaceSenseSetting | Cloud | `wiz app call createSpaceSenseSetting <room> --data @payload.json` | Yes | No |
| deleteSpaceSenseSetting | Cloud | `wiz app call deleteSpaceSenseSetting <room>` | Yes | No |
| requestSpaceSenseTelemetry | Cloud | `wiz app call requestSpaceSenseTelemetry <room> --data @payload.json` | Yes | No |
| updateDevicesDisplayOrderV2 | Cloud | `wiz app call updateDevicesDisplayOrderV2 <room> --data @payload.json` | Yes | No |
| updateRoomDisplayOrder | Cloud | `wiz app call updateRoomDisplayOrder <home> --data @payload.json` | Yes | No |
| deleteRoomQuickControl | Cloud | `wiz quick-action delete` | Yes | No |
| updateRoomQuickControl | Cloud | `wiz quick-action update` | Yes | No |
| createRoomQuickControl | Cloud | `wiz quick-action create` | Yes | No |
| deescalateScenario | Cloud | `wiz app call deescalateScenario <scenario>` | Yes | No |
| createDefaultScenarios | Cloud | `wiz app call createDefaultScenarios --data @payload.json` | Yes | No |
| updateScenario | Cloud | `wiz app call updateScenario <scenario> --data @payload.json` | Yes | No |
| getAllScenes | Cloud | `wiz scene list` | Yes | Yes |
| applyScene | Cloud | `wiz scene apply` | Yes | No |
| getScene | Cloud | `wiz app call getScene <scene>` | Yes | No |
| deleteScene | Cloud | `wiz scene delete` | Yes | No |
| updateScene | Cloud | `wiz scene update` | Yes | No |
| createScene | Cloud | `wiz scene create` | Yes | No |
| updateScheduleGroup | Cloud | `wiz schedule-group update` | Yes | No |
| deleteSchedule | Cloud | `wiz schedule delete` | Yes | No |
| createScheduleGroup | Cloud | `wiz schedule-group create` | Yes | No |
| updateSchedule | Cloud | `wiz schedule update` | Yes | No |
| getSportsSyncMetadata | Cloud | `wiz public-data sports` | Yes | Yes |
| getSchedulesInfo | Cloud | `wiz public-data games` | Yes | No |
| getTeamsInfo | Cloud | `wiz public-data teams` | Yes | No |
| updateSportsSyncSubscription | Cloud | `wiz app call updateSportsSyncSubscription <subscription> --data @payload.json` | Yes | No |
| updateSportsSyncGameStatus | Cloud | `wiz app call updateSportsSyncGameStatus <subscription> --data @payload.json` | Yes | No |
| deleteSportsSyncSubscription | Cloud | `wiz app call deleteSportsSyncSubscription <subscription>` | Yes | No |
| createSportsSyncSubscription | Cloud | `wiz app call createSportsSyncSubscription --data @payload.json` | Yes | No |
| getVideoReference | Cloud | `wiz public-data videos` | Yes | Yes |
| getStatusInfo | Cloud | `wiz public-data status` | Yes | Yes |
| getLibraryLightModesReference | Cloud | `wiz public-data light-modes` | Yes | Yes |
| pilotSyncBox | Cloud | `wiz app call pilotSyncBox <device> --data @payload.json` | Yes | No |
| updateSyncBoxSourceConfiguration | Cloud | `wiz app call updateSyncBoxSourceConfiguration <device> --data @payload.json` | Yes | No |
| initCalibration | Cloud | `wiz app call initCalibration <device> --save-as <name>` | Yes | No |
| updateSyncBoxListenersConfigurations | Cloud | `wiz app call updateSyncBoxListenersConfigurations <device> --data @payload.json` | Yes | No |
| updateSyncBoxListenerConfiguration | Cloud | `wiz app call updateSyncBoxListenerConfiguration <device> <listener> --data @payload.json` | Yes | No |
| capture | Local | `wiz camera-calibration capture` | Yes | No |
| keyExchange | Local | `wiz camera-calibration key-exchange` | Yes | No |
| deleteMe | Cloud | `wiz app call deleteMe --braze-device <id>` | Yes | No |
| updateMe | Cloud | `wiz app call updateMe --save-as <name> --data @payload.json` | Yes | No |
| getMe | Cloud | `wiz whoami` | Yes | Yes |
| linkAccount | Cloud | `wiz app call linkAccount --save-as <name> --data @payload.json` | Yes | No |
| unlinkAccount | Cloud | `wiz app call unlinkAccount <account> --save-as <name>` | Yes | No |
| getPushNotificationConfigurations | Cloud | `wiz app call getPushNotificationConfigurations` | Yes | Yes |
| updateSubscription | Cloud | `wiz app call updateSubscription <subscription> --save-as <name> --data @payload.json` | Yes | No |
| updateSubscriptionPlan | Cloud | `wiz app call updateSubscriptionPlan --save-as <name> --data @payload.json` | Yes | No |
| getAllSubscriptionPlans | Cloud | `wiz app call getAllSubscriptionPlans` | Yes | Yes |
| previewLight | Cloud | `wiz app call previewLight --data @payload.json` | Yes | No |
| bleEncryptPwd | Cloud | `wiz app call bleEncryptPwd --save-as <name> --data @payload.json` | Yes | No |
| generateOobAuthCode | Cloud | `wiz app call generateOobAuthCode --save-as <name> --data @payload.json` | Yes | No |
| resolveDeviceModel | Cloud | `wiz app call resolveDeviceModel --data @payload.json` | Yes | No |
| resolveConnectedAccessoryModel | Cloud | `wiz app call resolveConnectedAccessoryModel --data @payload.json` | Yes | No |
| apEncryptPwd | Cloud | `wiz app call apEncryptPwd --save-as <name> --data @payload.json` | Yes | No |

## References

- [WiZ local integration API](https://gitlab.com/wizlighting/wiz-local-control)
- [WiZ protocol and device tests](https://github.com/cB-Sigma/wiz)
- [WiZ manual pairing reference](https://github.com/50ck/wiz)
- [Espressif Smart Pairing protocol](https://github.com/EspressifApp/EsptouchForAndroid/blob/master/docs/esptouch-user-guide-en.md)

## Known limits

- Some bulbs reject the dedicated Wi-Fi details request with WiZ error `-32601`, and the default-brightness write with `-32600`.
- WiZ cloud needs an initial room to create a home, and refuses an empty group or an empty scene.
