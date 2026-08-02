#ifndef BLE_COMMAND_PARSER_H
#define BLE_COMMAND_PARSER_H

#include <Arduino.h>

namespace bleCommandParser {

enum class CommandType {
    CONNECT,
    START_AP,
    SCAN_WIFI,
    HOTSPOT,
    TRANSFER_COMPLETE,
    SLEEP,  // Manual sleep request — emits GOING_TO_SLEEP, then deep sleep.
    STATUS,     // Non-mutating transport query → TRANSPORT:<kind>.
    GET_PREF,   // Read provisioning_strategy → PREF:<value>.
    SET_PREF,   // Write provisioning_strategy → PREF:<value> echo.
    CAPTURE,    // Capture one photo → PHOTO:<id> or PHOTO_FAILED.
    // Switch the active transport. feature.md §2.1.1: `SWITCH:<kind>`
    // parses on the FIRST `:` like the other prefixed opcodes; `<kind>` ∈
    // `ble | wifi` (the handler validates and emits `SWITCH_FAILED:<kind>`
    // for anything else). The kind string lives in `ParsedCommand::value`.
    SWITCH,
    UNKNOWN
};

struct ParsedCommand {
    CommandType type;
    String ssid;
    String password;
    // SET_PREF:<value> stores the strategy string here (rejoin_first | scan_first).
    String value;
};

ParsedCommand parse(const String& input);

}  // namespace bleCommandParser

#endif
