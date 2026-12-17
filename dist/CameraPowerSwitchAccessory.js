"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CameraPowerSwitchAccessory = void 0;
const crypto_1 = require("crypto");
/**
 * A plain on/off switch for one camera, shown as a normal tile in the Home app so a camera can be
 * switched on or off quickly (from its room, a widget, Siri, or an automation).
 *
 * It is a separate accessory from the camera, mirroring the same state as the camera's own
 * "Streaming & Recording: Off" setting. Assign it to the camera's room in the Home app so it
 * appears next to the camera. Only created when Google Home control is set up.
 */
class CameraPowerSwitchAccessory {
    constructor(api, log, platform, accessory, camera) {
        var _a, _b;
        const hap = api.hap;
        const info = (_a = accessory.getService(hap.Service.AccessoryInformation)) !== null && _a !== void 0 ? _a : accessory.addService(hap.Service.AccessoryInformation);
        info.setCharacteristic(hap.Characteristic.Manufacturer, 'Nest')
            .setCharacteristic(hap.Characteristic.Model, 'Camera power switch')
            // HomeKit allows at most 64 characters, and a device id is longer, so use a short hash of it.
            .setCharacteristic(hap.Characteristic.SerialNumber, (0, crypto_1.createHash)('sha1').update(camera.getName()).digest('hex').slice(0, 16) + '-power');
        const service = (_b = accessory.getService(hap.Service.Switch)) !== null && _b !== void 0 ? _b : accessory.addService(hap.Service.Switch, accessory.displayName);
        service.getCharacteristic(hap.Characteristic.On)
            .onGet(() => {
            // Until Google Home has reported the state, say so honestly instead of guessing.
            if (camera.homePowerOn === undefined) {
                throw new hap.HapStatusError(-70402 /* SERVICE_COMMUNICATION_FAILURE */);
            }
            return camera.homePowerOn;
        })
            .onSet(async (value) => {
            var _a;
            if (!camera.setHomePower) {
                throw new hap.HapStatusError(-70402 /* SERVICE_COMMUNICATION_FAILURE */);
            }
            try {
                await camera.setHomePower(value === true);
            }
            catch (e) {
                log.error(`Could not turn the camera ${value ? 'on' : 'off'}: ${(_a = e === null || e === void 0 ? void 0 : e.message) !== null && _a !== void 0 ? _a : e}`, camera.getDisplayName());
                throw new hap.HapStatusError(-70402 /* SERVICE_COMMUNICATION_FAILURE */);
            }
        });
        camera.addHomePowerListener((on) => {
            service.updateCharacteristic(hap.Characteristic.On, on);
        });
    }
}
exports.CameraPowerSwitchAccessory = CameraPowerSwitchAccessory;
//# sourceMappingURL=CameraPowerSwitchAccessory.js.map