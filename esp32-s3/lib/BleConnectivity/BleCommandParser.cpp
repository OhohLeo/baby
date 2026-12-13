#include "BleCommandParser.h"

#include "Logger.h"

namespace bleCommandParser {

ParsedCommand parse(const String& input) {
    ParsedCommand result;
    result.type = CommandType::UNKNOWN;

    if (input.startsWith("CONNECT:")) {
        result.type = CommandType::CONNECT;
        String params = input.substring(8);
        // NORMATIVE parsing (gatt-profile.yaml, "CONNECT:<ssid>:<password>
        // (NORMATIVE parsing)"): split the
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
    } else if (input == "GET_BATTERY") {
        result.type = CommandType::GET_BATTERY;
    } else if (input == "GET_CAM") {
        result.type = CommandType::GET_CAM;
    } else if (input.startsWith("SET_CAM:")) {
        // gatt-profile.yaml: parse on the FIRST ':' like the other prefixed
        // opcodes, then split the remainder on the FIRST '='. The handler does
        // the vocabulary check (cameraCodec::applyKeyValue) and stays silent on
        // rejection, so the parser only enforces the SHAPE here: both a
        // non-empty key and a non-empty value are required. `SET_CAM:`,
        // `SET_CAM:key` and `SET_CAM:=v` are malformed → UNKNOWN.
        const String remainder = input.substring(8);
        const int eq = remainder.indexOf('=');
        if (eq > 0 && eq < static_cast<int>(remainder.length()) - 1) {
            result.type = CommandType::SET_CAM;
            result.ssid = remainder.substring(0, eq);
            result.value = remainder.substring(eq + 1);
        }
    } else if (input == "GET_CLOCK") {
        result.type = CommandType::GET_CLOCK;
    } else if (input.startsWith("SET_CLOCK:")) {
        // gatt-profile.yaml: parse on the FIRST ':', then the handler splits
        // the remainder on the FIRST ','. Same split of duties as SET_CAM: the
        // parser enforces only the SHAPE (a non-empty remainder carrying a
        // ','), and the handler range-checks through clockCodec and stays
        // silent on rejection. `SET_CLOCK:` and `SET_CLOCK:<utc>` are UNKNOWN.
        const String remainder = input.substring(10);
        if (remainder.length() > 0 && remainder.indexOf(',') >= 0) {
            result.type = CommandType::SET_CLOCK;
            result.value = remainder;
        }
    }

    if (result.type == CommandType::UNKNOWN) {
        LOG_WARNING(TAG_BLE, "Unknown command: %s", input.c_str());
    }

    return result;
}

}  // namespace bleCommandParser
