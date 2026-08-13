#include "BleCommandParser.h"

#include "Logger.h"

namespace bleCommandParser {

ParsedCommand parse(const String& input) {
    ParsedCommand result;
    result.type = CommandType::UNKNOWN;

    if (input.startsWith("CONNECT:")) {
        result.type = CommandType::CONNECT;
        String params = input.substring(8);
        // NORMATIVE parsing (gatt-profile.yaml lines 43-49): split the
        // remainder on the FIRST ":" only. SSID = text before that ":"; the
        // password is everything after it, so passwords may contain ":". The
        // `idx > 0` guard mirrors the prior `PROV:` branch: `CONNECT:` with
        // no payload (`idx == -1`) or a leading colon (`CONNECT::pw`,
        // `idx == 0`) leaves `ssid` empty, which `main.cpp`'s `CONNECT` case
        // rejects with `notifyWifiFailed()` BEFORE touching the radio.
        int idx = params.indexOf(':');
        if (idx > 0) {
            result.ssid = params.substring(0, idx);
            result.password = params.substring(idx + 1);
        }
    } else if (input == "START_AP") {
        result.type = CommandType::START_AP;
    } else if (input == "SCAN_WIFI") {
        result.type = CommandType::SCAN_WIFI;
    } else if (input.startsWith("HOTSPOT:")) {
        result.type = CommandType::HOTSPOT;
        String params = input.substring(8);
        int commaIndex = params.indexOf(',');
        if (commaIndex > 0) {
            result.ssid = params.substring(0, commaIndex);
            result.password = params.substring(commaIndex + 1);
        }
    } else if (input == "TRANSFER_COMPLETE") {
        result.type = CommandType::TRANSFER_COMPLETE;
    } else if (input == "SLEEP") {
        result.type = CommandType::SLEEP;
    } else if (input == "STATUS") {
        result.type = CommandType::STATUS;
    } else if (input == "GET_PREF") {
        result.type = CommandType::GET_PREF;
    } else if (input.startsWith("SET_PREF:")) {
        result.type = CommandType::SET_PREF;
        result.value = input.substring(9);
    } else if (input == "CAPTURE") {
        result.type = CommandType::CAPTURE;
    } else if (input.startsWith("SWITCH:")) {
        // feature.md §2.1.1: `SWITCH:<kind>` parses on the FIRST `:` like
        // the other prefixed opcodes. The remainder is the kind string
        // (`ble` | `wifi`); the handler (main.cpp SWITCH arm) validates it
        // and emits `SWITCH_FAILED:<kind>` for unrecognised values, so the
        // parser passes any non-empty remainder through in `value`. An empty
        // remainder (`SWITCH:`) is malformed → UNKNOWN (default WARNING log,
        // device stays put).
        result.type = CommandType::SWITCH;
        const String remainder = input.substring(7);
        if (remainder.length() > 0) {
            result.value = remainder;
        } else {
            result.type = CommandType::UNKNOWN;
        }
    }

    if (result.type == CommandType::UNKNOWN) {
        LOG_WARNING(TAG_BLE, "Unknown command: %s", input.c_str());
    }

    return result;
}

}  // namespace bleCommandParser
