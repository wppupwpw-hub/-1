// مصدر الحزمة التي تُحمَّل داخل التطبيق الأصلي فقط (Capacitor). تُبنى إلى lib/ble-native.bundle.js بالأمر:
//   npm run build:native-ble
// الواجهة تستدعيها عبر window.StationNativeBle (انظر bleConnectNative في lib/station.js).
import { BleClient } from '@capacitor-community/bluetooth-le';

window.StationNativeBle = {
  initialize: (options) => BleClient.initialize(options),
  requestDevice: (options) => BleClient.requestDevice(options),
  connect: (deviceId, onDisconnect) => BleClient.connect(deviceId, onDisconnect),
  disconnect: (deviceId) => BleClient.disconnect(deviceId),
  startNotifications: (deviceId, service, characteristic, callback) => BleClient.startNotifications(deviceId, service, characteristic, callback),
  write: (deviceId, service, characteristic, value) => BleClient.write(deviceId, service, characteristic, value),
};
